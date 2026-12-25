import dns from 'dns/promises';
import crypto from 'crypto';
import axios, { AxiosError } from 'axios';
import * as tls from 'tls';
import Domain, { IDomainDocument } from '../models/domain.model';
import User, { IUserDocument } from '../models/user.model';
import AuditLog from '../models/auditLog.model';
import { isValidObjectId, Types } from 'mongoose';
import { UserRole } from '../types';
import { invalidateDomainHostCache } from './domainHost.service';
import { getPlanLimits } from './planSeed.service';
import { logger } from '../utils/logger';
import {
  NotFoundError,
  ValidationError,
  ForbiddenError,
  ConflictError,
} from '../utils/errorHandler';
import {
  assertSafeUrl,
  guardedLookup,
  isPublicAddress,
  safeRequestConfig,
} from '../utils/safeHttp';

const OUTBOUND_TIMEOUT_MS = 5000;
const MAX_VERIFICATION_FILE_BYTES = 4096;
const VERIFICATION_FILE_PATH = '/.well-known/domain-verification.txt';

export const TRANSFER_ADMIN_ONLY =
  'Domain transfers are handled by our support team. Please contact support to transfer a domain.';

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
  verificationMethod?: 'dns' | 'http' | 'email';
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

    // Check if user's plan allows custom domains
    if (!this.allowsCustomDomains(user)) {
      throw new ForbiddenError(
        'Custom domains are only available for Business and Enterprise plans. Please upgrade your plan.'
      );
    }

    const hostname = String(data.domain).trim().toLowerCase();
    this.assertPublicHostname(hostname);

    // Check if domain already exists
    const existingDomain = await Domain.findByDomain(hostname);
    if (existingDomain) {
      throw new ConflictError('This domain has already been added');
    }

    // Generate verification token
    const verificationToken = this.generateVerificationToken();

    // Create DNS records for verification
    const dnsRecords = this.generateDNSRecords(hostname, verificationToken);

    // Create domain
    const domain = await Domain.create({
      domain: hostname,
      userId: new Types.ObjectId(userId),
      isVerified: false,
      verificationToken,
      verificationMethod: data.verificationMethod || 'dns',
      dnsRecords,
      sslEnabled: false,
      isActive: false, // Domain is inactive until verified
    });

    logger.info(`Domain ${hostname} added by user ${userId}`);
    return domain;
  }

  private allowsCustomDomains(user: IUserDocument): boolean {
    const plan = user.plan?.type || 'free';
    return plan !== 'free' && plan !== 'pro';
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
    if (sslEnabled && !domain.sslCertificate?.expiresAt) {
      throw new ValidationError('Validate the SSL certificate before enabling SSL');
    }

    // Update domain
    if (isActive !== undefined) domain.isActive = isActive;
    if (sslEnabled !== undefined) domain.sslEnabled = sslEnabled;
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
      case 'email':
        // Email verification is handled separately (e.g., user clicks link in email)
        throw new ValidationError('Email verification must be confirmed via email link');
      default:
        throw new ValidationError('Invalid verification method');
    }

    if (!failure) {
      // Mark domain as verified
      await domain.markAsVerified();
      domain.isActive = true;
      await domain.save();
      invalidateDomainHostCache();

      logger.info(`Domain ${domain.domain} verified successfully`);
    } else {
      throw new ValidationError(failure);
    }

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
   * Generate HTTP verification file content
   */
  generateHTTPVerificationContent(token: string): string {
    return token;
  }

  /**
   * Validate SSL certificate for a domain
   */
  async validateSSLCertificate(domain: string): Promise<{
    valid: boolean;
    issuer?: string;
    subject?: string;
    validFrom?: Date;
    expiresAt?: Date;
    expired?: boolean;
    selfSigned?: boolean;
    message?: string;
    error?: string;
  }> {
    if (!this.isPublicHostname(domain)) {
      return { valid: false, error: TLS_UNREACHABLE, message: TLS_UNREACHABLE };
    }

    return new Promise((resolve) => {
      const options = {
        host: domain,
        port: 443,
        servername: domain,
        lookup: guardedLookup, // Refuses non-public addresses
        rejectUnauthorized: false, // Allow self-signed certs for inspection
      };

      const socket = tls.connect(options, () => {
        try {
          const cert = socket.getPeerCertificate();

          if (!cert || Object.keys(cert).length === 0) {
            socket.destroy();
            resolve({
              valid: false,
              error: 'No certificate found',
              message: 'The domain does not have an SSL certificate installed',
            });
            return;
          }

          const now = new Date();
          const validFrom = new Date(cert.valid_from);
          const validTo = new Date(cert.valid_to);
          const expired = now > validTo;
          const notYetValid = now < validFrom;

          // Check if self-signed
          const selfSigned = cert.issuer && cert.subject &&
            JSON.stringify(cert.issuer) === JSON.stringify(cert.subject);

          // Format issuer string
          const issuerStr = cert.issuer
            ? `${cert.issuer.CN || ''} (${cert.issuer.O || 'Unknown'})`
            : 'Unknown';

          socket.destroy();

          resolve({
            valid: !expired && !notYetValid,
            issuer: issuerStr,
            subject: formatCommonName(cert.subject?.CN) || domain,
            validFrom,
            expiresAt: validTo,
            expired,
            selfSigned,
            message: expired
              ? `Certificate expired on ${validTo.toISOString()}`
              : notYetValid
              ? 'Certificate is not yet valid'
              : 'Certificate is valid',
          });
        } catch (error) {
          socket.destroy();
          resolve({
            valid: false,
            error: error instanceof Error ? error.message : 'Unknown error',
            message: 'Failed to parse SSL certificate',
          });
        }
      });

      const unreachable = (error: Error): void => {
        logger.debug(`SSL check failed for ${domain}: ${error.message}`);
        socket.destroy();
        resolve({ valid: false, error: TLS_UNREACHABLE, message: TLS_UNREACHABLE });
      };
      socket.on('error', unreachable);
      socket.setTimeout(OUTBOUND_TIMEOUT_MS, () => unreachable(new Error('timed out')));
    });
  }

  /**
   * Get detailed SSL certificate information
   */
  async getSSLCertificateInfo(domain: string): Promise<{
    issuer: string;
    subject: string;
    validFrom: Date;
    validTo: Date;
    serialNumber?: string;
    fingerprint?: string;
    alternativeNames: string[];
  }> {
    this.assertPublicHostname(domain);

    return new Promise((resolve, reject) => {
      const options = {
        host: domain,
        port: 443,
        servername: domain,
        lookup: guardedLookup, // Refuses non-public addresses
        rejectUnauthorized: false,
      };

      const socket = tls.connect(options, () => {
        try {
          const cert = socket.getPeerCertificate(true);

          if (!cert || Object.keys(cert).length === 0) {
            socket.destroy();
            reject(new NotFoundError('No SSL certificate found for this domain'));
            return;
          }

          const issuerStr = cert.issuer
            ? `${cert.issuer.CN || ''} (${cert.issuer.O || 'Unknown'})`
            : 'Unknown';

          const subjectStr = formatCommonName(cert.subject?.CN) || domain;

          // Extract alternative names from subjectaltname
          const altNames: string[] = [];
          if (cert.subjectaltname) {
            const names = cert.subjectaltname.split(', ');
            names.forEach((name) => {
              const match = name.match(/DNS:(.*)/);
              if (match) {
                altNames.push(match[1]);
              }
            });
          }

          socket.destroy();

          resolve({
            issuer: issuerStr,
            subject: subjectStr,
            validFrom: new Date(cert.valid_from),
            validTo: new Date(cert.valid_to),
            serialNumber: cert.serialNumber,
            fingerprint: cert.fingerprint,
            alternativeNames: altNames,
          });
        } catch (error) {
          socket.destroy();
          reject(
            new ValidationError(
              `Failed to retrieve SSL certificate info: ${error instanceof Error ? error.message : 'Unknown error'}`
            )
          );
        }
      });

      const unreachable = (error: Error): void => {
        logger.debug(`SSL check failed for ${domain}: ${error.message}`);
        socket.destroy();
        reject(new ValidationError(TLS_UNREACHABLE));
      };
      socket.on('error', unreachable);
      socket.setTimeout(OUTBOUND_TIMEOUT_MS, () => unreachable(new Error('timed out')));
    });
  }

  /**
   * Check if SSL certificate is expiring within 30 days
   */
  async checkSSLExpiration(domainId: string): Promise<{
    expiring: boolean;
    hasSSL: boolean;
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
        message: 'No SSL certificate configured for this domain',
      };
    }

    const now = new Date();
    const expiresAt = domain.sslCertificate.expiresAt;
    const msUntilExpiration = expiresAt.getTime() - now.getTime();
    const daysUntilExpiration = Math.ceil(msUntilExpiration / (1000 * 60 * 60 * 24));

    const expiring = domain.isExpiringSoon();

    return {
      expiring,
      hasSSL: true,
      daysUntilExpiration,
      expiresAt,
      autoRenewEnabled: domain.sslCertificate.autoRenew,
      message: expiring
        ? `SSL certificate expires in ${daysUntilExpiration} days`
        : 'SSL certificate is valid',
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

    // Check if domain exists
    const existingDomain = await Domain.findByDomain(normalizedDomain);

    if (existingDomain) {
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
    if (!this.allowsCustomDomains(recipient)) {
      throw new ValidationError(
        'The target user needs a Business or Enterprise plan to own a custom domain'
      );
    }

    const transferred = await this.transferDomain(domainId, fromUserId, toUserId);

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
   * the caller: requests must go through transferDomainAsAdmin.
   */
  async transferDomain(
    domainId: string,
    fromUserId: string,
    toUserId: string
  ): Promise<IDomainDocument> {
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
    await this.reserveLinkSlots(toUser, reserved);

    // Transfer domain ownership
    domain.userId = new Types.ObjectId(toUserId);
    try {
      await domain.save();
    } catch (error) {
      await this.releaseLinkSlots(toUserId, reserved);
      throw error;
    }

    try {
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

  private async reserveLinkSlots(user: IUserDocument, slots: number): Promise<void> {
    if (slots === 0) return;
    const userId = String(user._id);
    const { linksLimit } = getPlanLimits(user.plan?.type || 'free');
    if (await this.adjustLinkCount(userId, slots, linksLimit)) return;

    const current = await User.findById(userId).select('quota.linksCreated').lean();
    const missing = Math.max(1, (current?.quota?.linksCreated ?? 0) + slots - linksLimit);
    throw new ConflictError(
      `The domain has ${slots} active links, but the target user's plan allows ${linksLimit}. ` +
        `They need ${missing} more free slot${missing === 1 ? '' : 's'}.`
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
   * Get analytics data for a domain
   */
  async getDomainAnalytics(
    domainId: string,
    userId: string,
    startDate?: Date,
    endDate?: Date
  ): Promise<{
    totalClicks: number;
    uniqueVisitors: number;
    topLinks: Array<{ linkId: Types.ObjectId; clicks: number; slug: string }>;
    clickTrend: Array<{ date: string; count: number }>;
  }> {
    // Find domain and verify ownership
    const domain = await Domain.findById(domainId);
    if (!domain) {
      throw new NotFoundError('Domain not found');
    }

    if (domain.userId.toString() !== userId) {
      throw new ForbiddenError('You do not have permission to access this domain');
    }

    // Find the owner's links for this domain, never those of other users
    const Link = (await import('../models/link.model')).default;
    const links = await Link.find({ domain: domain.domain, userId: domain.userId });

    if (links.length === 0) {
      return {
        totalClicks: 0,
        uniqueVisitors: 0,
        topLinks: [],
        clickTrend: [],
      };
    }

    const linkIds = links.map((link) => link._id);

    // Build analytics query
    const Analytics = (await import('../models/analytics.model')).default;
    const matchQuery: Record<string, unknown> = {
      linkId: { $in: linkIds },
    };

    if (startDate || endDate) {
      matchQuery.timestamp = {};
      if (startDate) (matchQuery.timestamp as Record<string, unknown>).$gte = startDate;
      if (endDate) (matchQuery.timestamp as Record<string, unknown>).$lte = endDate;
    }

    // Aggregate analytics data
    const analyticsData = await Analytics.aggregate([
      { $match: matchQuery },
      {
        $group: {
          _id: '$linkId',
          totalClicks: { $sum: 1 },
          uniqueVisitors: { $addToSet: '$ip' },
        },
      },
      {
        $project: {
          _id: 1,
          totalClicks: 1,
          uniqueVisitors: { $size: '$uniqueVisitors' },
        },
      },
      { $sort: { totalClicks: -1 } },
    ]);

    // Calculate total stats
    const totalClicks = analyticsData.reduce((sum, item) => sum + item.totalClicks, 0);
    const allUniqueIPs = new Set<string>();

    // Get all analytics to calculate unique visitors across all links
    const allAnalytics = await Analytics.find(matchQuery);
    allAnalytics.forEach((a) => allUniqueIPs.add(a.ip));

    // Build top links with slug information
    const topLinks = analyticsData.map((item) => {
      const link = links.find((l) => (l._id as Types.ObjectId).toString() === item._id.toString());
      return {
        linkId: item._id,
        clicks: item.totalClicks,
        slug: link?.slug || 'unknown',
      };
    });

    // Build click trend by date
    const clicksByDate: Record<string, number> = {};
    allAnalytics.forEach((a) => {
      const date = new Date(a.timestamp).toISOString().split('T')[0];
      clicksByDate[date] = (clicksByDate[date] || 0) + 1;
    });

    const clickTrend = Object.entries(clicksByDate)
      .map(([date, count]) => ({ date, count }))
      .sort((a, b) => a.date.localeCompare(b.date));

    logger.info(`Domain analytics retrieved for ${domain.domain}`);

    return {
      totalClicks,
      uniqueVisitors: allUniqueIPs.size,
      topLinks,
      clickTrend,
    };
  }

  /**
   * Check if domain SSL certificate is expiring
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
    const isExpired = daysUntilExpiration < 0;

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
