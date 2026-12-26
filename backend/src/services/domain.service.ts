import dns from 'dns/promises';
import crypto, { X509Certificate } from 'crypto';
import axios, { AxiosError, AxiosRequestConfig } from 'axios';
import * as cheerio from 'cheerio';
import * as tls from 'tls';
import Domain, {
  IDomainDocument,
  IDomainTransferOffer,
  VERIFICATION_META_NAME,
  VerificationMethod,
} from '../models/domain.model';
import User, { IUserDocument } from '../models/user.model';
import AuditLog from '../models/auditLog.model';
import { isValidObjectId, Types } from 'mongoose';
import { UserRole } from '../types';
import { RetentionWindow, getRetentionWindow } from './analytics.service';
import { invalidateDomainHostCache } from './domainHost.service';
import { getEffectivePlan } from './planSeed.service';
import { logger } from '../utils/logger';
import {
  AppError,
  NotFoundError,
  ValidationError,
  ForbiddenError,
  ConflictError,
} from '../utils/errorHandler';
import { FormattedAnalytics, MAX_EXPORT_EVENTS, formatAnalyticsForExport } from '../utils/exportUtils';
import {
  assertHtmlResponse,
  assertSafeUrl,
  failureReason,
  guardedLookup,
  isPublicAddress,
  safeRequestConfig,
} from '../utils/safeHttp';
import type { IAnalyticsDocument } from '../models/analytics.model';

const OUTBOUND_TIMEOUT_MS = 5000;
const MAX_VERIFICATION_FILE_BYTES = 4096;
const VERIFICATION_FILE_PATH = '/.well-known/domain-verification.txt';

/** The methods a domain can be added with: the ones verifyDomain can actually complete */
export const OFFERED_VERIFICATION_METHODS: readonly VerificationMethod[] = ['dns', 'http', 'meta'];
/** Home pages are read whole to find the tag in their head */
const MAX_HOME_PAGE_BYTES = 1024 * 1024;
/** Hops from a home page to where it is served, e.g. to HTTPS or to a language path */
const MAX_HOME_PAGE_REDIRECTS = 3;

const ANALYTICS_QUERY_TIMEOUT_MS = 15000;
const TOP_SOURCES = 10;
const MAX_INCOMING_TRANSFERS = 100;
const DUPLICATE_KEY = 11000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** How long the recipient has to answer a transfer offer */
export const TRANSFER_OFFER_DAYS = 7;

export const TRANSFER_ADMIN_ONLY =
  'Only administrators can move a domain directly. To hand over a domain you own, offer it to the other account.';

/** Codes of the refusals a client is expected to tell apart */
export const DOMAIN_ERROR = {
  NOT_IN_PLAN: 'CUSTOM_DOMAINS_NOT_IN_PLAN',
  LIMIT_REACHED: 'DOMAIN_LIMIT_REACHED',
  ALREADY_ADDED: 'DOMAIN_ALREADY_ADDED',
  TAKEN: 'DOMAIN_TAKEN',
  NOT_VERIFIED: 'DOMAIN_NOT_VERIFIED',
  LINK_LIMIT_REACHED: 'LINK_LIMIT_REACHED',
  ADMIN_TRANSFER_ONLY: 'ADMIN_TRANSFER_ONLY',
  INVALID_EMAIL: 'INVALID_EMAIL',
  TRANSFER_TO_SELF: 'TRANSFER_TO_SELF',
  TRANSFER_ALREADY_PENDING: 'TRANSFER_ALREADY_PENDING',
  TRANSFER_NOT_FOUND: 'TRANSFER_NOT_FOUND',
  EMAIL_NOT_VERIFIED: 'EMAIL_NOT_VERIFIED',
  CERTIFICATE_NOT_VALID: 'CERTIFICATE_NOT_VALID',
} as const;

const withCode = <T extends AppError>(error: T, code: string): T => {
  error.code = code;
  return error;
};

/**
 * Who reads a refusal about an account: the account itself ('owner'), or an
 * administrator acting on it, to whom it is "the target user"
 */
type RefusalAudience = 'owner' | 'admin';

const alreadyAdded = (audience: RefusalAudience = 'owner'): ConflictError =>
  withCode(
    new ConflictError(
      audience === 'owner'
        ? 'This domain has already been added to your account'
        : 'The target user has already added this domain to their account'
    ),
    DOMAIN_ERROR.ALREADY_ADDED
  );

const takenByAnotherAccount = (): ConflictError =>
  withCode(new ConflictError('This domain is in use by another account'), DOMAIN_ERROR.TAKEN);

const transferNotFound = (): NotFoundError =>
  withCode(new NotFoundError('There is no open transfer offer for this domain'), DOMAIN_ERROR.TRANSFER_NOT_FOUND);

/**
 * The refusal behind a failed write to a domain: a unique index, or a claim that was
 * removed because another account verified the hostname meanwhile. Other errors are
 * returned as they are.
 */
const toClaimConflict = (error: unknown, audience: RefusalAudience = 'owner'): unknown => {
  const { code, keyPattern, name } = (error ?? {}) as {
    code?: unknown;
    keyPattern?: Record<string, unknown>;
    name?: unknown;
  };
  if (name === 'DocumentNotFoundError') return takenByAnotherAccount();
  if (code !== DUPLICATE_KEY || (keyPattern && 'verificationToken' in keyPattern)) return error;
  return keyPattern && 'userId' in keyPattern ? alreadyAdded(audience) : takenByAnotherAccount();
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LENGTH = 254;

/** The only fields a domain's owner may change; everything else is managed by the server */
const EDITABLE_FIELDS = ['isActive', 'sslEnabled'] as const;

/** Names that never belong to a public website: reserved by RFC or used on internal networks */
const INTERNAL_TLDS = new Set([
  'arpa', 'corp', 'example', 'home', 'internal', 'intranet', 'invalid', 'lan', 'local',
  'localdomain', 'localhost', 'onion', 'private', 'test',
]);

/**
 * One answer for every failed connection. Telling blocked, refused and filtered hosts
 * apart would turn the SSL checks into a port scanner.
 */
const TLS_UNREACHABLE = 'Could not establish a secure connection to the domain';

export const NO_CERTIFICATE_ON_RECORD = 'No SSL certificate on record for this domain';

/** What the TLS library reports when a chain has passed and only the name does not fit */
const TLS_NAME_ERROR = 'ERR_TLS_CERT_ALTNAME_INVALID';
/**
 * What the TLS library reports about the dates of a certificate. Dates are looked at
 * last, so these reports hide whatever else is wrong with the chain.
 */
const TLS_DATE_ERRORS: readonly string[] = ['CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID'];
/** The longest chain of certificates that is followed towards an authority */
const MAX_CHAIN_LENGTH = 8;
/** How many of a certificate's names a message lists */
const MAX_LISTED_NAMES = 5;

/** The three things that make a certificate one that browsers accept for a hostname */
export interface CertificateChecks {
  /** Today lies within the dates of the certificate */
  withinDates: boolean;
  /** The certificate lists the hostname, wildcards included */
  matchesHostname: boolean;
  /** The certificate leads, signature by signature, to an authority that is trusted */
  trusted: boolean;
}

/** The outcome of checking the certificate that answers for a hostname */
export interface CertificateCheck {
  /** All three checks hold */
  valid: boolean;
  /** Absent when no certificate could be read */
  checks?: CertificateChecks;
  issuer?: string;
  subject?: string;
  /** The hostnames the certificate is for */
  names?: string[];
  validFrom?: Date;
  expiresAt?: Date;
  expired?: boolean;
  selfSigned?: boolean;
  /** What the owner of the domain has to know, and to do when the certificate is not valid */
  message?: string;
  /** Set when no certificate could be read */
  error?: string;
}

/** The details of the certificate that answers for a hostname */
export interface CertificateInfo {
  issuer: string;
  subject: string;
  validFrom: Date;
  validTo: Date;
  serialNumber?: string;
  fingerprint?: string;
  alternativeNames: string[];
  /** Whether it is a certificate that browsers accept for the hostname */
  valid: boolean;
  checks: CertificateChecks;
}

/** A certificate as a host presented it, and whether the TLS library accepted it */
interface PresentedCertificate {
  certificate: tls.DetailedPeerCertificate;
  authorized: boolean;
  /** The library's reason for not accepting it, e.g. CERT_HAS_EXPIRED */
  authorizationError: string;
}

type CertificateReading =
  | ({ status: 'read' } & PresentedCertificate)
  /** A connection was made, without a certificate */
  | { status: 'none' }
  | { status: 'unreadable'; reason: string }
  | { status: 'unreachable' };

const formatIssuer = (certificate: tls.PeerCertificate): string =>
  certificate.issuer
    ? `${certificate.issuer.CN || ''} (${certificate.issuer.O || 'Unknown'})`
    : 'Unknown';

const isSelfSigned = (certificate: tls.PeerCertificate): boolean =>
  Boolean(certificate.issuer && certificate.subject) &&
  JSON.stringify(certificate.issuer) === JSON.stringify(certificate.subject);

/** The DNS names among the alternative names of a certificate */
const dnsNames = (certificate: tls.PeerCertificate): string[] =>
  (certificate.subjectaltname ?? '').split(', ').flatMap((name) => {
    const match = name.match(/^DNS:(.*)$/);
    return match ? [match[1]] : [];
  });

/** The certificates of the authorities that this server trusts for outbound TLS */
const trustedAuthorities = (): X509Certificate[] => {
  const pems =
    typeof tls.getCACertificates === 'function'
      ? tls.getCACertificates('default')
      : tls.rootCertificates;
  return pems.flatMap((pem) => {
    try {
      return [new X509Certificate(pem)];
    } catch {
      return [];
    }
  });
};

/**
 * Whether the certificates a host presented lead, signature by signature, to a trusted
 * authority, whatever the dates of the first one. Needed only for a certificate outside
 * its dates: the TLS library then reports the dates and nothing about the chain. Every
 * certificate above the first has to be an authority within its own dates.
 */
const leadsToTrustedAuthority = (presented: tls.DetailedPeerCertificate, now: Date): boolean => {
  const withinDates = (certificate: X509Certificate): boolean =>
    new Date(certificate.validFrom) <= now && now <= new Date(certificate.validTo);
  const signedBy = (certificate: X509Certificate, issuer: X509Certificate): boolean =>
    issuer.ca && certificate.checkIssued(issuer) && certificate.verify(issuer.publicKey);

  try {
    const authorities = trustedAuthorities();
    let link = presented;
    let certificate = new X509Certificate(link.raw);
    for (let length = 0; length < MAX_CHAIN_LENGTH; length++) {
      const current = certificate;
      if (authorities.some((authority) => withinDates(authority) && signedBy(current, authority))) {
        return true;
      }
      const next = link.issuerCertificate;
      if (!next?.raw || next === link) {
        return false;
      }
      const issuer = new X509Certificate(next.raw);
      if (!withinDates(issuer) || !signedBy(current, issuer)) {
        return false;
      }
      link = next;
      certificate = issuer;
    }
    return false;
  } catch {
    return false;
  }
};

/** The resolver's own retries can take far longer than a request should */
const withDnsTimeout = async <T>(query: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('DNS query timed out')), OUTBOUND_TIMEOUT_MS);
  });
  try {
    return await Promise.race([query, timeout]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * A certificate subject may carry several CN attributes, which Node reports as an array.
 */
const formatCommonName = (commonName: string | string[] | undefined): string | undefined =>
  Array.isArray(commonName) ? commonName.join(', ') : commonName;

interface CreateDomainData {
  domain: string;
  verificationMethod?: VerificationMethod;
}

export interface DomainDateRange {
  startDate?: Date;
  endDate?: Date;
}

/** The history of clicks that the plan of a domain's owner includes */
export interface DomainRetention extends RetentionWindow {
  /** Whether the answer starts later than the request asked for, because of the plan */
  limited: boolean;
}

export interface DomainAnalytics {
  /** No figure counts a click from before `retention.earliestDate` */
  retention: DomainRetention;
  totalClicks: number;
  uniqueVisitors: number;
  topLinks: Array<{ linkId: Types.ObjectId; clicks: number; slug: string }>;
  clickTrend: Array<{ date: string; count: number }>;
  /** Hostnames visitors came from, most frequent first; "Direct" stands for none */
  referrers: Array<{ source: string; count: number }>;
  countries: Array<{ country: string; count: number }>;
}

/** A transfer offer as its recipient sees it */
export interface IncomingTransfer {
  domainId: string;
  domain: string;
  from: { name: string; email: string };
  offeredAt: Date;
  expiresAt: Date;
  /** The owner's links on the hostname, which move along with it */
  links: { total: number; active: number };
}

interface DomainFilters {
  page?: number;
  limit?: number;
  sortBy?: string;
  order?: 'asc' | 'desc';
  isVerified?: boolean;
  isActive?: boolean;
}

interface DNSVerificationResult {
  verified: boolean;
  recordType: 'A' | 'CNAME' | 'TXT';
  expectedValue: string;
  actualValue: string | null;
  message: string;
}

/**
 * Domain Service
 * Handles custom domain management and DNS verification
 */
class DomainService {
  /**
   * Add a new custom domain
   */
  async addDomain(userId: string, data: CreateDomainData): Promise<IDomainDocument> {
    // Check if user exists
    const user = await User.findById(userId);
    if (!user) {
      throw new NotFoundError('User not found');
    }

    // The plan decides how many domains an account may have
    const limit = await this.assertHasDomainSlot(user);

    const hostname = String(data.domain).trim().toLowerCase();
    this.assertPublicHostname(hostname);

    const verificationMethod = data.verificationMethod ?? 'dns';
    if (!OFFERED_VERIFICATION_METHODS.includes(verificationMethod)) {
      throw new ValidationError(
        `Verification method must be one of: ${OFFERED_VERIFICATION_METHODS.join(', ')}`
      );
    }

    await this.assertHostnameFree(hostname, userId);

    // Generate verification token
    const verificationToken = this.generateVerificationToken();

    // Create DNS records for verification
    const dnsRecords = this.generateDNSRecords(hostname, verificationToken);

    // Create domain
    let domain: IDomainDocument;
    try {
      domain = await Domain.create({
        domain: hostname,
        userId: new Types.ObjectId(userId),
        isVerified: false,
        verificationToken,
        verificationMethod,
        dnsRecords,
        sslEnabled: false,
        isActive: false, // Domain is inactive until verified
      });
    } catch (error) {
      throw toClaimConflict(error);
    }

    // Checked again now that the claim exists: a request running at the same time may
    // have used the last slot, or have verified the hostname for another account
    const refusal =
      (await this.exceedsDomainLimit(userId, limit))
        ? this.domainLimitReached(limit, 'owner')
        : (await this.isVerifiedElsewhere(hostname, userId))
          ? takenByAnotherAccount()
          : null;
    if (refusal) {
      await Domain.deleteOne({ _id: domain._id });
      throw refusal;
    }

    logger.info(`Domain ${hostname} added by user ${userId}`);
    return domain;
  }

  /**
   * Refuse unless the account may take one more domain. The plan that applies is the
   * effective one: a paid plan whose access has ended allows what Free allows.
   * @param audience - Who reads the refusal: the account itself, or someone acting on it
   * @returns The plan's limit
   */
  private async assertHasDomainSlot(
    user: IUserDocument,
    audience: RefusalAudience = 'owner'
  ): Promise<number> {
    const limit = getEffectivePlan(user).limits.customDomains;
    if (limit <= 0) {
      const message =
        audience === 'owner'
          ? 'Your plan does not include custom domains. Please upgrade your plan.'
          : "The target user's plan does not include custom domains";
      throw withCode(
        audience === 'owner' ? new ForbiddenError(message) : new ValidationError(message),
        DOMAIN_ERROR.NOT_IN_PLAN
      );
    }
    if (limit !== Infinity && (await Domain.countDocuments({ userId: user._id })) >= limit) {
      throw this.domainLimitReached(limit, audience);
    }
    return limit;
  }

  private domainLimitReached(limit: number, audience: RefusalAudience): AppError {
    const allowance = `${limit} custom domain${limit === 1 ? '' : 's'}`;
    const message =
      audience === 'owner'
        ? `Your plan allows ${allowance} and all of them are in use. Remove a domain or upgrade your plan.`
        : `The target user's plan allows ${allowance} and all of them are in use`;
    return withCode(
      audience === 'owner' ? new ForbiddenError(message) : new ValidationError(message),
      DOMAIN_ERROR.LIMIT_REACHED
    );
  }

  private async exceedsDomainLimit(userId: string, limit: number): Promise<boolean> {
    if (limit === Infinity) return false;
    return (await Domain.countDocuments({ userId: new Types.ObjectId(userId) })) > limit;
  }

  private async isVerifiedElsewhere(hostname: string, userId: string): Promise<boolean> {
    const verified = await Domain.exists({
      domain: hostname,
      isVerified: true,
      userId: { $ne: new Types.ObjectId(userId) },
    });
    return verified !== null;
  }

  /**
   * Refuse a hostname the account has claimed already, or that another account has
   * verified. Unverified claims of other accounts are no obstacle: anyone can make one.
   */
  private async assertHostnameFree(hostname: string, userId: string): Promise<void> {
    const owner = new Types.ObjectId(userId);
    const claims = await Domain.find({
      domain: hostname,
      $or: [{ userId: owner }, { isVerified: true }],
    })
      .select('userId')
      .lean();
    if (claims.some((claim) => String(claim.userId) === userId)) {
      throw alreadyAdded();
    }
    if (claims.length > 0) {
      throw takenByAnotherAccount();
    }
  }

  /**
   * Get all domains for a user with filters and pagination
   */
  async getUserDomains(
    userId: string,
    filters: DomainFilters
  ): Promise<{
    data: IDomainDocument[];
    pagination: {
      page: number;
      limit: number;
      total: number;
      pages: number;
    };
  }> {
    const page = filters.page || 1;
    const limit = filters.limit || 20;
    const sortBy = filters.sortBy || 'createdAt';
    const order = filters.order || 'desc';

    // Build query
    const query: Record<string, unknown> = { userId: new Types.ObjectId(userId) };

    if (filters.isVerified !== undefined) {
      query.isVerified = filters.isVerified;
    }

    if (filters.isActive !== undefined) {
      query.isActive = filters.isActive;
    }

    // Execute query with pagination
    const skip = (page - 1) * limit;
    const sortOrder = order === 'asc' ? 1 : -1;

    const [domains, total] = await Promise.all([
      Domain.find(query)
        .sort({ [sortBy]: sortOrder })
        .skip(skip)
        .limit(limit),
      Domain.countDocuments(query),
    ]);

    const pages = Math.ceil(total / limit);

    return {
      data: domains,
      pagination: {
        page,
        limit,
        total,
        pages,
      },
    };
  }

  /**
   * Get single domain by ID
   */
  async getDomainById(domainId: string, userId: string): Promise<IDomainDocument> {
    const domain = await Domain.findById(domainId);

    if (!domain) {
      throw new NotFoundError('Domain not found');
    }

    // Verify ownership
    if (domain.userId.toString() !== userId) {
      throw new ForbiddenError('You do not have permission to access this domain');
    }

    return domain;
  }

  /**
   * Update domain settings
   */
  async updateDomain(
    domainId: string,
    userId: string,
    updateData: Partial<IDomainDocument>
  ): Promise<IDomainDocument> {
    const domain = await this.getDomainById(domainId, userId);

    if (!updateData || typeof updateData !== 'object' || Array.isArray(updateData)) {
      throw new ValidationError('Invalid domain settings');
    }

    const isEditable = (field: string): boolean =>
      (EDITABLE_FIELDS as readonly string[]).includes(field);
    if (!Object.keys(updateData).every(isEditable)) {
      throw new ValidationError(
        `Only the following fields can be updated: ${EDITABLE_FIELDS.join(', ')}`
      );
    }

    const { isActive, sslEnabled } = updateData;
    for (const value of [isActive, sslEnabled]) {
      if (value !== undefined && typeof value !== 'boolean') {
        throw new ValidationError('Domain settings must be true or false');
      }
    }

    // Owners may switch these off freely, but on only once the server has checked them
    if (isActive && !domain.isVerified) {
      throw new ValidationError('Domain must be verified before it can be activated');
    }
    // SSL goes on only for a certificate that is valid for the domain at this moment:
    // what an earlier check found may no longer be what answers
    if (sslEnabled && !domain.sslEnabled) {
      const check = await this.validateSSLCertificate(domain.domain);
      if (!check.valid) {
        throw withCode(
          new ValidationError(`SSL cannot be switched on. ${check.message ?? TLS_UNREACHABLE}`),
          DOMAIN_ERROR.CERTIFICATE_NOT_VALID
        );
      }
      this.recordCertificateCheck(domain, check);
    } else if (sslEnabled !== undefined) {
      domain.sslEnabled = sslEnabled;
    }

    // Update domain
    if (isActive !== undefined) domain.isActive = isActive;
    await domain.save();
    invalidateDomainHostCache();

    logger.info(`Domain ${domainId} updated by user ${userId}`);
    return domain;
  }

  /**
   * Delete domain
   */
  async deleteDomain(domainId: string, userId: string): Promise<void> {
    const domain = await this.getDomainById(domainId, userId);

    await domain.deleteOne();
    invalidateDomainHostCache();

    logger.info(`Domain ${domainId} deleted by user ${userId}`);
  }

  /**
   * Verify domain DNS records
   */
  async verifyDomain(domainId: string, userId: string): Promise<IDomainDocument> {
    const domain = await this.getDomainById(domainId, userId);

    if (domain.isVerified) {
      throw new ValidationError('Domain is already verified');
    }
    this.assertPublicHostname(domain.domain);
    if (await this.isVerifiedElsewhere(domain.domain, userId)) {
      throw takenByAnotherAccount();
    }

    let failure: string | null;

    // Verify based on verification method
    switch (domain.verificationMethod) {
      case 'dns':
        failure = (await this.verifyDNSRecords(domain))
          ? null
          : 'DNS verification failed. Please ensure DNS records are correctly configured and propagated.';
        break;
      case 'http':
        failure = await this.verifyHTTPFile(domain);
        break;
      case 'meta':
        failure = await this.verifyMetaTag(domain);
        break;
      case 'email':
        // Nothing ever sent or confirmed such an email, so the method is no longer offered
        throw new ValidationError(
          'This domain was added with a verification method that is no longer offered. Delete it and add it again.'
        );
      default:
        throw new ValidationError('Invalid verification method');
    }

    if (failure) {
      throw new ValidationError(failure);
    }

    // The database lets one account hold a hostname as verified: whoever gets here
    // second, or finds the claim already removed, is refused
    try {
      await domain.markAsVerified();
    } catch (error) {
      throw toClaimConflict(error);
    }
    domain.isActive = true;
    await domain.save();

    // The other accounts' claims can never be verified now, and are removed
    await Domain.deleteMany({
      domain: domain.domain,
      _id: { $ne: domain._id },
      isVerified: { $ne: true },
    });
    invalidateDomainHostCache();

    logger.info(`Domain ${domain.domain} verified successfully`);
    return domain;
  }

  /**
   * Get domain verification status
   */
  async getDomainVerificationStatus(
    domainId: string,
    userId: string
  ): Promise<{
    domain: IDomainDocument;
    verificationResults: DNSVerificationResult[];
  }> {
    const domain = await this.getDomainById(domainId, userId);

    this.assertPublicHostname(domain.domain);

    // Check current DNS records
    const verificationResults: DNSVerificationResult[] = [];

    for (const record of domain.dnsRecords) {
      let result: DNSVerificationResult;

      switch (record.type) {
        case 'TXT':
          result = await this.checkTXTRecord(domain.domain, record.value);
          break;
        case 'A':
          result = await this.checkARecord(domain.domain, record.value);
          break;
        case 'CNAME':
          result = await this.checkCNAMERecord(domain.domain, record.value);
          break;
        default:
          result = {
            verified: false,
            recordType: record.type,
            expectedValue: record.value,
            actualValue: null,
            message: 'Unknown record type',
          };
      }

      verificationResults.push(result);
    }

    return {
      domain,
      verificationResults,
    };
  }

  /**
   * Generate verification token
   */
  private generateVerificationToken(): string {
    return `tinyurl-verify=${crypto.randomBytes(32).toString('hex')}`;
  }

  /**
   * Generate DNS records for verification
   */
  private generateDNSRecords(
    domain: string,
    verificationToken: string
  ): Array<{ type: 'A' | 'CNAME' | 'TXT'; name: string; value: string; verified: boolean }> {
    // Without SERVER_IP there is no address to give: the A record is left out
    const serverIP = process.env.SERVER_IP?.trim();
    // Where customers point their domain: BASE_HOST, else the host that serves short links
    const baseHost = process.env.BASE_HOST || (process.env.SHORT_DOMAIN || 'localhost').split(':')[0];

    return [
      {
        type: 'TXT' as const,
        name: `_verification.${domain}`,
        value: verificationToken,
        verified: false,
      },
      ...(serverIP
        ? [{ type: 'A' as const, name: domain, value: serverIP, verified: false }]
        : []),
      {
        type: 'CNAME' as const,
        name: `www.${domain}`,
        value: baseHost,
        verified: false,
      },
    ];
  }

  /**
   * Verify ownership through DNS. The token is compared with the one issued for the
   * domain, not with the stored records, which used to be editable by users.
   */
  private async verifyDNSRecords(domain: IDomainDocument): Promise<boolean> {
    return (await this.checkTXTRecord(domain.domain, domain.verificationToken)).verified;
  }

  /**
   * Check TXT record
   */
  private async checkTXTRecord(
    domain: string,
    expectedValue: string
  ): Promise<DNSVerificationResult> {
    try {
      const txtRecords = await withDnsTimeout(dns.resolveTxt(`_verification.${domain}`));
      const flatRecords = txtRecords.flat();

      const found = flatRecords.some((record) => record === expectedValue);

      return {
        verified: found,
        recordType: 'TXT',
        expectedValue,
        actualValue: flatRecords.join(', ') || null,
        message: found
          ? 'TXT record verified successfully'
          : 'TXT record not found or does not match',
      };
    } catch (error) {
      logger.warn(`TXT record check failed for ${domain}:`, error);
      return {
        verified: false,
        recordType: 'TXT',
        expectedValue,
        actualValue: null,
        message: `DNS lookup failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
      };
    }
  }

  /**
   * Check A record
   */
  private async checkARecord(
    domain: string,
    expectedIP: string
  ): Promise<DNSVerificationResult> {
    try {
      const addresses = await withDnsTimeout(dns.resolve4(domain));
      const found = addresses.includes(expectedIP);

      return {
        verified: found,
        recordType: 'A',
        expectedValue: expectedIP,
        // Our resolver may see internal zones; those answers are not for users
        actualValue:
          addresses
            .map((ip) => (ip === expectedIP || isPublicAddress(ip) ? ip : '(non-public address)'))
            .join(', ') || null,
        message: found ? 'A record verified successfully' : 'A record does not point to our server',
      };
    } catch (error) {
      logger.warn(`A record check failed for ${domain}:`, error);
      return {
        verified: false,
        recordType: 'A',
        expectedValue: expectedIP,
        actualValue: null,
        message: `DNS lookup failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
      };
    }
  }

  /**
   * Check CNAME record
   */
  private async checkCNAMERecord(
    domain: string,
    expectedValue: string
  ): Promise<DNSVerificationResult> {
    try {
      const cname = await withDnsTimeout(dns.resolveCname(`www.${domain}`));
      const found = cname.includes(expectedValue);

      return {
        verified: found,
        recordType: 'CNAME',
        expectedValue,
        actualValue: cname.join(', ') || null,
        message: found
          ? 'CNAME record verified successfully'
          : 'CNAME record does not point to our domain',
      };
    } catch (error) {
      logger.warn(`CNAME record check failed for ${domain}:`, error);
      return {
        verified: false,
        recordType: 'CNAME',
        expectedValue,
        actualValue: null,
        message: `DNS lookup failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
      };
    }
  }

  /**
   * Verify HTTP file (file-based verification)
   * @returns What the user has to fix, or null once verified
   */
  private async verifyHTTPFile(domain: IDomainDocument): Promise<string | null> {
    const verificationUrl = `http://${domain.domain}${VERIFICATION_FILE_PATH}`;
    const wrongContent = `File verification failed: ${verificationUrl} does not contain the verification token. The file must contain only the token.`;

    try {
      assertSafeUrl(verificationUrl);

      const response = await axios.get(verificationUrl, {
        validateStatus: (status: number) => status === 200,
        ...safeRequestConfig({
          totalTimeoutMs: OUTBOUND_TIMEOUT_MS,
          maxResponseBytes: MAX_VERIFICATION_FILE_BYTES,
        }),
      });

      return String(response.data).trim() === domain.verificationToken ? null : wrongContent;
    } catch (error) {
      const { message, code, response } = error as AxiosError;
      logger.warn(`HTTP verification failed for ${domain.domain}: ${message}`);

      if (response) {
        const { status } = response;
        if (status === 404 || status === 410) {
          return `File verification failed: the file was not found at ${verificationUrl}.`;
        }
        if (status >= 300 && status < 400) {
          return `File verification failed: ${verificationUrl} redirects elsewhere. It must be served directly over plain HTTP.`;
        }
        return `File verification failed: ${verificationUrl} must answer with status 200.`;
      }
      if (code === 'ERR_BAD_RESPONSE') {
        return wrongContent; // Larger than any token
      }
      // One answer for blocked, unresolvable, refused and silent hosts, see TLS_UNREACHABLE
      return `File verification failed: ${domain.domain} could not be reached from the public internet over HTTP within ${OUTBOUND_TIMEOUT_MS / 1000} seconds.`;
    }
  }

  /**
   * Verify ownership by a tag in the head of the home page (meta tag verification).
   * HTTPS is tried first, plain HTTP if the host does not answer there.
   * @returns What the user has to fix, or null once verified
   */
  private async verifyMetaTag(domain: IDomainDocument): Promise<string | null> {
    const host = domain.domain;
    const tag = `<meta name="${VERIFICATION_META_NAME}" content="${domain.verificationToken}">`;

    for (const scheme of ['https', 'http']) {
      const page = await this.fetchHomePage(`${scheme}://${host}/`, host);
      if ('html' in page) {
        return this.hasVerificationTag(page.html, domain.verificationToken)
          ? null
          : `Meta tag verification failed: the home page of ${host} does not have the tag ${tag} inside its <head>.`;
      }
      if (page.failure) {
        return `Meta tag verification failed: ${page.failure}`;
      }
    }
    // One answer for blocked, unresolvable, refused and silent hosts, see TLS_UNREACHABLE
    return `Meta tag verification failed: ${host} could not be reached from the public internet within ${OUTBOUND_TIMEOUT_MS / 1000} seconds.`;
  }

  /**
   * Read a domain's home page through the outbound request guard. Redirects are
   * followed only while they stay on the domain itself: a page on another host proves
   * nothing about this one.
   * @returns The page, or why it cannot be used; a null failure means nothing answered
   */
  private async fetchHomePage(
    url: string,
    host: string
  ): Promise<{ html: string } | { failure: string | null }> {
    const guard = safeRequestConfig({
      totalTimeoutMs: OUTBOUND_TIMEOUT_MS,
      maxResponseBytes: MAX_HOME_PAGE_BYTES,
      maxRedirects: MAX_HOME_PAGE_REDIRECTS,
    });
    const checkHop = guard.beforeRedirect as ((options: { href?: string }) => void) | undefined;
    let leftTheDomain = false;
    const requestConfig: AxiosRequestConfig = {
      validateStatus: (status: number) => status === 200,
      headers: { Accept: 'text/html,application/xhtml+xml' },
      ...guard,
      beforeRedirect: (options: { href?: string }) => {
        checkHop?.(options);
        if (new URL(String(options.href)).hostname.toLowerCase() !== host) {
          leftTheDomain = true;
          throw new Error('Redirect to another host');
        }
      },
    };

    try {
      assertSafeUrl(url);
      const response = await axios.get(url, requestConfig);
      assertHtmlResponse(response.headers);
      return { html: String(response.data) };
    } catch (error) {
      if (leftTheDomain) {
        return {
          failure: `the home page of ${host} redirects to another host. The tag must be on a page served by ${host} itself.`,
        };
      }
      const reason = failureReason(error);
      if (reason.startsWith('HTTP_')) {
        return { failure: `the home page of ${host} must answer with status 200.` };
      }
      switch (reason) {
        case 'TOO_LARGE':
          return {
            failure: `the home page of ${host} is larger than ${MAX_HOME_PAGE_BYTES / 1024 / 1024} MB. Use DNS or file verification instead.`,
          };
        case 'BAD_CONTENT_TYPE':
          return { failure: `the home page of ${host} is not an HTML page.` };
        case 'ERR_FR_TOO_MANY_REDIRECTS':
          return { failure: `the home page of ${host} redirects too many times.` };
        default:
          return { failure: null };
      }
    }
  }

  /** Whether the head of a page carries the verification tag with this token */
  private hasVerificationTag(html: string, token: string): boolean {
    const $ = cheerio.load(html);
    return $('head meta')
      .toArray()
      .some(
        (element) =>
          $(element).attr('name')?.trim().toLowerCase() === VERIFICATION_META_NAME &&
          $(element).attr('content')?.trim() === token
      );
  }

  /**
   * Generate HTTP verification file content
   */
  generateHTTPVerificationContent(token: string): string {
    return token;
  }

  /**
   * Connect to a hostname over TLS and read the certificate that answers, together
   * with what the TLS library makes of it. The connection itself accepts any
   * certificate, so that a bad one can be described instead of ending the connection.
   */
  private readCertificate(domain: string): Promise<CertificateReading> {
    return new Promise((resolve) => {
      const options = {
        host: domain,
        port: 443,
        servername: domain,
        lookup: guardedLookup, // Refuses non-public addresses
        rejectUnauthorized: false,
      };

      const socket = tls.connect(options, () => {
        try {
          const certificate = socket.getPeerCertificate(true);
          const authorized = socket.authorized === true;
          const authorizationError = authorized ? '' : String(socket.authorizationError ?? '');
          socket.destroy();
          resolve(
            certificate && Object.keys(certificate).length > 0
              ? { status: 'read', certificate, authorized, authorizationError }
              : { status: 'none' }
          );
        } catch (error) {
          socket.destroy();
          resolve({ status: 'unreadable', reason: error instanceof Error ? error.message : 'Unknown error' });
        }
      });

      const unreachable = (error: Error): void => {
        logger.debug(`SSL check failed for ${domain}: ${error.message}`);
        socket.destroy();
        resolve({ status: 'unreachable' });
      };
      socket.on('error', unreachable);
      socket.setTimeout(OUTBOUND_TIMEOUT_MS, () => unreachable(new Error('timed out')));
    });
  }

  /**
   * Whether a certificate is one that browsers accept for a hostname: today lies within
   * its dates, it lists the hostname, and it leads to a trusted authority.
   */
  private judgeCertificate(
    domain: string,
    { certificate, authorized, authorizationError }: PresentedCertificate
  ): { checks: CertificateChecks; validFrom: Date; expiresAt: Date; expired: boolean } {
    const now = new Date();
    const validFrom = new Date(certificate.valid_from);
    const expiresAt = new Date(certificate.valid_to);
    const expired = now > expiresAt;
    const withinDates = !expired && now >= validFrom;
    // Node's own rules for names, wildcards included
    const matchesHostname = tls.checkServerIdentity(domain, certificate) === undefined;

    let trusted: boolean;
    if (authorized || authorizationError === TLS_NAME_ERROR) {
      // The TLS library looks at the name only once the chain has passed
      trusted = true;
    } else if (TLS_DATE_ERRORS.includes(authorizationError)) {
      trusted = leadsToTrustedAuthority(certificate, now);
    } else {
      trusted = false;
    }
    // The TLS library has the last word: what it refuses is never reported as in order
    if (!authorized && withinDates && matchesHostname) {
      trusted = false;
    }

    return { checks: { withinDates, matchesHostname, trusted }, validFrom, expiresAt, expired };
  }

  /** What a domain's owner has to know about the certificate, and to do about it */
  private describeCertificate(
    domain: string,
    checks: CertificateChecks,
    facts: { validFrom: Date; expiresAt: Date; expired: boolean; selfSigned: boolean; names: string[] }
  ): string {
    const day = (date: Date): string => date.toISOString().slice(0, 10);
    if (checks.withinDates && checks.matchesHostname && checks.trusted) {
      return `The certificate is valid for ${domain} until ${day(facts.expiresAt)}.`;
    }

    const problems: string[] = [];
    if (!checks.withinDates) {
      problems.push(
        facts.expired
          ? `The certificate expired on ${day(facts.expiresAt)} and has to be renewed.`
          : `The certificate is not valid before ${day(facts.validFrom)}.`
      );
    }
    if (!checks.matchesHostname) {
      const listed = facts.names.slice(0, MAX_LISTED_NAMES).join(', ');
      problems.push(
        `The certificate does not list ${domain}${listed ? ` (it is for ${listed})` : ''}. ` +
          `Browsers show a warning until the server that answers for ${domain} uses a certificate that includes this name.`
      );
    }
    if (!checks.trusted) {
      problems.push(
        facts.selfSigned
          ? 'The certificate is self-signed, so browsers do not trust it. It has to come from a public certificate authority.'
          : 'The certificate does not lead to an authority that browsers trust: it comes from a private authority, one of the certificates above it has expired, or the server does not send its intermediate certificates.'
      );
    }
    return problems.join(' ');
  }

  /**
   * Check the certificate that answers for a hostname. It is valid only when today
   * lies within its dates, it lists the hostname and it leads to a trusted authority;
   * `checks` says which of the three hold.
   */
  async validateSSLCertificate(domain: string): Promise<CertificateCheck> {
    if (!this.isPublicHostname(domain)) {
      return { valid: false, error: TLS_UNREACHABLE, message: TLS_UNREACHABLE };
    }

    const reading = await this.readCertificate(domain);
    if (reading.status === 'unreachable') {
      return { valid: false, error: TLS_UNREACHABLE, message: TLS_UNREACHABLE };
    }
    if (reading.status === 'none') {
      return {
        valid: false,
        error: 'No certificate found',
        message: 'The domain does not have an SSL certificate installed',
      };
    }
    if (reading.status === 'unreadable') {
      return { valid: false, error: reading.reason, message: 'Failed to parse SSL certificate' };
    }

    try {
      const { certificate } = reading;
      const { checks, validFrom, expiresAt, expired } = this.judgeCertificate(domain, reading);
      const selfSigned = isSelfSigned(certificate);
      const subject = formatCommonName(certificate.subject?.CN);
      const listed = dnsNames(certificate);
      const names = listed.length > 0 || !subject ? listed : subject.split(', ');

      return {
        valid: reading.authorized && checks.withinDates && checks.matchesHostname && checks.trusted,
        checks,
        issuer: formatIssuer(certificate),
        subject: subject || domain,
        names,
        validFrom,
        expiresAt,
        expired,
        selfSigned,
        message: this.describeCertificate(domain, checks, { validFrom, expiresAt, expired, selfSigned, names }),
      };
    } catch (error) {
      return {
        valid: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        message: 'Failed to parse SSL certificate',
      };
    }
  }

  /**
   * Check the certificate that answers for a domain and record the outcome: SSL is on
   * exactly when that certificate is valid for the domain.
   */
  async checkDomainCertificate(
    domainId: string,
    userId: string
  ): Promise<{ domain: IDomainDocument; ssl: CertificateCheck }> {
    const domain = await this.getDomainById(domainId, userId);
    const ssl = await this.validateSSLCertificate(domain.domain);
    this.recordCertificateCheck(domain, ssl);
    await domain.save();
    return { domain, ssl };
  }

  /** Bring a domain's SSL setting and the certificate on record in line with a check */
  private recordCertificateCheck(domain: IDomainDocument, check: CertificateCheck): void {
    const autoRenew = domain.sslCertificate?.autoRenew ?? true;
    domain.sslEnabled = check.valid;
    // The domain's own certificate, run out: it stays on record, so that the domain
    // reads as expired and its owner knows that renewing is what it takes
    const lapsed =
      check.expired === true && check.checks?.matchesHostname === true && check.checks.trusted;
    if (check.valid || lapsed) {
      domain.sslCertificate = { issuer: check.issuer, expiresAt: check.expiresAt, autoRenew };
    } else if (check.checks) {
      // A certificate answers that is not one for this domain
      domain.sslCertificate = { issuer: null, expiresAt: null, autoRenew };
    }
    // Nothing answered: what was known of the certificate stays
  }

  /**
   * Get detailed SSL certificate information. The details are those of whatever
   * certificate answers; `valid` and `checks` say whether it is one for the domain.
   */
  async getSSLCertificateInfo(domain: string): Promise<CertificateInfo> {
    this.assertPublicHostname(domain);

    const reading = await this.readCertificate(domain);
    if (reading.status === 'unreachable') {
      throw new ValidationError(TLS_UNREACHABLE);
    }
    if (reading.status === 'none') {
      throw new NotFoundError('No SSL certificate found for this domain');
    }
    if (reading.status === 'unreadable') {
      throw new ValidationError(`Failed to retrieve SSL certificate info: ${reading.reason}`);
    }

    const { certificate } = reading;
    let checks: CertificateChecks;
    try {
      ({ checks } = this.judgeCertificate(domain, reading));
    } catch (error) {
      throw new ValidationError(
        `Failed to retrieve SSL certificate info: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }

    return {
      issuer: formatIssuer(certificate),
      subject: formatCommonName(certificate.subject?.CN) || domain,
      validFrom: new Date(certificate.valid_from),
      validTo: new Date(certificate.valid_to),
      serialNumber: certificate.serialNumber,
      fingerprint: certificate.fingerprint,
      alternativeNames: dnsNames(certificate),
      valid: reading.authorized && checks.withinDates && checks.matchesHostname && checks.trusted,
      checks,
    };
  }

  /**
   * When the certificate on record for a domain expires. The record is that of the
   * last check; nothing here says that the certificate is valid for the domain.
   */
  async checkSSLExpiration(domainId: string): Promise<{
    expiring: boolean;
    hasSSL: boolean;
    expired?: boolean;
    daysUntilExpiration?: number;
    expiresAt?: Date;
    autoRenewEnabled?: boolean;
    message: string;
  }> {
    const domain = await Domain.findById(domainId);

    if (!domain) {
      throw new NotFoundError('Domain not found');
    }

    if (!domain.sslCertificate || !domain.sslCertificate.expiresAt) {
      return {
        expiring: false,
        hasSSL: false,
        message: NO_CERTIFICATE_ON_RECORD,
      };
    }

    const now = new Date();
    const expiresAt = domain.sslCertificate.expiresAt;
    const msUntilExpiration = expiresAt.getTime() - now.getTime();
    const daysUntilExpiration = Math.ceil(msUntilExpiration / DAY_MS);
    const expired = msUntilExpiration < 0;

    return {
      expiring: domain.isExpiringSoon(),
      hasSSL: true,
      expired,
      daysUntilExpiration,
      expiresAt,
      autoRenewEnabled: domain.sslCertificate.autoRenew,
      message: expired
        ? `SSL certificate expired on ${expiresAt.toISOString().slice(0, 10)}`
        : `SSL certificate expires in ${daysUntilExpiration} day${daysUntilExpiration === 1 ? '' : 's'}`,
    };
  }

  /**
   * Check if domain is available (not already in system)
   */
  async checkDomainAvailability(domain: string): Promise<{
    available: boolean;
    domain: string;
    isSubdomain?: boolean;
    rootDomain?: string;
    message?: string;
  }> {
    // Normalize domain
    const normalizedDomain = domain.toLowerCase().trim();

    // Validate domain format
    if (!this.isValidDomain(normalizedDomain)) {
      throw new ValidationError('Invalid domain format');
    }

    // Check for wildcards
    if (normalizedDomain.includes('*')) {
      throw new ValidationError('Wildcard domains are not supported');
    }

    // Only a verified domain is taken; unverified claims do not reserve a hostname
    const existingDomain = await Domain.findByDomain(normalizedDomain);

    if (existingDomain?.isVerified) {
      return {
        available: false,
        domain: normalizedDomain,
        message: 'This domain has already been registered in our system',
      };
    }

    // Check if subdomain
    const isSubdomain = this.getSubdomainDepth(normalizedDomain) > 0;
    const rootDomain = isSubdomain ? this.extractRootDomain(normalizedDomain) : normalizedDomain;

    return {
      available: true,
      domain: normalizedDomain,
      isSubdomain,
      rootDomain,
      message: 'Domain is available',
    };
  }

  /**
   * Validate domain format (including subdomains)
   */
  isValidDomain(domain: string): boolean {
    // Updated regex to support subdomains
    // Allows: example.com, api.example.com, staging.api.example.com
    const domainRegex = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/;

    // Additional checks
    if (!domainRegex.test(domain)) {
      return false;
    }

    // Check for invalid patterns
    if (domain.includes('..')) return false;
    if (domain.startsWith('.')) return false;
    if (domain.endsWith('.')) return false;
    if (domain.startsWith('-')) return false;
    if (domain.endsWith('-')) return false;

    return true;
  }

  /**
   * Whether a name can belong to a public website. Rules out IP addresses in any
   * notation, single labels and internal names; where a name resolves to is checked
   * when connecting.
   */
  private isPublicHostname(hostname: string): boolean {
    const tld = hostname.slice(hostname.lastIndexOf('.') + 1);
    return (
      hostname.length <= 253 &&
      this.isValidDomain(hostname) &&
      /^([a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(tld) &&
      !INTERNAL_TLDS.has(tld)
    );
  }

  private assertPublicHostname(hostname: string): void {
    if (!this.isPublicHostname(hostname)) {
      throw new ValidationError('Please provide a valid public domain name');
    }
  }

  /**
   * Extract root domain from subdomain
   * Example: api.example.com -> example.com
   */
  extractRootDomain(domain: string): string {
    const parts = domain.split('.');

    // If only 2 parts, it's already a root domain
    if (parts.length <= 2) {
      return domain;
    }

    // Return last two parts (domain.tld)
    return parts.slice(-2).join('.');
  }

  /**
   * Get subdomain depth
   * Example: example.com -> 0, api.example.com -> 1, staging.api.example.com -> 2
   */
  getSubdomainDepth(domain: string): number {
    const parts = domain.split('.');

    // Root domain has 2 parts (domain.tld)
    return Math.max(0, parts.length - 2);
  }

  /**
   * Transfer a domain on behalf of an administrator. This is the only entry point for
   * requests: without the recipient's consent, a transfer needs someone accountable.
   */
  async transferDomainAsAdmin(
    adminUserId: string,
    domainId: string,
    toUserId: string,
    context: { ipAddress?: string; userAgent?: string } = {}
  ): Promise<IDomainDocument> {
    const admin = await User.findById(adminUserId).select('role isBanned');
    if (admin?.role !== UserRole.ADMIN || admin.isBanned) {
      throw new ForbiddenError(TRANSFER_ADMIN_ONLY);
    }
    if (typeof toUserId !== 'string' || !isValidObjectId(toUserId)) {
      throw new ValidationError('Invalid target user ID');
    }

    const domain = await Domain.findById(domainId);
    if (!domain) {
      throw new NotFoundError('Domain not found');
    }
    const fromUserId = domain.userId.toString();
    if (fromUserId === toUserId.toLowerCase()) {
      throw new ValidationError('The target user already owns this domain');
    }

    const recipient = await User.findById(toUserId);
    if (!recipient) {
      throw new NotFoundError('Target user not found');
    }
    const recipientLimit = await this.assertHasDomainSlot(recipient, 'admin');

    const transferred = await this.transferDomain(domainId, fromUserId, toUserId, {
      recipientLimit,
      audience: 'admin',
    });

    try {
      await AuditLog.create({
        event: 'DOMAIN_TRANSFERRED',
        performedBy: new Types.ObjectId(adminUserId),
        targetType: 'domain',
        targetId: domainId,
        details: { domain: domain.domain, fromUserId, toUserId },
        ipAddress: context.ipAddress,
        userAgent: context.userAgent?.slice(0, 500),
      });
    } catch (error) {
      // The transfer is done and cannot be failed any more
      logger.error(`AUDIT FAILURE: DOMAIN_TRANSFERRED on ${domainId} by ${adminUserId}:`, error);
    }

    return transferred;
  }

  /**
   * Move a domain and its owner's links to another user. Performs no authorization of
   * the caller: requests must go through transferDomainAsAdmin or acceptTransfer.
   * @param options.recipientLimit - The recipient's domain limit, checked once more with
   *   the domain in their account; the move is undone if they are over it
   * @param options.audience - Who reads a refusal about the recipient's plan or account:
   *   the recipient, who is accepting an offer, or an administrator moving the domain
   */
  async transferDomain(
    domainId: string,
    fromUserId: string,
    toUserId: string,
    options: { recipientLimit?: number; audience?: RefusalAudience } = {}
  ): Promise<IDomainDocument> {
    const { recipientLimit = Infinity, audience = 'owner' } = options;
    if (typeof toUserId !== 'string' || !isValidObjectId(toUserId)) {
      throw new ValidationError('Invalid target user ID');
    }

    // Find domain
    const domain = await Domain.findById(domainId);
    if (!domain) {
      throw new NotFoundError('Domain not found');
    }

    // Verify fromUser exists and owns the domain
    const fromUser = await User.findById(fromUserId);
    if (!fromUser) {
      throw new ForbiddenError('You do not have permission to transfer this domain');
    }

    if (domain.userId.toString() !== fromUserId) {
      throw new ForbiddenError('You do not have permission to transfer this domain');
    }

    // Verify toUser exists
    const toUser = await User.findById(toUserId);
    if (!toUser) {
      throw new NotFoundError('Target user not found');
    }

    // Only the current owner's links move along. Other users may have links with the
    // same domain name, and a domain can be added before it is verified.
    const Link = (await import('../models/link.model')).default;
    const ownLinks = {
      domain: domain.domain,
      userId: new Types.ObjectId(fromUserId),
    };
    const movedLinks = (await Link.find(ownLinks, 'slug isActive', { lean: true })) ?? [];

    // Room for the active links is taken before anything moves
    let reserved = movedLinks.filter((link) => link.isActive).length;
    await this.reserveLinkSlots(toUser, reserved, audience);

    // Transfer domain ownership. An offer the previous owner made ends with it.
    const openOffer = domain.pendingTransfer ?? null;
    domain.userId = new Types.ObjectId(toUserId);
    domain.pendingTransfer = null;
    try {
      await domain.save();
    } catch (error) {
      await this.releaseLinkSlots(toUserId, reserved);
      // The recipient may hold a claim of their own on the hostname
      throw toClaimConflict(error, audience);
    }

    try {
      if (await this.exceedsDomainLimit(toUserId, recipientLimit)) {
        throw this.domainLimitReached(recipientLimit, audience);
      }

      await Link.updateMany(ownLinks, { $set: { userId: new Types.ObjectId(toUserId) } });

      if (movedLinks.length > 0) {
        // The owner may have switched links on or off since they were listed
        const active = await Link.countDocuments({
          _id: { $in: movedLinks.map((link) => link._id) },
          isActive: true,
        });
        if (active !== reserved) {
          await this.adjustLinkCount(toUserId, active - reserved);
          reserved = active;
        }
        await this.adjustLinkCount(fromUserId, -active);
      }
    } catch (error) {
      // Undone by hand: transactions need a replica set, which is not a requirement here
      domain.userId = ownLinks.userId;
      domain.pendingTransfer = openOffer;
      const undone = await Promise.allSettled([
        domain.save(),
        Link.updateMany(
          { _id: { $in: movedLinks.map((link) => link._id) } },
          { $set: { userId: ownLinks.userId } }
        ),
        this.adjustLinkCount(toUserId, -reserved),
      ]);
      if (undone.some(({ status }) => status === 'rejected')) {
        logger.error(`Transfer of ${domain.domain} failed and could not be fully undone`, undone);
      }
      throw error;
    } finally {
      // Moved or moved back: redirects must see where the domain and its links ended up
      invalidateDomainHostCache();
    }

    await this.forgetPreviousOwner(movedLinks, [fromUserId, toUserId]);

    logger.info(
      `Domain ${domain.domain} transferred from user ${fromUserId} to user ${toUserId}`
    );

    return domain;
  }

  /**
   * Offer a verified domain to whoever holds an email address. Nothing is looked up
   * about that address, so the answer is the same whether or not it has an account.
   */
  async offerTransfer(domainId: string, userId: string, email: unknown): Promise<IDomainDocument> {
    const domain = await this.getDomainById(domainId, userId);
    if (!domain.isVerified) {
      throw withCode(
        new ValidationError('Only a verified domain can be transferred'),
        DOMAIN_ERROR.NOT_VERIFIED
      );
    }

    const toEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (toEmail.length > MAX_EMAIL_LENGTH || !EMAIL.test(toEmail)) {
      throw withCode(
        new ValidationError('Please provide the email address of the account to transfer to'),
        DOMAIN_ERROR.INVALID_EMAIL
      );
    }
    const owner = await User.findById(userId).select('email').lean();
    if (owner?.email === toEmail) {
      throw withCode(
        new ValidationError('This domain already belongs to your account'),
        DOMAIN_ERROR.TRANSFER_TO_SELF
      );
    }

    const now = new Date();
    const offer: IDomainTransferOffer = {
      toEmail,
      offeredAt: now,
      expiresAt: new Date(now.getTime() + TRANSFER_OFFER_DAYS * DAY_MS),
    };
    const offered = await Domain.findOneAndUpdate(
      {
        _id: domain._id,
        userId: domain.userId,
        isVerified: true,
        $or: [{ pendingTransfer: null }, { 'pendingTransfer.expiresAt': { $lte: now } }],
      },
      { $set: { pendingTransfer: offer } },
      { new: true }
    );
    if (!offered) {
      throw withCode(
        new ConflictError('This domain has an open transfer offer. Cancel it before making another.'),
        DOMAIN_ERROR.TRANSFER_ALREADY_PENDING
      );
    }
    return offered;
  }

  /**
   * Withdraw the owner's transfer offer, open or expired
   */
  async cancelTransferOffer(domainId: string, userId: string): Promise<IDomainDocument> {
    const domain = await this.getDomainById(domainId, userId);
    const cancelled = await Domain.findOneAndUpdate(
      { _id: domain._id, userId: domain.userId, pendingTransfer: { $ne: null } },
      { $set: { pendingTransfer: null } },
      { new: true }
    );
    if (!cancelled) {
      throw transferNotFound();
    }
    return cancelled;
  }

  /**
   * The open offers made to an account. Offers are addressed to an email address, so
   * they are shown only to an account that has proven the address is its own.
   */
  async getIncomingTransfers(
    userId: string
  ): Promise<{ emailVerified: boolean; transfers: IncomingTransfer[] }> {
    const recipient = await User.findById(userId).select('email emailVerified').lean();
    if (!recipient) {
      throw new NotFoundError('User not found');
    }
    if (!recipient.emailVerified) {
      return { emailVerified: false, transfers: [] };
    }

    const offers = await Domain.find(this.openOffersTo(recipient))
      .sort({ 'pendingTransfer.offeredAt': -1 })
      .limit(MAX_INCOMING_TRANSFERS)
      .select('domain userId pendingTransfer')
      .lean();
    if (offers.length === 0) {
      return { emailVerified: true, transfers: [] };
    }

    const Link = (await import('../models/link.model')).default;
    const [owners, linkCounts] = await Promise.all([
      User.find({ _id: { $in: offers.map((offer) => offer.userId) } })
        .select('name email')
        .lean(),
      Link.aggregate<{ _id: { domain: string; userId: Types.ObjectId }; total: number; active: number }>([
        { $match: { $or: offers.map(({ domain, userId: owner }) => ({ domain, userId: owner })) } },
        {
          $group: {
            _id: { domain: '$domain', userId: '$userId' },
            total: { $sum: 1 },
            active: { $sum: { $cond: ['$isActive', 1, 0] } },
          },
        },
      ]),
    ]);
    const ownersById = new Map(owners.map((owner) => [String(owner._id), owner]));
    const linksByDomain = new Map(
      linkCounts.map(({ _id, total, active }) => [`${_id.domain} ${_id.userId}`, { total, active }])
    );

    return {
      emailVerified: true,
      transfers: offers.map((offer) => {
        const owner = ownersById.get(String(offer.userId));
        const pending = offer.pendingTransfer as IDomainTransferOffer;
        return {
          domainId: String(offer._id),
          domain: offer.domain,
          from: { name: owner?.name ?? '', email: owner?.email ?? '' },
          offeredAt: pending.offeredAt,
          expiresAt: pending.expiresAt,
          links: linksByDomain.get(`${offer.domain} ${offer.userId}`) ?? { total: 0, active: 0 },
        };
      }),
    };
  }

  /**
   * Accept an offer: the domain and the previous owner's links on its hostname move to
   * the recipient, if the recipient's plan has room for both.
   */
  async acceptTransfer(
    domainId: string,
    userId: string
  ): Promise<{ domain: IDomainDocument; movedLinks: number }> {
    const recipient = await this.getOfferRecipient(userId);
    const offered = await this.findOpenOffer(domainId, recipient);
    await this.assertHasDomainSlot(recipient);

    // Taking the offer off the domain is what makes it this request's to act on:
    // accepting twice, or while the owner cancels, cannot both go through
    const taken = await Domain.findOneAndUpdate(
      { ...this.openOffersTo(recipient), _id: offered._id },
      { $set: { pendingTransfer: null } }
    );
    if (!taken) {
      throw transferNotFound();
    }
    const fromUserId = String(taken.userId);

    const Link = (await import('../models/link.model')).default;
    const movedLinks = await Link.countDocuments({ domain: taken.domain, userId: taken.userId });
    try {
      const domain = await this.transferDomain(String(taken._id), fromUserId, userId, {
        recipientLimit: getEffectivePlan(recipient).limits.customDomains,
      });
      return { domain, movedLinks };
    } catch (error) {
      // Not accepted after all: the offer stays open, e.g. until the recipient has made room
      await Domain.updateOne(
        { _id: taken._id, userId: taken.userId, pendingTransfer: null },
        { $set: { pendingTransfer: taken.pendingTransfer } }
      );
      throw error;
    }
  }

  /**
   * Turn an offer down. The domain stays with its owner.
   */
  async declineTransfer(domainId: string, userId: string): Promise<void> {
    const recipient = await this.getOfferRecipient(userId);
    const offered = await this.findOpenOffer(domainId, recipient);
    const declined = await Domain.updateOne(
      { ...this.openOffersTo(recipient), _id: offered._id },
      { $set: { pendingTransfer: null } }
    );
    if (declined.modifiedCount === 0) {
      throw transferNotFound();
    }
  }

  /** The query for the offers an account may answer right now */
  private openOffersTo(recipient: { _id: unknown; email: string }): Record<string, unknown> {
    return {
      'pendingTransfer.toEmail': recipient.email,
      'pendingTransfer.expiresAt': { $gt: new Date() },
      isVerified: true,
      userId: { $ne: recipient._id },
    };
  }

  private async getOfferRecipient(userId: string): Promise<IUserDocument> {
    const recipient = await User.findById(userId);
    if (!recipient) {
      throw new NotFoundError('User not found');
    }
    if (!recipient.emailVerified) {
      throw withCode(
        new ForbiddenError('Verify your email address to answer transfer offers'),
        DOMAIN_ERROR.EMAIL_NOT_VERIFIED
      );
    }
    return recipient;
  }

  /**
   * One answer for every domain that has no open offer to this account, whether it
   * exists or not: domain IDs cannot be probed.
   */
  private async findOpenOffer(
    domainId: string,
    recipient: IUserDocument
  ): Promise<IDomainDocument> {
    const offered =
      typeof domainId === 'string' && isValidObjectId(domainId)
        ? await Domain.findOne({ ...this.openOffersTo(recipient), _id: domainId })
        : null;
    if (!offered) {
      throw transferNotFound();
    }
    return offered;
  }

  /**
   * Adjust a user's link count, the number of their ACTIVE links. Same rules as in
   * LinkService: atomic, never below zero, and only within the `limit` if there is one.
   * Returns whether it was applied.
   */
  private async adjustLinkCount(userId: string, delta: number, limit = Infinity): Promise<boolean> {
    if (delta === 0) return true;
    const count = { $ifNull: ['$quota.linksCreated', 0] };
    const withinLimit =
      limit === Infinity ? {} : { $expr: { $lte: [{ $add: [count, delta] }, limit] } };
    const result = await User.updateOne({ _id: userId, ...withinLimit }, [
      { $set: { 'quota.linksCreated': { $max: [0, { $add: [count, delta] }] } } },
    ]);
    return result.matchedCount > 0;
  }

  /**
   * Take room for a number of active links in an account's plan, or refuse.
   * @param audience - Who reads the refusal: the account itself, or someone acting on it
   */
  private async reserveLinkSlots(
    user: IUserDocument,
    slots: number,
    audience: RefusalAudience
  ): Promise<void> {
    if (slots === 0) return;
    const userId = String(user._id);
    // An expired paid plan has the room of the free plan
    const { linksLimit } = getEffectivePlan(user).limits;
    if (await this.adjustLinkCount(userId, slots, linksLimit)) return;

    const current = await User.findById(userId).select('quota.linksCreated').lean();
    const missing = Math.max(1, (current?.quota?.linksCreated ?? 0) + slots - linksLimit);
    const links = `${slots} active link${slots === 1 ? '' : 's'}`;
    const needed = `${missing} more free slot${missing === 1 ? '' : 's'}`;
    throw withCode(
      new ConflictError(
        audience === 'owner'
          ? `The domain has ${links}, but your plan allows ${linksLimit}. ` +
              `You need ${needed}: remove or deactivate links, or upgrade your plan.`
          : `The domain has ${links}, but the target user's plan allows ${linksLimit}. They need ${needed}.`
      ),
      DOMAIN_ERROR.LINK_LIMIT_REACHED
    );
  }

  /** Runs while another error is being handled, which must not be hidden */
  private async releaseLinkSlots(userId: string, slots: number): Promise<void> {
    try {
      await this.adjustLinkCount(userId, -slots);
    } catch (error) {
      logger.error(`Could not give back ${slots} link slots to user ${userId}:`, error);
    }
  }

  /**
   * Cached links and live subscriptions still name the previous owner, who would keep
   * receiving the clicks. The transfer itself is done, so failures are only logged.
   */
  private async forgetPreviousOwner(
    links: Array<{ _id: unknown; slug: string }>,
    userIds: string[]
  ): Promise<void> {
    try {
      const { CacheService } = await import('./cache.service');
      const { websocketService } = await import('./websocket.service');
      const batchSize = 50;
      for (let i = 0; i < links.length; i += batchSize) {
        await Promise.all(
          links.slice(i, i + batchSize).map(async (link) => {
            await CacheService.invalidateLinkCache(link.slug);
            await CacheService.invalidateLinkByIdCache(String(link._id));
            websocketService.dropLinkSubscribers(String(link._id));
          })
        );
      }
      for (const userId of userIds) {
        await CacheService.invalidateUserLinksCache(userId);
        await CacheService.invalidateUserAnalyticsCache(userId);
      }
    } catch (error) {
      logger.warn('Could not clear the previous owner of transferred links:', error);
    }
  }

  /**
   * Get analytics data for a domain: the clicks on the links its owner created under it
   */
  async getDomainAnalytics(
    domainId: string,
    userId: string,
    startDate?: Date,
    endDate?: Date
  ): Promise<DomainAnalytics> {
    const { links, match, retention } = await this.getDomainClicksQuery(domainId, userId, {
      startDate,
      endDate,
    });

    if (links.size === 0) {
      return {
        retention,
        totalClicks: 0,
        uniqueVisitors: 0,
        topLinks: [],
        clickTrend: [],
        referrers: [],
        countries: [],
      };
    }

    const Analytics = (await import('../models/analytics.model')).default;
    const countBy = (field: string, limit?: number): Record<string, unknown>[] => [
      { $group: { _id: field, count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } },
      ...(limit ? [{ $limit: limit }] : []),
    ];
    const day = { $dateToString: { format: '%Y-%m-%d', date: '$timestamp', timezone: 'UTC' } };

    interface Counted<T> {
      _id: T;
      count: number;
    }
    const [result] = await Analytics.aggregate<{
      visitors: Array<{ count: number }>;
      links: Counted<Types.ObjectId>[];
      days: Counted<string>[];
      referrers: Counted<string | null>[];
      countries: Counted<string | null>[];
    }>([
      { $match: match },
      {
        $facet: {
          // Visitors are told apart by their hashed address
          visitors: [{ $group: { _id: '$ip' } }, { $count: 'count' }],
          links: countBy('$linkId'),
          days: [{ $group: { _id: day, count: { $sum: 1 } } }, { $sort: { _id: 1 } }],
          referrers: countBy('$referrer.domain', TOP_SOURCES),
          countries: countBy('$location.country', TOP_SOURCES),
        } as never,
      },
    ]).option({ maxTimeMS: ANALYTICS_QUERY_TIMEOUT_MS, allowDiskUse: true });

    const topLinks = (result?.links ?? []).map(({ _id, count }) => ({
      linkId: _id,
      clicks: count,
      slug: links.get(String(_id)) ?? 'unknown',
    }));

    return {
      retention,
      totalClicks: topLinks.reduce((sum, link) => sum + link.clicks, 0),
      uniqueVisitors: result?.visitors[0]?.count ?? 0,
      topLinks,
      clickTrend: (result?.days ?? []).map(({ _id, count }) => ({ date: _id, count })),
      referrers: (result?.referrers ?? []).map(({ _id, count }) => ({
        source: _id || 'Direct',
        count,
      })),
      countries: (result?.countries ?? []).map(({ _id, count }) => ({
        country: _id || 'Unknown',
        count,
      })),
    };
  }

  /**
   * The individual clicks on a domain's links, newest first, at most `limit` of them.
   * Visitor addresses are left out, hashed or not.
   * @returns `range` is the period the rows are from: the requested one, starting no
   *   earlier than the history of the owner's plan
   */
  async getDomainClickExport(
    domainId: string,
    userId: string,
    requested: DomainDateRange = {},
    limit = MAX_EXPORT_EVENTS
  ): Promise<{
    domain: string;
    total: number;
    rows: AsyncIterable<FormattedAnalytics>;
    range: DomainDateRange;
    retention: DomainRetention;
  }> {
    const { domain, links, match, range, retention } = await this.getDomainClicksQuery(
      domainId,
      userId,
      requested
    );
    const Analytics = (await import('../models/analytics.model')).default;
    const total =
      links.size === 0
        ? 0
        : await Analytics.countDocuments(match).maxTimeMS(ANALYTICS_QUERY_TIMEOUT_MS);

    async function* read(): AsyncGenerator<FormattedAnalytics> {
      if (total === 0) return;
      const cursor = Analytics.find(match)
        .sort({ timestamp: -1 })
        .limit(limit)
        .select('timestamp linkId location device os browser referrer utm')
        .lean()
        .cursor({ batchSize: 1000 });
      try {
        for await (const event of cursor) {
          const [row] = formatAnalyticsForExport([event as unknown as IAnalyticsDocument]);
          yield { ...row, slug: links.get(row.linkId) };
        }
      } finally {
        await cursor.close();
      }
    }

    return { domain: domain.domain, total, rows: read(), range, retention };
  }

  /**
   * The owner's links on a domain, by ID, and the query for their clicks in a period.
   * Links other accounts created under the same name are never included. The period
   * starts no earlier than the history that the owner's plan includes: `range` is the
   * period that is queried. Older clicks stay stored, so a larger plan shows them again.
   */
  private async getDomainClicksQuery(
    domainId: string,
    userId: string,
    requested: DomainDateRange
  ): Promise<{
    domain: IDomainDocument;
    links: Map<string, string>;
    match: Record<string, unknown>;
    range: DomainDateRange;
    retention: DomainRetention;
  }> {
    // Find domain and verify ownership
    const domain = await Domain.findById(domainId);
    if (!domain) {
      throw new NotFoundError('Domain not found');
    }

    if (domain.userId.toString() !== userId) {
      throw new ForbiddenError('You do not have permission to access this domain');
    }

    const Link = (await import('../models/link.model')).default;
    const owned = await Link.find({ domain: domain.domain, userId: domain.userId })
      .select('slug')
      .lean();
    const links = new Map(owned.map((link) => [String(link._id), link.slug]));

    const history = await getRetentionWindow(String(domain.userId));
    // A request without a start asks for everything
    const limited =
      Number.isFinite(history.days) &&
      (!requested.startDate || requested.startDate < history.earliestDate);
    const startDate = limited ? history.earliestDate : requested.startDate;
    const { endDate } = requested;

    // A period that ended before the history starts matches nothing
    const period = {
      ...(startDate && { $gte: startDate }),
      ...(endDate && { $lte: endDate }),
    };
    const match = {
      linkId: { $in: owned.map((link) => link._id) },
      ...(Object.keys(period).length > 0 && { timestamp: period }),
    };
    return { domain, links, match, range: { startDate, endDate }, retention: { ...history, limited } };
  }

  /**
   * Whether the certificate on record for a domain expires soon or has expired.
   * `daysUntilExpiration` is null when no certificate is on record.
   */
  async checkDomainExpiration(domainId: string): Promise<{
    isExpiring: boolean;
    isExpired?: boolean;
    daysUntilExpiration: number | null;
  }> {
    const domain = await Domain.findById(domainId);
    if (!domain) {
      throw new NotFoundError('Domain not found');
    }

    // If no SSL certificate, return not expiring
    if (!domain.sslCertificate || !domain.sslCertificate.expiresAt) {
      return {
        isExpiring: false,
        daysUntilExpiration: null,
      };
    }

    const now = new Date();
    const expiresAt = domain.sslCertificate.expiresAt;
    const msUntilExpiration = expiresAt.getTime() - now.getTime();
    const daysUntilExpiration = Math.ceil(msUntilExpiration / (1000 * 60 * 60 * 24));

    const isExpiring = domain.isExpiringSoon();
    // By the clock, not by whole days: a certificate that expired an hour ago has expired
    const isExpired = msUntilExpiration < 0;

    return {
      isExpiring,
      isExpired,
      daysUntilExpiration,
    };
  }

  /**
   * Get all domains expiring within specified number of days
   * @param userId - Only this user's domains; omit for every user's (admins and jobs)
   */
  async getExpiringDomains(days: number, userId?: string): Promise<IDomainDocument[]> {
    const now = new Date();
    const futureDate = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

    // Find all domains with SSL certificates expiring within the specified days
    const domains = await Domain.find({
      ...(userId !== undefined && { userId: new Types.ObjectId(userId) }),
      sslEnabled: true,
      'sslCertificate.expiresAt': {
        $exists: true,
        $ne: null,
        $gte: now,
        $lte: futureDate,
      },
    });

    logger.info(`Found ${domains.length} domains expiring within ${days} days`);
    return domains;
  }
}

export const domainService = new DomainService();
