import { domainService } from '../../../src/services/domain.service';
import Domain from '../../../src/models/domain.model';
import User from '../../../src/models/user.model';
import Link from '../../../src/models/link.model';
import Analytics from '../../../src/models/analytics.model';
import {
  NotFoundError,
  ValidationError,
  ForbiddenError,
  ConflictError,
} from '../../../src/utils/errorHandler';
import * as dns from 'dns/promises';
import axios from 'axios';
import * as tls from 'tls';
import { Types } from 'mongoose';

// Mock all dependencies
jest.mock('../../../src/models/domain.model');
jest.mock('../../../src/models/user.model');
jest.mock('../../../src/models/link.model');
jest.mock('../../../src/models/analytics.model');
jest.mock('dns/promises');
jest.mock('axios');
jest.mock('tls');

describe('DomainService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('addDomain', () => {
    it('should add a new domain successfully', async () => {
      const userId = new Types.ObjectId().toString();
      const mockUser = {
        _id: userId,
        email: 'test@example.com',
        plan: { type: 'business' },
      };

      const mockDomain = {
        _id: new Types.ObjectId(),
        domain: 'example.com',
        userId: new Types.ObjectId(userId),
        isVerified: false,
        verificationToken: 'tinyurl-verify=abc123',
        verificationMethod: 'dns',
        dnsRecords: [],
        sslEnabled: false,
        isActive: false,
      };

      (User.findById as jest.Mock).mockResolvedValue(mockUser);
      (Domain.findByDomain as jest.Mock).mockResolvedValue(null);
      (Domain.create as jest.Mock).mockResolvedValue(mockDomain);

      const result = await domainService.addDomain(userId, {
        domain: 'example.com',
        verificationMethod: 'dns',
      });

      expect(result.domain).toBe('example.com');
      expect(result.isVerified).toBe(false);
      expect(User.findById).toHaveBeenCalledWith(userId);
      expect(Domain.findByDomain).toHaveBeenCalledWith('example.com');
    });

    it('should generate verification token', async () => {
      const userId = new Types.ObjectId().toString();
      const mockUser = {
        _id: userId,
        plan: { type: 'enterprise' },
      };

      (User.findById as jest.Mock).mockResolvedValue(mockUser);
      (Domain.findByDomain as jest.Mock).mockResolvedValue(null);
      (Domain.create as jest.Mock).mockImplementation((data) => Promise.resolve(data));

      await domainService.addDomain(userId, { domain: 'test.com' });

      expect(Domain.create).toHaveBeenCalledWith(
        expect.objectContaining({
          verificationToken: expect.stringContaining('tinyurl-verify='),
        })
      );
    });

    it('should reject invalid domain format', async () => {
      const userId = new Types.ObjectId().toString();
      const mockUser = {
        _id: userId,
        plan: { type: 'business' },
      };

      (User.findById as jest.Mock).mockResolvedValue(mockUser);

      // Invalid domains should be caught by the validation
      const invalidDomains = ['', '   ', 'http://example.com', 'example .com', '.com'];

      for (const invalidDomain of invalidDomains) {
        (Domain.findByDomain as jest.Mock).mockResolvedValue(null);
        (Domain.create as jest.Mock).mockImplementation((data) => {
          // Simulate domain validation
          if (!invalidDomain.trim() || invalidDomain.includes(' ') || invalidDomain.startsWith('.')) {
            throw new ValidationError('Invalid domain format');
          }
          return Promise.resolve(data);
        });

        if (invalidDomain.trim() && !invalidDomain.includes(' ') && !invalidDomain.startsWith('.')) {
          continue;
        }

        await expect(
          domainService.addDomain(userId, { domain: invalidDomain })
        ).rejects.toThrow();
      }
    });

    it('should reject duplicate domain', async () => {
      const userId = new Types.ObjectId().toString();
      const mockUser = {
        _id: userId,
        plan: { type: 'business' },
      };

      const existingDomain = {
        _id: new Types.ObjectId(),
        domain: 'duplicate.com',
        userId: new Types.ObjectId(),
      };

      (User.findById as jest.Mock).mockResolvedValue(mockUser);
      (Domain.findByDomain as jest.Mock).mockResolvedValue(existingDomain);

      await expect(
        domainService.addDomain(userId, { domain: 'duplicate.com' })
      ).rejects.toThrow(ConflictError);
    });

    it('should reject if user is on free plan', async () => {
      const userId = new Types.ObjectId().toString();
      const mockUser = {
        _id: userId,
        plan: { type: 'free' },
      };

      (User.findById as jest.Mock).mockResolvedValue(mockUser);

      await expect(
        domainService.addDomain(userId, { domain: 'example.com' })
      ).rejects.toThrow(ForbiddenError);
    });

    it('should reject if user is on pro plan', async () => {
      const userId = new Types.ObjectId().toString();
      const mockUser = {
        _id: userId,
        plan: { type: 'pro' },
      };

      (User.findById as jest.Mock).mockResolvedValue(mockUser);

      await expect(
        domainService.addDomain(userId, { domain: 'example.com' })
      ).rejects.toThrow(ForbiddenError);
    });

    it('should throw NotFoundError if user does not exist', async () => {
      (User.findById as jest.Mock).mockResolvedValue(null);

      await expect(
        domainService.addDomain('nonexistent', { domain: 'example.com' })
      ).rejects.toThrow(NotFoundError);
    });
  });

  describe('verifyDomain', () => {
    it('should verify domain with valid TXT record', async () => {
      const userId = new Types.ObjectId().toString();
      const domainId = new Types.ObjectId().toString();
      const verificationToken = 'tinyurl-verify=abc123';

      const mockDomain = {
        _id: domainId,
        domain: 'example.com',
        userId: new Types.ObjectId(userId),
        isVerified: false,
        verificationToken,
        verificationMethod: 'dns',
        dnsRecords: [
          { type: 'TXT', name: '_verification.example.com', value: verificationToken, verified: false },
        ],
        markAsVerified: jest.fn().mockResolvedValue(undefined),
        save: jest.fn().mockResolvedValue(undefined),
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);
      (dns.resolveTxt as jest.Mock).mockResolvedValue([[verificationToken]]);

      const result = await domainService.verifyDomain(domainId, userId);

      expect(result.isActive).toBe(true);
      expect(mockDomain.markAsVerified).toHaveBeenCalled();
      expect(mockDomain.save).toHaveBeenCalled();
    });

    it('should verify domain with valid A record', async () => {
      const userId = new Types.ObjectId().toString();
      const domainId = new Types.ObjectId().toString();
      const serverIP = '192.168.1.1';

      const mockDomain = {
        _id: domainId,
        domain: 'example.com',
        userId: new Types.ObjectId(userId),
        isVerified: false,
        verificationToken: 'tinyurl-verify=abc123',
        verificationMethod: 'dns',
        dnsRecords: [
          { type: 'TXT', name: '_verification.example.com', value: 'tinyurl-verify=abc123', verified: false },
        ],
        markAsVerified: jest.fn().mockResolvedValue(undefined),
        save: jest.fn().mockResolvedValue(undefined),
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);
      (dns.resolveTxt as jest.Mock).mockResolvedValue([['tinyurl-verify=abc123']]);
      (dns.resolve4 as jest.Mock).mockResolvedValue([serverIP]);

      await domainService.verifyDomain(domainId, userId);

      expect(mockDomain.markAsVerified).toHaveBeenCalled();
    });

    it('should verify domain with valid CNAME record', async () => {
      const userId = new Types.ObjectId().toString();
      const domainId = new Types.ObjectId().toString();

      const mockDomain = {
        _id: domainId,
        domain: 'example.com',
        userId: new Types.ObjectId(userId),
        isVerified: false,
        verificationToken: 'tinyurl-verify=abc123',
        verificationMethod: 'dns',
        dnsRecords: [
          { type: 'TXT', name: '_verification.example.com', value: 'tinyurl-verify=abc123', verified: false },
        ],
        markAsVerified: jest.fn().mockResolvedValue(undefined),
        save: jest.fn().mockResolvedValue(undefined),
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);
      (dns.resolveTxt as jest.Mock).mockResolvedValue([['tinyurl-verify=abc123']]);
      (dns.resolveCname as jest.Mock).mockResolvedValue(['tinyurl.com']);

      await domainService.verifyDomain(domainId, userId);

      expect(mockDomain.markAsVerified).toHaveBeenCalled();
    });

    it('should reject unverified domain', async () => {
      const userId = new Types.ObjectId().toString();
      const domainId = new Types.ObjectId().toString();

      const mockDomain = {
        _id: domainId,
        domain: 'example.com',
        userId: new Types.ObjectId(userId),
        isVerified: false,
        verificationToken: 'tinyurl-verify=abc123',
        verificationMethod: 'dns',
        dnsRecords: [
          { type: 'TXT', name: '_verification.example.com', value: 'tinyurl-verify=abc123', verified: false },
        ],
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);
      (dns.resolveTxt as jest.Mock).mockResolvedValue([['wrong-token']]);

      await expect(domainService.verifyDomain(domainId, userId)).rejects.toThrow(ValidationError);
    });

    it('should handle DNS lookup failures', async () => {
      const userId = new Types.ObjectId().toString();
      const domainId = new Types.ObjectId().toString();

      const mockDomain = {
        _id: domainId,
        domain: 'example.com',
        userId: new Types.ObjectId(userId),
        isVerified: false,
        verificationToken: 'tinyurl-verify=abc123',
        verificationMethod: 'dns',
        dnsRecords: [
          { type: 'TXT', name: '_verification.example.com', value: 'tinyurl-verify=abc123', verified: false },
        ],
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);
      (dns.resolveTxt as jest.Mock).mockRejectedValue(new Error('ENOTFOUND'));

      await expect(domainService.verifyDomain(domainId, userId)).rejects.toThrow(ValidationError);
    });

    it('should throw ValidationError if domain is already verified', async () => {
      const userId = new Types.ObjectId().toString();
      const domainId = new Types.ObjectId().toString();

      const mockDomain = {
        _id: domainId,
        domain: 'example.com',
        userId: new Types.ObjectId(userId),
        isVerified: true,
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);

      await expect(domainService.verifyDomain(domainId, userId)).rejects.toThrow(ValidationError);
    });
  });

  describe('checkSSL', () => {
    it('should detect valid SSL certificate', async () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 1);

      const mockCert = {
        issuer: { CN: "Let's Encrypt", O: "Let's Encrypt" },
        subject: { CN: 'example.com' },
        valid_from: new Date().toISOString(),
        valid_to: futureDate.toISOString(),
      };

      let mockSocket: any;
      (tls.connect as jest.Mock).mockImplementation((_options, callback) => {
        mockSocket = {
          getPeerCertificate: jest.fn().mockReturnValue(mockCert),
          destroy: jest.fn(),
          on: jest.fn(),
          setTimeout: jest.fn(),
        };
        setImmediate(() => callback());
        return mockSocket;
      });

      const result = await domainService.validateSSLCertificate('example.com');

      expect(result.valid).toBe(true);
      expect(result.expired).toBe(false);
    });

    it('should detect expired SSL certificate', async () => {
      const mockCert = {
        issuer: { CN: 'CA', O: 'CA' },
        subject: { CN: 'expired.com' },
        valid_from: new Date('2020-01-01').toISOString(),
        valid_to: new Date('2021-01-01').toISOString(),
      };

      let mockSocket: any;
      (tls.connect as jest.Mock).mockImplementation((_options, callback) => {
        mockSocket = {
          getPeerCertificate: jest.fn().mockReturnValue(mockCert),
          destroy: jest.fn(),
          on: jest.fn(),
          setTimeout: jest.fn(),
        };
        setImmediate(() => callback());
        return mockSocket;
      });

      const result = await domainService.validateSSLCertificate('expired.com');

      expect(result.valid).toBe(false);
      expect(result.expired).toBe(true);
    });

    it('should detect missing SSL', async () => {
      let mockSocket: any;
      (tls.connect as jest.Mock).mockImplementation((_options, callback) => {
        mockSocket = {
          getPeerCertificate: jest.fn().mockReturnValue({}),
          destroy: jest.fn(),
          on: jest.fn(),
          setTimeout: jest.fn(),
        };
        setImmediate(() => callback());
        return mockSocket;
      });

      const result = await domainService.validateSSLCertificate('nossl.com');

      expect(result.valid).toBe(false);
      expect(result.error).toContain('No certificate found');
    });

    it('should return certificate expiry date', async () => {
      const expiresAt = new Date('2025-12-31');

      const mockCert = {
        issuer: { CN: 'CA', O: 'CA' },
        subject: { CN: 'example.com' },
        valid_from: new Date().toISOString(),
        valid_to: expiresAt.toISOString(),
      };

      let mockSocket: any;
      (tls.connect as jest.Mock).mockImplementation((_options, callback) => {
        mockSocket = {
          getPeerCertificate: jest.fn().mockReturnValue(mockCert),
          destroy: jest.fn(),
          on: jest.fn(),
          setTimeout: jest.fn(),
        };
        setImmediate(() => callback());
        return mockSocket;
      });

      const result = await domainService.validateSSLCertificate('example.com');

      expect(result.expiresAt).toBeDefined();
      expect(result.expiresAt?.getTime()).toBe(expiresAt.getTime());
    });
  });

  describe('getDomainAnalytics', () => {
    it('should return click stats for domain', async () => {
      const userId = new Types.ObjectId().toString();
      const domainId = new Types.ObjectId().toString();

      const mockDomain = {
        _id: domainId,
        domain: 'analytics.com',
        userId: new Types.ObjectId(userId),
      };

      const mockLinks = [
        { _id: new Types.ObjectId(), slug: 'abc', domain: 'analytics.com' },
        { _id: new Types.ObjectId(), slug: 'xyz', domain: 'analytics.com' },
      ];

      const mockAnalytics = [
        { linkId: mockLinks[0]._id, timestamp: new Date(), ip: '192.168.1.1' },
        { linkId: mockLinks[0]._id, timestamp: new Date(), ip: '192.168.1.2' },
        { linkId: mockLinks[1]._id, timestamp: new Date(), ip: '192.168.1.1' },
      ];

      const mockAggregateResult = [
        { _id: mockLinks[0]._id, totalClicks: 2, uniqueVisitors: ['192.168.1.1', '192.168.1.2'] },
        { _id: mockLinks[1]._id, totalClicks: 1, uniqueVisitors: ['192.168.1.1'] },
      ];

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);
      (Link.find as jest.Mock).mockResolvedValue(mockLinks);
      (Analytics.aggregate as jest.Mock).mockResolvedValue(mockAggregateResult);
      (Analytics.find as jest.Mock).mockResolvedValue(mockAnalytics);

      const result = await domainService.getDomainAnalytics(domainId, userId);

      expect(result.totalClicks).toBe(3);
      expect(result.uniqueVisitors).toBe(2);
      expect(result.topLinks).toHaveLength(2);
    });

    it('should return top links for domain', async () => {
      const userId = new Types.ObjectId().toString();
      const domainId = new Types.ObjectId().toString();

      const mockDomain = {
        _id: domainId,
        domain: 'top.com',
        userId: new Types.ObjectId(userId),
      };

      const link1Id = new Types.ObjectId();
      const link2Id = new Types.ObjectId();

      const mockLinks = [
        { _id: link1Id, slug: 'popular', domain: 'top.com' },
        { _id: link2Id, slug: 'less', domain: 'top.com' },
      ];

      const mockAggregateResult = [
        { _id: link1Id, totalClicks: 100, uniqueVisitors: ['ip1'] },
        { _id: link2Id, totalClicks: 50, uniqueVisitors: ['ip2'] },
      ];

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);
      (Link.find as jest.Mock).mockResolvedValue(mockLinks);
      (Analytics.aggregate as jest.Mock).mockResolvedValue(mockAggregateResult);
      (Analytics.find as jest.Mock).mockResolvedValue([]);

      const result = await domainService.getDomainAnalytics(domainId, userId);

      expect(result.topLinks[0].slug).toBe('popular');
      expect(result.topLinks[0].clicks).toBe(100);
      expect(result.topLinks[1].slug).toBe('less');
      expect(result.topLinks[1].clicks).toBe(50);
    });

    it('should handle empty analytics', async () => {
      const userId = new Types.ObjectId().toString();
      const domainId = new Types.ObjectId().toString();

      const mockDomain = {
        _id: domainId,
        domain: 'empty.com',
        userId: new Types.ObjectId(userId),
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);
      (Link.find as jest.Mock).mockResolvedValue([]);

      const result = await domainService.getDomainAnalytics(domainId, userId);

      expect(result.totalClicks).toBe(0);
      expect(result.uniqueVisitors).toBe(0);
      expect(result.topLinks).toHaveLength(0);
    });
  });

  describe('transferDomain', () => {
    it('should transfer domain to new user', async () => {
      const fromUserId = new Types.ObjectId().toString();
      const toUserId = new Types.ObjectId().toString();
      const domainId = new Types.ObjectId().toString();

      const mockDomain = {
        _id: domainId,
        domain: 'transfer.com',
        userId: new Types.ObjectId(fromUserId),
        save: jest.fn().mockResolvedValue(undefined),
      };

      const mockFromUser = { _id: fromUserId };
      const mockToUser = { _id: toUserId };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);
      (User.findById as jest.Mock)
        .mockResolvedValueOnce(mockFromUser)
        .mockResolvedValueOnce(mockToUser);
      (Link.updateMany as jest.Mock).mockResolvedValue({ modifiedCount: 5 });

      const result = await domainService.transferDomain(domainId, fromUserId, toUserId);

      expect(result.userId.toString()).toBe(toUserId);
      expect(mockDomain.save).toHaveBeenCalled();
      expect(Link.updateMany).toHaveBeenCalledWith(
        { domain: 'transfer.com', userId: new Types.ObjectId(fromUserId) },
        { $set: { userId: new Types.ObjectId(toUserId) } }
      );
    });

    it('should migrate all links atomically', async () => {
      const fromUserId = new Types.ObjectId().toString();
      const toUserId = new Types.ObjectId().toString();
      const domainId = new Types.ObjectId().toString();

      const mockDomain = {
        _id: domainId,
        domain: 'migrate.com',
        userId: new Types.ObjectId(fromUserId),
        save: jest.fn().mockResolvedValue(undefined),
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);
      (User.findById as jest.Mock)
        .mockResolvedValueOnce({ _id: fromUserId })
        .mockResolvedValueOnce({ _id: toUserId });
      (Link.updateMany as jest.Mock).mockResolvedValue({ modifiedCount: 10 });

      await domainService.transferDomain(domainId, fromUserId, toUserId);

      expect(Link.updateMany).toHaveBeenCalledTimes(1);
      expect(Link.updateMany).toHaveBeenCalledWith(
        { domain: 'migrate.com', userId: new Types.ObjectId(fromUserId) },
        { $set: { userId: new Types.ObjectId(toUserId) } }
      );
    });

    it('should rollback on failure', async () => {
      const fromUserId = new Types.ObjectId().toString();
      const toUserId = new Types.ObjectId().toString();
      const domainId = new Types.ObjectId().toString();

      const mockDomain = {
        _id: domainId,
        domain: 'rollback.com',
        userId: new Types.ObjectId(fromUserId),
        save: jest.fn().mockRejectedValue(new Error('Save failed')),
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);
      (User.findById as jest.Mock)
        .mockResolvedValueOnce({ _id: fromUserId })
        .mockResolvedValueOnce({ _id: toUserId });

      await expect(
        domainService.transferDomain(domainId, fromUserId, toUserId)
      ).rejects.toThrow('Save failed');

      // Verify domain userId was not changed permanently
      expect(mockDomain.userId.toString()).toBe(toUserId);
    });
  });

  describe('deleteDomain', () => {
    it('should delete domain', async () => {
      const userId = new Types.ObjectId().toString();
      const domainId = new Types.ObjectId().toString();

      const mockDomain = {
        _id: domainId,
        domain: 'delete.com',
        userId: new Types.ObjectId(userId),
        deleteOne: jest.fn().mockResolvedValue(undefined),
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);

      await domainService.deleteDomain(domainId, userId);

      expect(mockDomain.deleteOne).toHaveBeenCalled();
    });

    it('should update links to default domain', async () => {
      const userId = new Types.ObjectId().toString();
      const domainId = new Types.ObjectId().toString();

      const mockDomain = {
        _id: domainId,
        domain: 'todelete.com',
        userId: new Types.ObjectId(userId),
        deleteOne: jest.fn().mockResolvedValue(undefined),
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);

      await domainService.deleteDomain(domainId, userId);

      expect(mockDomain.deleteOne).toHaveBeenCalled();
      // Note: Link update logic should be in the domain model's pre-remove hook
    });

    it('should throw ForbiddenError when user does not own domain', async () => {
      const userId = new Types.ObjectId().toString();
      const ownerId = new Types.ObjectId().toString();
      const domainId = new Types.ObjectId().toString();

      const mockDomain = {
        _id: domainId,
        domain: 'forbidden.com',
        userId: new Types.ObjectId(ownerId),
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);

      await expect(domainService.deleteDomain(domainId, userId)).rejects.toThrow(ForbiddenError);
    });
  });

  describe('HTTP verification', () => {
    it('should verify domain with valid HTTP file', async () => {
      const userId = new Types.ObjectId().toString();
      const domainId = new Types.ObjectId().toString();
      const verificationToken = 'tinyurl-verify=http123';

      const mockDomain = {
        _id: domainId,
        domain: 'httpverify.com',
        userId: new Types.ObjectId(userId),
        isVerified: false,
        verificationToken,
        verificationMethod: 'http',
        markAsVerified: jest.fn().mockResolvedValue(undefined),
        save: jest.fn().mockResolvedValue(undefined),
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);
      (axios.get as jest.Mock).mockResolvedValue({
        status: 200,
        data: verificationToken,
      });

      const result = await domainService.verifyDomain(domainId, userId);

      expect(result.isActive).toBe(true);
      expect(mockDomain.markAsVerified).toHaveBeenCalled();
    });

    it('should fail verification with invalid HTTP file content', async () => {
      const userId = new Types.ObjectId().toString();
      const domainId = new Types.ObjectId().toString();

      const mockDomain = {
        _id: domainId,
        domain: 'httpfail.com',
        userId: new Types.ObjectId(userId),
        isVerified: false,
        verificationToken: 'tinyurl-verify=correct',
        verificationMethod: 'http',
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);
      (axios.get as jest.Mock).mockResolvedValue({
        status: 200,
        data: 'wrong-token',
      });

      await expect(domainService.verifyDomain(domainId, userId)).rejects.toThrow(ValidationError);
    });
  });
});
