import dns from 'dns/promises';
import crypto from 'crypto';
import axios from 'axios';
import * as tls from 'tls';
import Domain, { IDomainDocument } from '../models/domain.model';
import User from '../models/user.model';
import { Types } from 'mongoose';
import { logger } from '../utils/logger';
import {
  NotFoundError,
  ValidationError,
  ForbiddenError,
  ConflictError,
} from '../utils/errorHandler';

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
    try {
      // Check if user exists
      const user = await User.findById(userId);
      if (!user) {
        throw new NotFoundError('User not found');
      }

      // Check if user's plan allows custom domains
      const plan = user.plan?.type || 'free';
      if (plan === 'free' || plan === 'pro') {
        throw new ForbiddenError(
          'Custom domains are only available for Business and Enterprise plans. Please upgrade your plan.'
        );
      }

      // Check if domain already exists
      const existingDomain = await Domain.findByDomain(data.domain);
      if (existingDomain) {
        throw new ConflictError('This domain has already been added');
      }

      // Generate verification token
      const verificationToken = this.generateVerificationToken();

      // Create DNS records for verification
      const dnsRecords = this.generateDNSRecords(data.domain, verificationToken);

      // Create domain
      const domain = await Domain.create({
        domain: data.domain.toLowerCase(),
        userId: new Types.ObjectId(userId),
        isVerified: false,
        verificationToken,
        verificationMethod: data.verificationMethod || 'dns',
        dnsRecords,
        sslEnabled: false,
        isActive: false, // Domain is inactive until verified
      });

      logger.info(`Domain ${data.domain} added by user ${userId}`);
      return domain;
    } catch (error) {
      logger.error('Add domain error:', error);
      throw error;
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
    try {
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
    } catch (error) {
      logger.error('Get user domains error:', error);
      throw error;
    }
  }

  /**
   * Get single domain by ID
   */
  async getDomainById(domainId: string, userId: string): Promise<IDomainDocument> {
    try {
      const domain = await Domain.findById(domainId);

      if (!domain) {
        throw new NotFoundError('Domain not found');
      }

      // Verify ownership
      if (domain.userId.toString() !== userId) {
        throw new ForbiddenError('You do not have permission to access this domain');
      }

      return domain;
    } catch (error) {
      logger.error('Get domain by ID error:', error);
      throw error;
    }
  }

  /**
   * Update domain settings
   */
  async updateDomain(
    domainId: string,
    userId: string,
    updateData: Partial<IDomainDocument>
  ): Promise<IDomainDocument> {
    try {
      const domain = await this.getDomainById(domainId, userId);

      // Prevent updating immutable fields
      const forbiddenFields = ['domain', 'userId', 'verificationToken', 'isVerified'];
      const hasForbiddenFields = forbiddenFields.some((field) => field in updateData);

      if (hasForbiddenFields) {
        throw new ValidationError(
          `Cannot update the following fields: ${forbiddenFields.join(', ')}`
        );
      }

      // Update domain
      Object.assign(domain, updateData);
      await domain.save();

      logger.info(`Domain ${domainId} updated by user ${userId}`);
      return domain;
    } catch (error) {
      logger.error('Update domain error:', error);
      throw error;
    }
  }

  /**
   * Delete domain
   */
  async deleteDomain(domainId: string, userId: string): Promise<void> {
    try {
      const domain = await this.getDomainById(domainId, userId);

      await domain.deleteOne();

      logger.info(`Domain ${domainId} deleted by user ${userId}`);
    } catch (error) {
      logger.error('Delete domain error:', error);
      throw error;
    }
  }

  /**
   * Verify domain DNS records
   */
  async verifyDomain(domainId: string, userId: string): Promise<IDomainDocument> {
    try {
      const domain = await this.getDomainById(domainId, userId);

      if (domain.isVerified) {
        throw new ValidationError('Domain is already verified');
      }

      let verified = false;

      // Verify based on verification method
      switch (domain.verificationMethod) {
        case 'dns':
          verified = await this.verifyDNSRecords(domain);
          break;
        case 'http':
          verified = await this.verifyHTTPFile(domain);
          break;
        case 'email':
          // Email verification is handled separately (e.g., user clicks link in email)
          throw new ValidationError('Email verification must be confirmed via email link');
        default:
          throw new ValidationError('Invalid verification method');
      }

      if (verified) {
        // Mark domain as verified
        await domain.markAsVerified();
        domain.isActive = true;
        await domain.save();

        logger.info(`Domain ${domain.domain} verified successfully`);
      } else {
        throw new ValidationError(
          'DNS verification failed. Please ensure DNS records are correctly configured and propagated.'
        );
      }

      return domain;
    } catch (error) {
      logger.error('Verify domain error:', error);
      throw error;
    }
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
    try {
      const domain = await this.getDomainById(domainId, userId);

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
    } catch (error) {
      logger.error('Get domain verification status error:', error);
      throw error;
    }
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
    // Get server IP (in production, this should be your actual server IP)
    const serverIP = process.env.SERVER_IP || '0.0.0.0';
    const baseHost = process.env.BASE_HOST || 'tinyurl.com';

    return [
      {
        type: 'TXT',
        name: `_verification.${domain}`,
        value: verificationToken,
        verified: false,
      },
      {
        type: 'A',
        name: domain,
        value: serverIP,
        verified: false,
      },
      {
        type: 'CNAME',
        name: `www.${domain}`,
        value: baseHost,
        verified: false,
      },
    ];
  }

  /**
   * Verify all DNS records
   */
  private async verifyDNSRecords(domain: IDomainDocument): Promise<boolean> {
    try {
      // Check all DNS records
      const verifications = await Promise.all(
        domain.dnsRecords.map(async (record) => {
          switch (record.type) {
            case 'TXT':
              return (await this.checkTXTRecord(domain.domain, record.value)).verified;
            case 'A':
              return (await this.checkARecord(domain.domain, record.value)).verified;
            case 'CNAME':
              return (await this.checkCNAMERecord(domain.domain, record.value)).verified;
            default:
              return false;
          }
        })
      );

      // Domain is verified if at least TXT record is verified (most important)
      // In production, you might want to require all records to be verified
      const txtVerified = verifications[0]; // TXT record is first in the array
      return txtVerified;
    } catch (error) {
      logger.error('Verify DNS records error:', error);
      return false;
    }
  }

  /**
   * Check TXT record
   */
  private async checkTXTRecord(
    domain: string,
    expectedValue: string
  ): Promise<DNSVerificationResult> {
    try {
      const txtRecords = await dns.resolveTxt(`_verification.${domain}`);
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
      const addresses = await dns.resolve4(domain);
      const found = addresses.includes(expectedIP);

      return {
        verified: found,
        recordType: 'A',
        expectedValue: expectedIP,
        actualValue: addresses.join(', ') || null,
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
      const cname = await dns.resolveCname(`www.${domain}`);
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
   */
  private async verifyHTTPFile(domain: IDomainDocument): Promise<boolean> {
    try {
      const verificationUrl = `http://${domain.domain}/.well-known/domain-verification.txt`;

      const response = await axios.get(verificationUrl, {
        timeout: 10000,
        validateStatus: (status: number) => status === 200,
      });

      const content = response.data.trim();
      return content === domain.verificationToken;
    } catch (error) {
      logger.warn(`HTTP verification failed for ${domain.domain}:`, error);
      return false;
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
    return new Promise((resolve) => {
      const options = {
        host: domain,
        port: 443,
        servername: domain,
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
            subject: cert.subject?.CN || domain,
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

      socket.on('error', (error: Error) => {
        socket.destroy();
        resolve({
          valid: false,
          error: error.message,
          message: `SSL connection failed: ${error.message}`,
        });
      });

      // Timeout after 10 seconds
      socket.setTimeout(10000, () => {
        socket.destroy();
        resolve({
          valid: false,
          error: 'Connection timeout',
          message: 'SSL connection timed out after 10 seconds',
        });
      });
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
    return new Promise((resolve, reject) => {
      const options = {
        host: domain,
        port: 443,
        servername: domain,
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

          const subjectStr = cert.subject?.CN || domain;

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

      socket.on('error', (error: Error) => {
        socket.destroy();
        reject(new ValidationError(`SSL connection failed: ${error.message}`));
      });

      socket.setTimeout(10000, () => {
        socket.destroy();
        reject(new ValidationError('SSL connection timed out'));
      });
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
    try {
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
    } catch (error) {
      logger.error('Check SSL expiration error:', error);
      throw error;
    }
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
    try {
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
    } catch (error) {
      logger.error('Check domain availability error:', error);
      throw error;
    }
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
   * Transfer domain ownership to another user
   */
  async transferDomain(
    domainId: string,
    fromUserId: string,
    toUserId: string
  ): Promise<IDomainDocument> {
    try {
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

      // Transfer domain ownership
      domain.userId = new Types.ObjectId(toUserId);
      await domain.save();

      // Transfer all links using this domain to the new owner
      const Link = (await import('../models/link.model')).default;
      await Link.updateMany(
        { domain: domain.domain },
        { $set: { userId: new Types.ObjectId(toUserId) } }
      );

      logger.info(
        `Domain ${domain.domain} transferred from user ${fromUserId} to user ${toUserId}`
      );

      return domain;
    } catch (error) {
      logger.error('Transfer domain error:', error);
      throw error;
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
    try {
      // Find domain and verify ownership
      const domain = await Domain.findById(domainId);
      if (!domain) {
        throw new NotFoundError('Domain not found');
      }

      if (domain.userId.toString() !== userId) {
        throw new ForbiddenError('You do not have permission to access this domain');
      }

      // Find all links for this domain
      const Link = (await import('../models/link.model')).default;
      const links = await Link.find({ domain: domain.domain });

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
    } catch (error) {
      logger.error('Get domain analytics error:', error);
      throw error;
    }
  }

  /**
   * Check if domain SSL certificate is expiring
   */
  async checkDomainExpiration(domainId: string): Promise<{
    isExpiring: boolean;
    isExpired?: boolean;
    daysUntilExpiration: number | null;
  }> {
    try {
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
    } catch (error) {
      logger.error('Check domain expiration error:', error);
      throw error;
    }
  }

  /**
   * Get all domains expiring within specified number of days
   */
  async getExpiringDomains(days: number): Promise<IDomainDocument[]> {
    try {
      const now = new Date();
      const futureDate = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

      // Find all domains with SSL certificates expiring within the specified days
      const domains = await Domain.find({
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
    } catch (error) {
      logger.error('Get expiring domains error:', error);
      throw error;
    }
  }
}

export const domainService = new DomainService();
