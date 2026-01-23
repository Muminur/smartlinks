import dns from 'dns/promises';
import crypto from 'crypto';
import axios from 'axios';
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
}

export const domainService = new DomainService();
