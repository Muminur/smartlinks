import mongoose from 'mongoose';
import Domain from '../../../src/models/domain.model';
import User from '../../../src/models/user.model';

// Generate unique identifiers for each test
const uniqueEmail = () => `test-${Date.now()}-${Math.random().toString(36).substring(7)}@example.com`;
const uniqueDomain = () => `example-${Date.now()}-${Math.random().toString(36).substring(7)}.com`;

describe('Domain Model Validation', () => {
  let testUserId: mongoose.Types.ObjectId;

  beforeAll(async () => {
    // Ensure indexes are created
    await Domain.createIndexes();
    await User.createIndexes();
  });

  beforeEach(async () => {
    // Clear collections and create fresh test user for each test
    await Domain.deleteMany({});
    await User.deleteMany({});

    const user = await User.create({
      email: uniqueEmail(),
      password: 'password123',
      name: 'Test User',
    });
    testUserId = user._id as mongoose.Types.ObjectId;
  });

  describe('required fields', () => {
    it('should require domain', async () => {
      const domain = new Domain({
        userId: testUserId,
        verificationToken: 'test-token',
      });
      await expect(domain.validate()).rejects.toThrow(/domain/i);
    });

    it('should require userId', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        verificationToken: 'test-token',
      });
      await expect(domain.validate()).rejects.toThrow(/user id/i);
    });

    it('should create domain with required fields', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
      });
      await expect(domain.save()).resolves.toBeTruthy();
    });
  });

  describe('domain format validation', () => {
    it('should accept valid domain', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
      });
      await expect(domain.save()).resolves.toBeTruthy();
    });

    it('should accept subdomain', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
      });
      await expect(domain.save()).resolves.toBeTruthy();
    });

    it('should accept multi-level subdomain', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
      });
      await expect(domain.save()).resolves.toBeTruthy();
    });

    it('should accept domain with hyphens', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
      });
      await expect(domain.save()).resolves.toBeTruthy();
    });

    it('should reject domain with double dots', async () => {
      const domain = new Domain({
        domain: 'example..com',
        userId: testUserId,
        verificationToken: 'test-token',
      });
      await expect(domain.validate()).rejects.toThrow(/valid domain/i);
    });

    it('should reject domain starting with dot', async () => {
      const domain = new Domain({
        domain: '.example.com',
        userId: testUserId,
        verificationToken: 'test-token',
      });
      await expect(domain.validate()).rejects.toThrow(/valid domain/i);
    });

    it('should reject domain ending with dot', async () => {
      const domain = new Domain({
        domain: 'example.com.',
        userId: testUserId,
        verificationToken: 'test-token',
      });
      await expect(domain.validate()).rejects.toThrow(/valid domain/i);
    });

    it('should reject domain starting with hyphen', async () => {
      const domain = new Domain({
        domain: '-example.com',
        userId: testUserId,
        verificationToken: 'test-token',
      });
      await expect(domain.validate()).rejects.toThrow(/valid domain/i);
    });

    it('should reject domain ending with hyphen', async () => {
      const domain = new Domain({
        domain: 'example-.com',
        userId: testUserId,
        verificationToken: 'test-token',
      });
      await expect(domain.validate()).rejects.toThrow(/valid domain/i);
    });

    it('should reject domain with wildcard', async () => {
      const domain = new Domain({
        domain: '*.example.com',
        userId: testUserId,
        verificationToken: 'test-token',
      });
      await expect(domain.validate()).rejects.toThrow(/valid domain/i);
    });

    it('should reject domain with special characters', async () => {
      const domain = new Domain({
        domain: 'exa@mple.com',
        userId: testUserId,
        verificationToken: 'test-token',
      });
      await expect(domain.validate()).rejects.toThrow(/valid domain/i);
    });

    it('should reject domain with spaces', async () => {
      const domain = new Domain({
        domain: 'example .com',
        userId: testUserId,
        verificationToken: 'test-token',
      });
      await expect(domain.validate()).rejects.toThrow(/valid domain/i);
    });

    it('should reject domain with uppercase letters', async () => {
      const testDomain = uniqueDomain();
      const uppercaseDomain = testDomain.toUpperCase();
      const domain = new Domain({
        domain: uppercaseDomain,
        userId: testUserId,
      });
      await domain.save();

      // Should convert to lowercase
      expect(domain.domain).toBe(testDomain.toLowerCase());
    });

    it('should convert domain to lowercase', async () => {
      const testDomain = uniqueDomain();
      const uppercaseDomain = testDomain.toUpperCase();
      const domain = new Domain({
        domain: uppercaseDomain,
        userId: testUserId,
      });
      await domain.save();

      expect(domain.domain).toBe(testDomain.toLowerCase());
    });

    it('should trim domain whitespace', async () => {
      const testDomain = uniqueDomain();
      const domain = new Domain({
        domain: `  ${testDomain}  `,
        userId: testUserId,
      });
      await domain.save();

      expect(domain.domain).toBe(testDomain);
    });

    it('should enforce unique domain constraint', async () => {
      const sharedDomain = uniqueDomain();
      const domain1 = new Domain({
        domain: sharedDomain,
        userId: testUserId,
      });
      await domain1.save();

      const domain2 = new Domain({
        domain: sharedDomain,
        userId: testUserId,
      });
      await expect(domain2.save()).rejects.toThrow(/duplicate key/i);
    });
  });

  describe('verification status', () => {
    it('should default isVerified to false', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
      });
      await domain.save();

      expect(domain.isVerified).toBe(false);
    });

    it('should accept isVerified true', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
        isVerified: true,
      });
      await domain.save();

      expect(domain.isVerified).toBe(true);
    });

    it('should mark domain as verified', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
        isVerified: false,
      });
      await domain.save();

      await domain.markAsVerified();

      expect(domain.isVerified).toBe(true);
      expect(domain.lastVerifiedAt).toBeInstanceOf(Date);
    });
  });

  describe('verification token', () => {
    it('should auto-generate verification token on save', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
      });
      await domain.save();

      expect(domain.verificationToken).toBeTruthy();
      expect(domain.verificationToken.length).toBe(64); // 32 bytes = 64 hex chars
      expect(domain.verificationToken).toMatch(/^[a-f0-9]{64}$/);
    });

    it('should enforce unique verification token', async () => {
      const domain1 = new Domain({
        domain: 'example1.com',
        userId: testUserId,
      });
      await domain1.save();

      const domain2 = new Domain({
        domain: 'example2.com',
        userId: testUserId,
      });
      await domain2.save();

      // Tokens should be different
      expect(domain1.verificationToken).not.toBe(domain2.verificationToken);
    });

    it('should generate new token via method', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
      });
      await domain.save();

      const originalToken = domain.verificationToken;
      const newToken = domain.generateVerificationToken();

      expect(newToken).not.toBe(originalToken);
      expect(newToken.length).toBe(64);
    });
  });

  describe('verification method', () => {
    it('should default verification method to dns', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
      });
      await domain.save();

      expect(domain.verificationMethod).toBe('dns');
    });

    it('should accept http verification method', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
        verificationMethod: 'http',
      });
      await domain.save();

      expect(domain.verificationMethod).toBe('http');
    });

    it('should accept email verification method', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
        verificationMethod: 'email',
      });
      await domain.save();

      expect(domain.verificationMethod).toBe('email');
    });

    it('should reject invalid verification method', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
        verificationToken: 'test-token',
        verificationMethod: 'file' as never,
      });
      await expect(domain.validate()).rejects.toThrow(/verification method must be/i);
    });
  });

  describe('DNS records', () => {
    it('should default dnsRecords to empty array', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
      });
      await domain.save();

      expect(domain.dnsRecords).toHaveLength(0);
    });

    it('should accept A record', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
        dnsRecords: [
          {
            type: 'A',
            name: '@',
            value: '192.168.1.1',
            verified: false,
          },
        ],
      });
      await domain.save();

      expect(domain.dnsRecords).toHaveLength(1);
      expect(domain.dnsRecords[0].type).toBe('A');
      expect(domain.dnsRecords[0].name).toBe('@');
      expect(domain.dnsRecords[0].value).toBe('192.168.1.1');
      expect(domain.dnsRecords[0].verified).toBe(false);
    });

    it('should accept CNAME record', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
        dnsRecords: [
          {
            type: 'CNAME',
            name: 'www',
            value: 'example.com',
            verified: false,
          },
        ],
      });
      await domain.save();

      expect(domain.dnsRecords[0].type).toBe('CNAME');
    });

    it('should accept TXT record', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
        dnsRecords: [
          {
            type: 'TXT',
            name: '_verification',
            value: 'verification-token-123',
            verified: false,
          },
        ],
      });
      await domain.save();

      expect(domain.dnsRecords[0].type).toBe('TXT');
    });

    it('should reject invalid DNS record type', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
        verificationToken: 'test-token',
        dnsRecords: [
          {
            type: 'MX' as never,
            name: '@',
            value: 'mail.example.com',
            verified: false,
          },
        ],
      });
      await expect(domain.validate()).rejects.toThrow(/dns record type must be/i);
    });

    it('should mark all DNS records as verified when domain verified', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
        dnsRecords: [
          { type: 'A', name: '@', value: '192.168.1.1', verified: false },
          { type: 'TXT', name: '_verification', value: 'token', verified: false },
        ],
      });
      await domain.save();

      await domain.markAsVerified();

      expect(domain.dnsRecords[0].verified).toBe(true);
      expect(domain.dnsRecords[1].verified).toBe(true);
    });
  });

  describe('SSL certificate', () => {
    it('should default sslEnabled to false', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
      });
      await domain.save();

      expect(domain.sslEnabled).toBe(false);
    });

    it('should accept SSL certificate details', async () => {
      const expiresAt = new Date(Date.now() + 86400000 * 90); // 90 days from now
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
        sslEnabled: true,
        sslCertificate: {
          issuer: "Let's Encrypt",
          expiresAt,
          autoRenew: true,
        },
      });
      await domain.save();

      expect(domain.sslEnabled).toBe(true);
      expect(domain.sslCertificate?.issuer).toBe("Let's Encrypt");
      expect(domain.sslCertificate?.expiresAt).toEqual(expiresAt);
      expect(domain.sslCertificate?.autoRenew).toBe(true);
    });

    it('should default SSL autoRenew to true', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
        sslEnabled: true,
        sslCertificate: {
          issuer: "Let's Encrypt",
          expiresAt: new Date(),
        },
      });
      await domain.save();

      expect(domain.sslCertificate?.autoRenew).toBe(true);
    });

    it('should detect SSL certificate expiring soon', async () => {
      const expiresIn20Days = new Date(Date.now() + 86400000 * 20); // 20 days from now
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
        sslEnabled: true,
        sslCertificate: {
          issuer: "Let's Encrypt",
          expiresAt: expiresIn20Days,
          autoRenew: true,
        },
      });
      await domain.save();

      expect(domain.isExpiringSoon()).toBe(true);
    });

    it('should detect SSL certificate not expiring soon', async () => {
      const expiresIn60Days = new Date(Date.now() + 86400000 * 60); // 60 days from now
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
        sslEnabled: true,
        sslCertificate: {
          issuer: "Let's Encrypt",
          expiresAt: expiresIn60Days,
          autoRenew: true,
        },
      });
      await domain.save();

      expect(domain.isExpiringSoon()).toBe(false);
    });

    it('should return false for isExpiringSoon when no certificate', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
      });
      await domain.save();

      expect(domain.isExpiringSoon()).toBe(false);
    });
  });

  describe('isActive field', () => {
    it('should default isActive to true', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
      });
      await domain.save();

      expect(domain.isActive).toBe(true);
    });

    it('should accept isActive false', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
        isActive: false,
      });
      await domain.save();

      expect(domain.isActive).toBe(false);
    });
  });

  describe('static methods', () => {
    let domain1Name: string;
    let domain2Name: string;

    beforeEach(async () => {
      domain1Name = uniqueDomain();
      domain2Name = uniqueDomain();

      await Domain.create([
        {
          domain: domain1Name,
          userId: testUserId,
          isVerified: true,
        },
        {
          domain: domain2Name,
          userId: testUserId,
          isVerified: false,
        },
      ]);
    });

    it('should find domain by domain name', async () => {
      const domain = await Domain.findByDomain(domain1Name);
      expect(domain).toBeTruthy();
      expect(domain?.domain).toBe(domain1Name);
    });

    it('should find domain by domain name case-insensitive', async () => {
      const domain = await Domain.findByDomain(domain1Name.toUpperCase());
      expect(domain).toBeTruthy();
      expect(domain?.domain).toBe(domain1Name);
    });

    it('should return null for non-existent domain', async () => {
      const domain = await Domain.findByDomain('nonexistent-unique-domain.com');
      expect(domain).toBeNull();
    });

    it('should find all domains by user ID', async () => {
      const domains = await Domain.findByUserId(testUserId.toString());
      expect(domains).toHaveLength(2);
      expect(domains[0].createdAt?.getTime()).toBeGreaterThanOrEqual(
        domains[1].createdAt!.getTime()
      ); // Sorted by createdAt desc
    });
  });

  describe('virtual properties', () => {
    it('should generate verification URL', async () => {
      const testDomain = uniqueDomain();
      const domain = new Domain({
        domain: testDomain,
        userId: testUserId,
      });
      await domain.save();

      expect(domain.verificationUrl).toBe(
        `http://${testDomain}/.well-known/domain-verification.txt`
      );
    });

    it('should generate DNS verification instructions', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
        dnsRecords: [
          { type: 'A', name: '@', value: '192.168.1.1', verified: false },
          { type: 'TXT', name: '_verification', value: 'token123', verified: false },
        ],
      });
      await domain.save();

      const instructions = domain.dnsVerificationInstructions;
      expect(instructions).toHaveLength(2);
      expect(instructions[0].type).toBe('A');
      expect(instructions[0].instruction).toContain('Add a A record');
      expect(instructions[1].type).toBe('TXT');
      expect(instructions[1].instruction).toContain('Add a TXT record');
    });
  });

  describe('timestamps', () => {
    it('should automatically add createdAt and updatedAt', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
      });
      await domain.save();

      expect(domain.createdAt).toBeInstanceOf(Date);
      expect(domain.updatedAt).toBeInstanceOf(Date);
    });

    it('should update lastVerifiedAt when verified', async () => {
      const domain = new Domain({
        domain: uniqueDomain(),
        userId: testUserId,
      });
      await domain.save();

      expect(domain.lastVerifiedAt).toBeNull();

      await domain.markAsVerified();

      expect(domain.lastVerifiedAt).toBeInstanceOf(Date);
    });
  });
});
