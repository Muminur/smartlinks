import { domainService } from '../src/services/domain.service';
import Domain from '../src/models/domain.model';
import User from '../src/models/user.model';
import { NotFoundError, ValidationError } from '../src/utils/errorHandler';
import * as tls from 'tls';
import { Types } from 'mongoose';

// Mock dependencies
jest.mock('../src/models/domain.model');
jest.mock('../src/models/user.model');
jest.mock('tls');

// Real ObjectIds: the service validates ids and queries by them
const DOMAIN_ID = new Types.ObjectId().toString();
const OWNER_ID = new Types.ObjectId().toString();
const TARGET_ID = new Types.ObjectId().toString();

/** A query that can be narrowed with select() and lean() and resolves to `result` */
const narrowed = <T>(result: T) => ({ select: () => ({ lean: () => Promise.resolve(result) }) });

/** Domain.find answering like the database: only the documents within the queried expiry range */
const findExpiring = (docs: any[]) =>
  (Domain.find as jest.Mock).mockImplementation(async (query: any) => {
    const range = query['sslCertificate.expiresAt'];
    return docs.filter(
      ({ sslEnabled, sslCertificate }) =>
        sslEnabled === query.sslEnabled &&
        sslCertificate?.expiresAt >= range.$gte &&
        sslCertificate?.expiresAt <= range.$lte
    );
  });

describe('DomainService - SSL Certificate Validation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('validateSSLCertificate', () => {
    beforeEach(() => {
      // The module is mocked; names are judged by the real rules all the same
      (tls.checkServerIdentity as jest.Mock).mockImplementation(
        jest.requireActual('tls').checkServerIdentity
      );
    });

    it('should validate a valid SSL certificate', async () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 1); // 1 year from now

      const mockCert = {
        issuer: {
          CN: "Let's Encrypt Authority X3",
          O: "Let's Encrypt",
          C: 'US',
        },
        subject: {
          CN: 'example.com',
        },
        valid_from: new Date('2024-01-01').toISOString(),
        valid_to: futureDate.toISOString(),
        subjectaltname: 'DNS:example.com, DNS:www.example.com',
      };

      // Mock TLS connection
      let mockSocket: any;

      (tls.connect as jest.Mock).mockImplementation((_options, callback) => {
        mockSocket = {
          // As the TLS library reports a certificate it accepts
          authorized: true,
          getPeerCertificate: jest.fn().mockReturnValue(mockCert),
          destroy: jest.fn(),
          on: jest.fn(),
          setTimeout: jest.fn(),
        };
        // Call callback synchronously using setImmediate to avoid scoping issues
        setImmediate(() => callback());
        return mockSocket;
      });

      const result = await domainService.validateSSLCertificate('example.com');

      expect(result.valid).toBe(true);
      expect(result.checks).toEqual({ withinDates: true, matchesHostname: true, trusted: true });
      expect(result.issuer).toContain("Let's Encrypt");
      expect(result.expiresAt).toBeDefined();
      expect(result.subject).toBe('example.com');
      expect(result.names).toEqual(['example.com', 'www.example.com']);

      // The certificate of one site does not make another one valid
      const other = await domainService.validateSSLCertificate('shop.example.org');
      expect(other.valid).toBe(false);
      expect(other.checks).toMatchObject({ withinDates: true, matchesHostname: false });
      expect(other.message).toContain('does not list shop.example.org');
    });

    it('should detect expired SSL certificate', async () => {
      const mockCert = {
        issuer: {
          CN: 'CA Authority',
          O: 'CA',
          C: 'US',
        },
        subject: {
          CN: 'expired.com',
        },
        valid_from: new Date('2022-01-01').toISOString(),
        valid_to: new Date('2023-01-01').toISOString(),
        subjectaltname: 'DNS:expired.com',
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
      expect(result.message).toContain('expired');
    });

    it('should handle self-signed certificates', async () => {
      const issuerAndSubject = {
        CN: 'self-signed.com',
        O: 'Self',
      };

      const mockCert = {
        issuer: issuerAndSubject,
        subject: issuerAndSubject,
        valid_from: new Date().toISOString(),
        valid_to: new Date('2025-12-31').toISOString(),
        subjectaltname: 'DNS:self-signed.com',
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

      const result = await domainService.validateSSLCertificate('self-signed.com');

      expect(result.selfSigned).toBe(true);
      expect(result.valid).toBe(false);
      expect(result.checks?.trusted).toBe(false);
    });

    it('should handle connection errors gracefully', async () => {
      (tls.connect as jest.Mock).mockImplementation(() => {
        const mockSocket = {
          on: jest.fn((event, callback) => {
            if (event === 'error') {
              callback(new Error('Connection refused'));
            }
          }),
          destroy: jest.fn(),
        };
        return mockSocket;
      });

      const result = await domainService.validateSSLCertificate('nonexistent.com');

      expect(result.valid).toBe(false);
      expect(result.error).toBeDefined();
      expect(result.message).toBe('Could not establish a secure connection to the domain');
      expect(JSON.stringify(result)).not.toContain('Connection refused');
    });
  });

  describe('getSSLCertificateInfo', () => {
    it('should return detailed SSL certificate information', async () => {
      const mockCert = {
        issuer: {
          CN: "Let's Encrypt Authority X3",
          O: "Let's Encrypt",
          C: 'US',
        },
        subject: {
          CN: 'example.com',
          O: 'Example Org',
        },
        valid_from: new Date('2024-01-01').toISOString(),
        valid_to: new Date('2025-12-31').toISOString(),
        subjectaltname: 'DNS:example.com, DNS:www.example.com',
        serialNumber: '1234567890ABCDEF',
        fingerprint: 'AA:BB:CC:DD:EE:FF',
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

      const info = await domainService.getSSLCertificateInfo('example.com');

      expect(info.issuer).toContain("Let's Encrypt");
      expect(info.subject).toBe('example.com');
      expect(info.validFrom).toBeDefined();
      expect(info.validTo).toBeDefined();
      expect(info.serialNumber).toBe('1234567890ABCDEF');
      expect(info.alternativeNames).toContain('example.com');
      expect(info.alternativeNames).toContain('www.example.com');
      // The details of a certificate are not a statement that it is a good one
      expect(info.valid).toBe(false);
      expect(info.checks).toMatchObject({ withinDates: false, trusted: false });
    });
  });

  describe('checkSSLExpiration', () => {
    it('should detect certificates expiring within 30 days', async () => {
      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + 20); // Expires in 20 days

      const mockDomain = {
        _id: 'domain123',
        domain: 'example.com',
        sslCertificate: {
          issuer: "Let's Encrypt",
          expiresAt,
          autoRenew: true,
        },
        isExpiringSoon: jest.fn().mockReturnValue(true),
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);

      const result = await domainService.checkSSLExpiration('domain123');

      expect(result.expiring).toBe(true);
      expect(result.daysUntilExpiration).toBeLessThan(30);
      expect(result.autoRenewEnabled).toBe(true);
    });

    it('should return false for certificates expiring after 30 days', async () => {
      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + 60); // Expires in 60 days

      const mockDomain = {
        _id: 'domain123',
        domain: 'example.com',
        sslCertificate: {
          issuer: "Let's Encrypt",
          expiresAt,
          autoRenew: true,
        },
        isExpiringSoon: jest.fn().mockReturnValue(false),
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);

      const result = await domainService.checkSSLExpiration('domain123');

      expect(result.expiring).toBe(false);
      expect(result.daysUntilExpiration).toBeGreaterThan(30);
    });

    it('should throw NotFoundError for non-existent domain', async () => {
      (Domain.findById as jest.Mock).mockResolvedValue(null);

      await expect(domainService.checkSSLExpiration('invalid-id')).rejects.toThrow(NotFoundError);
    });

    it('should handle domains without SSL certificates', async () => {
      const mockDomain = {
        _id: 'domain123',
        domain: 'example.com',
        sslCertificate: null,
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);

      const result = await domainService.checkSSLExpiration('domain123');

      expect(result.expiring).toBe(false);
      expect(result.hasSSL).toBe(false);
      expect(result.message).toContain('No SSL certificate');
    });
  });
});

describe('DomainService - Domain Availability Checker', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('checkDomainAvailability', () => {
    it('should return true for available domain', async () => {
      (Domain.findByDomain as jest.Mock).mockResolvedValue(null);

      const result = await domainService.checkDomainAvailability('available.com');

      expect(result.available).toBe(true);
      expect(result.domain).toBe('available.com');
    });

    it('should return false for taken domain', async () => {
      const mockDomain = {
        _id: 'domain123',
        domain: 'taken.com',
        userId: 'user123',
        isVerified: true,
      };

      (Domain.findByDomain as jest.Mock).mockResolvedValue(mockDomain);

      const result = await domainService.checkDomainAvailability('taken.com');

      expect(result.available).toBe(false);
      expect(result.domain).toBe('taken.com');
      expect(result.message).toContain('already been registered');
    });

    it('should handle subdomains correctly', async () => {
      (Domain.findByDomain as jest.Mock).mockResolvedValue(null);

      const result = await domainService.checkDomainAvailability('api.example.com');

      expect(result.available).toBe(true);
      expect(result.isSubdomain).toBe(true);
      expect(result.rootDomain).toBe('example.com');
    });

    it('should normalize domain (lowercase, trim)', async () => {
      (Domain.findByDomain as jest.Mock).mockResolvedValue(null);

      const result = await domainService.checkDomainAvailability('  EXAMPLE.COM  ');

      expect(result.domain).toBe('example.com');
      expect(Domain.findByDomain).toHaveBeenCalledWith('example.com');
    });

    it('should reject invalid domain formats', async () => {
      await expect(domainService.checkDomainAvailability('invalid domain')).rejects.toThrow(
        ValidationError
      );
      await expect(domainService.checkDomainAvailability('http://example.com')).rejects.toThrow(
        ValidationError
      );
      await expect(domainService.checkDomainAvailability('.com')).rejects.toThrow(ValidationError);
    });

    it('should handle wildcard domains', async () => {
      await expect(domainService.checkDomainAvailability('*.example.com')).rejects.toThrow(
        ValidationError
      );
    });
  });
});

describe('DomainService - Subdomain Support', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('subdomain validation', () => {
    it('should accept valid subdomains', () => {
      const validSubdomains = [
        'api.example.com',
        'blog.example.com',
        'app.example.com',
        'staging.api.example.com',
        'test.staging.app.example.com',
      ];

      validSubdomains.forEach((subdomain) => {
        expect(domainService.isValidDomain(subdomain)).toBe(true);
      });
    });

    it('should reject invalid subdomains', () => {
      const invalidSubdomains = [
        '-api.example.com',
        'api-.example.com',
        '.example.com',
        'example.com.',
        'api..example.com',
      ];

      invalidSubdomains.forEach((subdomain) => {
        expect(domainService.isValidDomain(subdomain)).toBe(false);
      });
    });

    it('should extract root domain from subdomain', () => {
      expect(domainService.extractRootDomain('api.example.com')).toBe('example.com');
      expect(domainService.extractRootDomain('staging.api.example.com')).toBe('example.com');
      expect(domainService.extractRootDomain('example.com')).toBe('example.com');
    });

    it('should detect subdomain depth', () => {
      expect(domainService.getSubdomainDepth('example.com')).toBe(0);
      expect(domainService.getSubdomainDepth('api.example.com')).toBe(1);
      expect(domainService.getSubdomainDepth('staging.api.example.com')).toBe(2);
      expect(domainService.getSubdomainDepth('v2.staging.api.example.com')).toBe(3);
    });
  });

  describe('DNS verification for subdomains', () => {
    it('should generate correct DNS records for subdomains', async () => {
      // The A record is only offered when the server's address is configured
      const previousServerIp = process.env.SERVER_IP;
      process.env.SERVER_IP = '203.0.113.10';
      const records = domainService['generateDNSRecords'](
        'api.example.com',
        'test-verification-token'
      );
      if (previousServerIp === undefined) {
        delete process.env.SERVER_IP;
      } else {
        process.env.SERVER_IP = previousServerIp;
      }

      expect(records).toHaveLength(3);
      expect(records[0].type).toBe('TXT');
      expect(records[0].name).toBe('_verification.api.example.com');
      expect(records[1].type).toBe('A');
      expect(records[1].name).toBe('api.example.com');
      expect(records[2].type).toBe('CNAME');
      expect(records[2].name).toBe('www.api.example.com');
    });
  });
});

// Domain Transfer, Analytics, and Expiration Tests
describe('DomainService - Domain Transfer', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('transferDomain', () => {
    it('should successfully transfer domain ownership and update all links', async () => {
      const mockDomain = {
        _id: DOMAIN_ID,
        domain: 'transfer.com',
        userId: OWNER_ID,
        save: jest.fn().mockResolvedValue(this),
      };

      const mockFromUser = { _id: OWNER_ID };
      const mockToUser = { _id: TARGET_ID };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);
      const UserModel = require('../src/models/user.model').default;
      UserModel.findById = jest.fn()
        .mockResolvedValueOnce(mockFromUser)
        .mockResolvedValueOnce(mockToUser);

      const LinkModel = require('../src/models/link.model').default;
      jest.spyOn(LinkModel, 'find').mockResolvedValue([]);
      jest.spyOn(LinkModel, 'updateMany').mockResolvedValue({ modifiedCount: 2 });

      await domainService.transferDomain(DOMAIN_ID, OWNER_ID, TARGET_ID);

      expect(Domain.findById).toHaveBeenCalledWith(DOMAIN_ID);
      expect(String(mockDomain.userId)).toBe(TARGET_ID);
      expect(LinkModel.updateMany).toHaveBeenCalled();
    });

    it('should throw NotFoundError when domain does not exist', async () => {
      (Domain.findById as jest.Mock).mockResolvedValue(null);

      await expect(
        domainService.transferDomain(new Types.ObjectId().toString(), OWNER_ID, TARGET_ID)
      ).rejects.toThrow(NotFoundError);
    });

    it('should throw ForbiddenError when fromUser is not the owner', async () => {
      const notOwner = new Types.ObjectId().toString();
      const mockDomain = {
        _id: DOMAIN_ID,
        domain: 'test.com',
        userId: OWNER_ID,
      };

      const mockFromUser = { _id: notOwner };
      const mockToUser = { _id: TARGET_ID };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);
      const UserModel = require('../src/models/user.model').default;
      UserModel.findById = jest.fn()
        .mockResolvedValueOnce(mockFromUser)
        .mockResolvedValueOnce(mockToUser);

      await expect(
        domainService.transferDomain(DOMAIN_ID, notOwner, TARGET_ID)
      ).rejects.toThrow('You do not have permission to transfer this domain');
    });

    it('should throw NotFoundError when toUser does not exist', async () => {
      const mockDomain = {
        _id: DOMAIN_ID,
        domain: 'test.com',
        userId: OWNER_ID,
      };

      const mockFromUser = { _id: OWNER_ID };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);
      const UserModel = require('../src/models/user.model').default;
      UserModel.findById = jest.fn()
        .mockResolvedValueOnce(mockFromUser)
        .mockResolvedValueOnce(null);

      await expect(
        domainService.transferDomain(DOMAIN_ID, OWNER_ID, TARGET_ID)
      ).rejects.toThrow('Target user not found');
    });
  });
});

describe('DomainService - Domain Analytics', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('getDomainAnalytics', () => {
    beforeEach(() => {
      // The owner's plan decides how far back the clicks are counted
      (User.findById as jest.Mock).mockReturnValue(narrowed({ plan: { type: 'business' } }));
    });

    it('should return analytics data with total clicks and unique visitors', async () => {
      const mockDomain = {
        _id: 'domain123',
        domain: 'analytics.com',
        userId: 'user1',
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);
      const LinkModel = require('../src/models/link.model').default;
      jest.spyOn(LinkModel, 'find').mockReturnValue(
        narrowed([
          { _id: 'link1', slug: 'one' },
          { _id: 'link2', slug: 'two' },
        ])
      );

      const AnalyticsModel = require('../src/models/analytics.model').default;
      // Three clicks, by two visitors
      jest.spyOn(AnalyticsModel, 'aggregate').mockReturnValue({
        option: () =>
          Promise.resolve([
            {
              visitors: [{ count: 2 }],
              links: [
                { _id: 'link1', count: 2 },
                { _id: 'link2', count: 1 },
              ],
              days: [{ _id: '2026-03-01', count: 3 }],
              referrers: [{ _id: null, count: 3 }],
              countries: [{ _id: 'Germany', count: 3 }],
            },
          ]),
      });

      const result = await domainService.getDomainAnalytics('domain123', 'user1');

      expect(result.totalClicks).toBe(3);
      expect(result.uniqueVisitors).toBe(2);
      expect(result.topLinks).toEqual([
        { linkId: 'link1', clicks: 2, slug: 'one' },
        { linkId: 'link2', clicks: 1, slug: 'two' },
      ]);
      expect(result.clickTrend).toEqual([{ date: '2026-03-01', count: 3 }]);
      expect(result.referrers).toEqual([{ source: 'Direct', count: 3 }]);
      expect(result.countries).toEqual([{ country: 'Germany', count: 3 }]);
    });

    it('should throw ForbiddenError when user does not own domain', async () => {
      const mockDomain = {
        _id: 'domain123',
        domain: 'test.com',
        userId: 'owner',
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);

      await expect(
        domainService.getDomainAnalytics('domain123', 'notOwner')
      ).rejects.toThrow('You do not have permission to access this domain');
    });

    it('should return empty analytics when no links exist', async () => {
      const mockDomain = {
        _id: 'domain123',
        domain: 'empty.com',
        userId: 'user1',
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);
      const LinkModel = require('../src/models/link.model').default;
      jest.spyOn(LinkModel, 'find').mockReturnValue(narrowed([]));

      const result = await domainService.getDomainAnalytics('domain123', 'user1');

      expect(result.totalClicks).toBe(0);
      expect(result.uniqueVisitors).toBe(0);
      expect(result.topLinks).toHaveLength(0);
      expect(result.clickTrend).toHaveLength(0);
    });
  });
});

describe('DomainService - Domain Expiration Tracking', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('checkDomainExpiration', () => {
    it('should detect SSL certificate expiring soon', async () => {
      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + 15);

      const mockDomain = {
        _id: 'domain123',
        domain: 'expiring.com',
        sslEnabled: true,
        sslCertificate: {
          issuer: "Let's Encrypt",
          expiresAt,
          autoRenew: true,
        },
        isExpiringSoon: jest.fn().mockReturnValue(true),
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);

      const result = await domainService.checkDomainExpiration('domain123');

      expect(result.isExpiring).toBe(true);
      expect(result.daysUntilExpiration).toBeLessThanOrEqual(15);
      expect(result.daysUntilExpiration).toBeGreaterThanOrEqual(14);
    });

    it('should return false for domains not expiring soon', async () => {
      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + 60);

      const mockDomain = {
        _id: 'domain123',
        domain: 'safe.com',
        sslEnabled: true,
        sslCertificate: {
          issuer: "Let's Encrypt",
          expiresAt,
          autoRenew: true,
        },
        isExpiringSoon: jest.fn().mockReturnValue(false),
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);

      const result = await domainService.checkDomainExpiration('domain123');

      expect(result.isExpiring).toBe(false);
      expect(result.daysUntilExpiration).toBeGreaterThan(30);
    });

    it('should handle domains with no SSL certificate', async () => {
      const mockDomain = {
        _id: 'domain123',
        domain: 'nossl.com',
        sslEnabled: false,
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);

      const result = await domainService.checkDomainExpiration('domain123');

      expect(result.isExpiring).toBe(false);
      expect(result.daysUntilExpiration).toBeNull();
    });

    it('should detect already expired SSL certificates', async () => {
      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() - 5);

      const mockDomain = {
        _id: 'domain123',
        domain: 'expired.com',
        sslEnabled: true,
        sslCertificate: {
          issuer: "Let's Encrypt",
          expiresAt,
          autoRenew: true,
        },
        isExpiringSoon: jest.fn().mockReturnValue(true),
      };

      (Domain.findById as jest.Mock).mockResolvedValue(mockDomain);

      const result = await domainService.checkDomainExpiration('domain123');

      expect(result.isExpiring).toBe(true);
      expect(result.isExpired).toBe(true);
      expect(result.daysUntilExpiration).toBeLessThan(0);
    });
  });

  describe('getExpiringDomains', () => {
    it('should return domains expiring within specified days', async () => {
      const expiring1 = new Date();
      expiring1.setDate(expiring1.getDate() + 10);

      const expiring2 = new Date();
      expiring2.setDate(expiring2.getDate() + 20);

      const notExpiring = new Date();
      notExpiring.setDate(notExpiring.getDate() + 40);

      const mockDomains = [
        {
          _id: 'domain1',
          domain: 'expiring1.com',
          sslEnabled: true,
          sslCertificate: { expiresAt: expiring1, autoRenew: true },
        },
        {
          _id: 'domain2',
          domain: 'expiring2.com',
          sslEnabled: true,
          sslCertificate: { expiresAt: expiring2, autoRenew: true },
        },
        {
          _id: 'domain3',
          domain: 'notexpiring.com',
          sslEnabled: true,
          sslCertificate: { expiresAt: notExpiring, autoRenew: true },
        },
      ];

      findExpiring(mockDomains);

      const result = await domainService.getExpiringDomains(30);

      expect(result).toHaveLength(2);
      expect(result.map((d: any) => d.domain)).toContain('expiring1.com');
      expect(result.map((d: any) => d.domain)).toContain('expiring2.com');
      expect(result.map((d: any) => d.domain)).not.toContain('notexpiring.com');
    });

    it('should return empty array when no domains are expiring', async () => {
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 90);

      const mockDomains = [
        {
          _id: 'domain1',
          domain: 'safe.com',
          sslEnabled: true,
          sslCertificate: { expiresAt: futureDate, autoRenew: true },
        },
      ];

      findExpiring(mockDomains);

      const result = await domainService.getExpiringDomains(30);

      expect(result).toHaveLength(0);
    });

    it('should exclude domains without SSL certificates', async () => {
      const expiring = new Date();
      expiring.setDate(expiring.getDate() + 10);

      const mockDomains = [
        {
          _id: 'domain1',
          domain: 'expiring.com',
          sslEnabled: true,
          sslCertificate: { expiresAt: expiring, autoRenew: true },
        },
        {
          _id: 'domain2',
          domain: 'nossl.com',
          sslEnabled: false,
        },
      ];

      findExpiring(mockDomains);

      const result = await domainService.getExpiringDomains(30);

      expect(result).toHaveLength(1);
      expect(result[0].domain).toBe('expiring.com');
    });
  });
});
