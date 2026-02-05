import mongoose from 'mongoose';
import Analytics from '../../../src/models/analytics.model';
import Link from '../../../src/models/link.model';
import User from '../../../src/models/user.model';

// Generate unique identifiers
const uniqueEmail = () => `test-${Date.now()}-${Math.random().toString(36).substring(7)}@example.com`;
const uniqueSlug = () => `test-slug-${Date.now()}-${Math.random().toString(36).substring(7)}`;

describe('Analytics Model Validation', () => {
  let testUserId: mongoose.Types.ObjectId;
  let testLinkId: mongoose.Types.ObjectId;

  beforeAll(async () => {
    // Ensure indexes are created
    await Analytics.createIndexes();
    await Link.createIndexes();
    await User.createIndexes();

    // Clear all collections once before all tests
    await Analytics.deleteMany({});
    await Link.deleteMany({});
    await User.deleteMany({});

    // Create test user
    const user = await User.create({
      email: uniqueEmail(),
      password: 'password123',
      name: 'Test User',
    });
    testUserId = user._id as mongoose.Types.ObjectId;

    // Create test link
    const link = await Link.create({
      slug: uniqueSlug(),
      originalUrl: 'https://example.com',
      shortUrl: `https://short.link/${uniqueSlug()}`,
      userId: testUserId,
    });
    testLinkId = link._id as mongoose.Types.ObjectId;
  });

  beforeEach(async () => {
    // Clear only analytics before each test (preserve user and link)
    await Analytics.deleteMany({});
  });

  describe('required fields', () => {
    it('should require linkId', async () => {
      const analytics = new Analytics({
        userId: testUserId,
        ip: '192.168.1.1',
      });
      await expect(analytics.validate()).rejects.toThrow(/link id/i);
    });

    it('should require userId', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        ip: '192.168.1.1',
      });
      await expect(analytics.validate()).rejects.toThrow(/user id/i);
    });

    it('should require ip', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
      });
      await expect(analytics.validate()).rejects.toThrow(/ip address/i);
    });

    it('should create analytics with all required fields', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
      });
      await expect(analytics.validate()).resolves.not.toThrow();
    });
  });

  describe('IP validation', () => {
    it('should accept valid IPv4 address', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
      });
      await expect(analytics.validate()).resolves.not.toThrow();
    });

    it('should accept valid IPv4 address with leading zeros', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.001.001',
      });
      await expect(analytics.validate()).resolves.not.toThrow();
    });

    it('should accept localhost IPv4', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '127.0.0.1',
      });
      await expect(analytics.validate()).resolves.not.toThrow();
    });

    it('should accept ::1 (IPv6 localhost)', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '::1',
      });
      await expect(analytics.validate()).resolves.not.toThrow();
    });

    it('should accept localhost string', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: 'localhost',
      });
      await expect(analytics.validate()).resolves.not.toThrow();
    });

    it('should accept valid IPv6 address', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '2001:0DB8:0000:0000:0000:0000:0000:0001',
      });
      await expect(analytics.validate()).resolves.not.toThrow();
    });

    it('should reject invalid IP address', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '999.999.999.999',
      });
      await expect(analytics.validate()).rejects.toThrow(/invalid ip/i);
    });

    it('should reject non-IP string', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: 'not-an-ip',
      });
      await expect(analytics.validate()).rejects.toThrow(/invalid ip/i);
    });
  });

  describe('IP hashing for privacy', () => {
    it('should hash IP address on save', async () => {
      const originalIp = '192.168.1.1';
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: originalIp,
      });
      await analytics.save();

      expect(analytics.ip).not.toBe(originalIp);
      expect(analytics.ip).toHaveLength(16); // SHA-256 first 16 chars
      expect(analytics.ip).toMatch(/^[a-f0-9]{16}$/);
    });

    it('should hash same IP consistently', async () => {
      const ip = '192.168.1.1';
      const analytics1 = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip,
      });
      await analytics1.save();

      const analytics2 = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip,
      });
      await analytics2.save();

      expect(analytics1.ip).toBe(analytics2.ip);
    });
  });

  describe('timestamp field', () => {
    it('should default timestamp to now', async () => {
      const before = Date.now();
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
      });
      await analytics.save();
      const after = Date.now();

      expect(analytics.timestamp).toBeInstanceOf(Date);
      expect(analytics.timestamp.getTime()).toBeGreaterThanOrEqual(before);
      expect(analytics.timestamp.getTime()).toBeLessThanOrEqual(after);
    });

    it('should accept custom timestamp', async () => {
      const customTime = new Date('2023-01-01T12:00:00Z');
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
        timestamp: customTime,
      });
      await analytics.save();

      expect(analytics.timestamp.getTime()).toBe(customTime.getTime());
    });
  });

  describe('location subdocument', () => {
    it('should accept complete location data', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
        location: {
          country: 'United States',
          countryCode: 'US',
          region: 'California',
          city: 'San Francisco',
          latitude: 37.7749,
          longitude: -122.4194,
        },
      });
      await analytics.save();

      expect(analytics.location.country).toBe('United States');
      expect(analytics.location.countryCode).toBe('US');
      expect(analytics.location.city).toBe('San Francisco');
      expect(analytics.location.latitude).toBe(37.7749);
      expect(analytics.location.longitude).toBe(-122.4194);
    });

    it('should convert countryCode to uppercase', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
        location: { countryCode: 'us' },
      });
      await analytics.save();

      expect(analytics.location.countryCode).toBe('US');
    });

    it('should enforce countryCode max length of 3', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
        location: { countryCode: 'TOOLONG' },
      });
      await expect(analytics.validate()).rejects.toThrow(/cannot exceed 3 characters/i);
    });

    it('should validate latitude range', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
        location: { latitude: 100 },
      });
      await expect(analytics.validate()).rejects.toThrow(/latitude must be between -90 and 90/i);
    });

    it('should validate longitude range', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
        location: { longitude: 200 },
      });
      await expect(analytics.validate()).rejects.toThrow(/longitude must be between -180 and 180/i);
    });
  });

  describe('device subdocument', () => {
    it('should require device type', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
      });
      await analytics.save();

      expect(analytics.device.type).toBeDefined();
    });

    it('should default device type to desktop', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
      });
      await analytics.save();

      expect(analytics.device.type).toBe('desktop');
    });

    it('should accept mobile device type', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
        device: { type: 'mobile', brand: 'Apple', model: 'iPhone 13' },
      });
      await analytics.save();

      expect(analytics.device.type).toBe('mobile');
      expect(analytics.device.brand).toBe('Apple');
      expect(analytics.device.model).toBe('iPhone 13');
    });

    it('should accept tablet device type', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
        device: { type: 'tablet' },
      });
      await analytics.save();

      expect(analytics.device.type).toBe('tablet');
    });

    it('should reject invalid device type', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
        device: { type: 'smartwatch' as never },
      });
      await expect(analytics.validate()).rejects.toThrow(/device type must be/i);
    });
  });

  describe('os subdocument', () => {
    it('should accept OS information', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
        os: { name: 'Windows', version: '11' },
      });
      await analytics.save();

      expect(analytics.os.name).toBe('Windows');
      expect(analytics.os.version).toBe('11');
    });

    it('should allow null OS fields', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
      });
      await analytics.save();

      expect(analytics.os.name).toBeNull();
      expect(analytics.os.version).toBeNull();
    });
  });

  describe('browser subdocument', () => {
    it('should accept browser information', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
        browser: { name: 'Chrome', version: '120.0' },
      });
      await analytics.save();

      expect(analytics.browser.name).toBe('Chrome');
      expect(analytics.browser.version).toBe('120.0');
    });

    it('should allow null browser fields', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
      });
      await analytics.save();

      expect(analytics.browser.name).toBeNull();
      expect(analytics.browser.version).toBeNull();
    });
  });

  describe('referrer subdocument', () => {
    it('should accept referrer information', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
        referrer: {
          url: 'https://google.com/search',
          domain: 'google.com',
          type: 'search',
        },
      });
      await analytics.save();

      expect(analytics.referrer.url).toBe('https://google.com/search');
      expect(analytics.referrer.domain).toBe('google.com');
      expect(analytics.referrer.type).toBe('search');
    });

    it('should default referrer type to direct', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
      });
      await analytics.save();

      expect(analytics.referrer.type).toBe('direct');
    });

    it('should accept social referrer type', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
        referrer: { type: 'social' },
      });
      await analytics.save();

      expect(analytics.referrer.type).toBe('social');
    });

    it('should accept email referrer type', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
        referrer: { type: 'email' },
      });
      await analytics.save();

      expect(analytics.referrer.type).toBe('email');
    });

    it('should reject invalid referrer type', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
        referrer: { type: 'advertisement' as never },
      });
      await expect(analytics.validate()).rejects.toThrow(/referrer type must be/i);
    });

    it('should convert referrer domain to lowercase', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
        referrer: { domain: 'GOOGLE.COM' },
      });
      await analytics.save();

      expect(analytics.referrer.domain).toBe('google.com');
    });
  });

  describe('utm parameters', () => {
    it('should accept complete UTM parameters', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
        utm: {
          source: 'google',
          medium: 'cpc',
          campaign: 'summer_sale',
          term: 'running shoes',
          content: 'ad_variant_a',
        },
      });
      await analytics.save();

      expect(analytics.utm.source).toBe('google');
      expect(analytics.utm.medium).toBe('cpc');
      expect(analytics.utm.campaign).toBe('summer_sale');
      expect(analytics.utm.term).toBe('running shoes');
      expect(analytics.utm.content).toBe('ad_variant_a');
    });

    it('should allow partial UTM parameters', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
        utm: { source: 'twitter', campaign: 'launch' },
      });
      await analytics.save();

      expect(analytics.utm.source).toBe('twitter');
      expect(analytics.utm.campaign).toBe('launch');
      expect(analytics.utm.medium).toBeNull();
      expect(analytics.utm.term).toBeNull();
      expect(analytics.utm.content).toBeNull();
    });

    it('should allow null UTM parameters', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
      });
      await analytics.save();

      expect(analytics.utm.source).toBeNull();
      expect(analytics.utm.medium).toBeNull();
      expect(analytics.utm.campaign).toBeNull();
      expect(analytics.utm.term).toBeNull();
      expect(analytics.utm.content).toBeNull();
    });
  });

  describe('static methods', () => {
    beforeEach(async () => {
      // Create some test analytics
      await Analytics.create([
        {
          linkId: testLinkId,
          userId: testUserId,
          ip: '192.168.1.1',
          timestamp: new Date('2023-01-01'),
        },
        {
          linkId: testLinkId,
          userId: testUserId,
          ip: '192.168.1.2',
          timestamp: new Date('2023-01-15'),
        },
        {
          linkId: testLinkId,
          userId: testUserId,
          ip: '192.168.1.3',
          timestamp: new Date('2023-02-01'),
        },
      ]);
    });

    it('should get analytics by link', async () => {
      const analytics = await Analytics.getAnalyticsByLink(testLinkId.toString());
      expect(analytics).toHaveLength(3);
    });

    it('should get analytics by link with date range', async () => {
      const analytics = await Analytics.getAnalyticsByLink(
        testLinkId.toString(),
        new Date('2023-01-01'),
        new Date('2023-01-31')
      );
      expect(analytics).toHaveLength(2); // Only Jan records
    });

    it('should get analytics by user', async () => {
      const analytics = await Analytics.getAnalyticsByUser(testUserId.toString());
      expect(analytics).toHaveLength(3);
    });

    it('should get analytics by user with date range', async () => {
      const analytics = await Analytics.getAnalyticsByUser(
        testUserId.toString(),
        new Date('2023-02-01'),
        new Date('2023-02-28')
      );
      expect(analytics).toHaveLength(1); // Only Feb record
    });
  });

  describe('timestamps', () => {
    it('should automatically add createdAt', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
      });
      await analytics.save();

      expect(analytics.createdAt).toBeInstanceOf(Date);
    });

    it('should not have updatedAt field', async () => {
      const analytics = new Analytics({
        linkId: testLinkId,
        userId: testUserId,
        ip: '192.168.1.1',
      });
      await analytics.save();

      expect(analytics).not.toHaveProperty('updatedAt');
    });
  });
});
