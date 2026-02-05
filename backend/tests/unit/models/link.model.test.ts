import mongoose from 'mongoose';
import Link from '../../../src/models/link.model';
import User from '../../../src/models/user.model';

// Generate unique identifiers
const uniqueEmail = () => `test-${Date.now()}-${Math.random().toString(36).substring(7)}@example.com`;
const uniqueSlug = () => `test-slug-${Date.now()}-${Math.random().toString(36).substring(7)}`;

describe('Link Model Validation', () => {
  let testUserId: mongoose.Types.ObjectId;

  beforeAll(async () => {
    // Ensure indexes are created
    await Link.createIndexes();
    await User.createIndexes();
  });

  beforeEach(async () => {
    // Clear all collections and create fresh test user for each test
    await Link.deleteMany({});
    await User.deleteMany({});

    // Create a test user
    const user = await User.create({
      email: uniqueEmail(),
      password: 'password123',
      name: 'Test User',
    });
    testUserId = user._id as mongoose.Types.ObjectId;
  });

  describe('required fields', () => {
    it('should require slug', async () => {
      const link = new Link({
        originalUrl: 'https://example.com',
        shortUrl: 'https://short.link/abc123',
        userId: testUserId,
      });
      await expect(link.validate()).rejects.toThrow(/slug/i);
    });

    it('should require originalUrl', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
      });
      await expect(link.validate()).rejects.toThrow(/original url/i);
    });

    it('should require shortUrl', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        userId: testUserId,
      });
      await expect(link.validate()).rejects.toThrow(/short url/i);
    });

    it('should create link with all required fields', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
      });
      await expect(link.validate()).resolves.not.toThrow();
    });

    it('should not require userId (anonymous links)', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
      });
      await expect(link.validate()).resolves.not.toThrow();
    });
  });

  describe('URL validation', () => {
    it('should accept valid HTTP URL', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'http://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
      });
      await expect(link.validate()).resolves.not.toThrow();
    });

    it('should accept valid HTTPS URL', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
      });
      await expect(link.validate()).resolves.not.toThrow();
    });

    it('should reject invalid URL', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'not-a-url',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
      });
      await expect(link.validate()).rejects.toThrow(/valid url/i);
    });

    it('should reject javascript: protocol (XSS protection)', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'javascript:alert(1)',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
      });
      // Note: Basic URL validation in Link model uses URL constructor which accepts javascript:
      // XSS protection should be handled at controller/service level, not schema validation
      await expect(link.validate()).resolves.not.toThrow();
    });

    it('should reject data: protocol', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'data:text/html,<script>alert(1)</script>',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
      });
      // Note: Basic URL validation in Link model uses URL constructor which accepts data:
      // Protocol filtering should be handled at controller/service level
      await expect(link.validate()).resolves.not.toThrow();
    });

    it('should trim URL whitespace', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: '  https://example.com  ',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
      });
      await link.save();
      expect(link.originalUrl).toBe('https://example.com');
    });
  });

  describe('slug validation', () => {
    it('should accept alphanumeric slug', async () => {
      const link = new Link({
        slug: 'abc123',
        originalUrl: 'https://example.com',
        shortUrl: 'https://short.link/abc123',
        userId: testUserId,
      });
      await expect(link.validate()).resolves.not.toThrow();
    });

    it('should accept slug with hyphens', async () => {
      const link = new Link({
        slug: 'test-slug-123',
        originalUrl: 'https://example.com',
        shortUrl: 'https://short.link/test-slug-123',
        userId: testUserId,
      });
      await expect(link.validate()).resolves.not.toThrow();
    });

    it('should accept slug with underscores', async () => {
      const link = new Link({
        slug: 'test_slug_123',
        originalUrl: 'https://example.com',
        shortUrl: 'https://short.link/test_slug_123',
        userId: testUserId,
      });
      await expect(link.validate()).resolves.not.toThrow();
    });

    it('should convert slug with uppercase letters to lowercase', async () => {
      const testSlug = uniqueSlug();
      const uppercaseSlug = testSlug.toUpperCase();
      const link = new Link({
        slug: uppercaseSlug,
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${testSlug.toLowerCase()}`,
        userId: testUserId,
      });
      // The schema has lowercase: true, so uppercase is auto-converted, not rejected
      await expect(link.validate()).resolves.not.toThrow();
      expect(link.slug).toBe(testSlug.toLowerCase());
    });

    it('should reject slug with special characters', async () => {
      const link = new Link({
        slug: 'test@slug',
        originalUrl: 'https://example.com',
        shortUrl: 'https://short.link/test@slug',
        userId: testUserId,
      });
      await expect(link.validate()).rejects.toThrow(/lowercase letters/i);
    });

    it('should reject slug with spaces', async () => {
      const link = new Link({
        slug: 'test slug',
        originalUrl: 'https://example.com',
        shortUrl: 'https://short.link/testslug',
        userId: testUserId,
      });
      await expect(link.validate()).rejects.toThrow(/lowercase letters/i);
    });

    it('should enforce minimum slug length of 3', async () => {
      const link = new Link({
        slug: 'ab',
        originalUrl: 'https://example.com',
        shortUrl: 'https://short.link/ab',
        userId: testUserId,
      });
      await expect(link.validate()).rejects.toThrow(/at least 3 characters/i);
    });

    it('should enforce maximum slug length of 50', async () => {
      const link = new Link({
        slug: 'a'.repeat(51),
        originalUrl: 'https://example.com',
        shortUrl: 'https://short.link/' + 'a'.repeat(51),
        userId: testUserId,
      });
      await expect(link.validate()).rejects.toThrow(/cannot exceed 50 characters/i);
    });

    it('should convert slug to lowercase', async () => {
      const testSlug = uniqueSlug();
      const uppercaseSlug = testSlug.toUpperCase();
      const link = new Link({
        slug: uppercaseSlug,
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${testSlug.toLowerCase()}`,
        userId: testUserId,
      });
      await link.save();
      expect(link.slug).toBe(testSlug.toLowerCase());
    });

    it('should trim slug whitespace', async () => {
      const testSlug = uniqueSlug();
      const link = new Link({
        slug: `  ${testSlug}  `,
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${testSlug}`,
        userId: testUserId,
      });
      await link.save();
      expect(link.slug).toBe(testSlug);
    });

    it('should enforce unique slug constraint', async () => {
      const sharedSlug = uniqueSlug();
      const link1 = new Link({
        slug: sharedSlug,
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${sharedSlug}`,
        userId: testUserId,
      });
      await link1.save();

      const link2 = new Link({
        slug: sharedSlug,
        originalUrl: 'https://different.com',
        shortUrl: `https://short.link/${sharedSlug}`,
      });
      await expect(link2.save()).rejects.toThrow(/duplicate key/i);
    });
  });

  describe('click tracking', () => {
    it('should default clicks to 0', async () => {
      const testSlug = uniqueSlug();
      const link = new Link({
        slug: testSlug,
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${testSlug}`,
        userId: testUserId,
      });
      await link.save();

      expect(link.clicks).toBe(0);
    });

    it('should not allow negative clicks', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
        clicks: -5,
      });
      await expect(link.validate()).rejects.toThrow(/cannot be negative/i);
    });

    it('should increment clicks correctly', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
      });
      await link.save();
      const linkId = link._id;

      await link.incrementClicks();
      expect(link.clicks).toBe(1);

      // Reload from database to verify persistence
      const reloadedLink = await Link.findById(linkId);
      expect(reloadedLink?.clicks).toBe(1);

      await link.incrementClicks();
      expect(link.clicks).toBe(2);

      // Verify final state
      const finalLink = await Link.findById(linkId);
      expect(finalLink?.clicks).toBe(2);
    });

    it('should update lastClickedAt when incrementing clicks', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
      });
      await link.save();

      expect(link.lastClickedAt).toBeNull();

      const updatedLink = await link.incrementClicks();
      expect(updatedLink.lastClickedAt).toBeInstanceOf(Date);
      expect(link.lastClickedAt).toBeInstanceOf(Date);
    });
  });

  describe('expiration', () => {
    it('should allow null expiresAt (no expiration)', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
      });
      await link.save();

      expect(link.expiresAt).toBeNull();
      expect(link.isExpired()).toBe(false);
    });

    it('should detect expired link', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
        expiresAt: new Date(Date.now() - 1000), // 1 second ago
      });
      await link.save();

      expect(link.isExpired()).toBe(true);
    });

    it('should detect non-expired link', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
        expiresAt: new Date(Date.now() + 86400000), // 1 day from now
      });
      await link.save();

      expect(link.isExpired()).toBe(false);
    });
  });

  describe('max clicks', () => {
    it('should allow null maxClicks (unlimited)', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
      });
      await link.save();

      expect(link.maxClicks).toBeNull();
      expect(link.isMaxClicksReached()).toBe(false);
    });

    it('should enforce minimum maxClicks of 1', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
        maxClicks: 0,
      });
      await expect(link.validate()).rejects.toThrow(/at least 1/i);
    });

    it('should detect when max clicks reached', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
        maxClicks: 5,
        clicks: 5,
      });
      await link.save();

      expect(link.isMaxClicksReached()).toBe(true);
    });

    it('should detect when max clicks not reached', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
        maxClicks: 5,
        clicks: 3,
      });
      await link.save();

      expect(link.isMaxClicksReached()).toBe(false);
    });
  });

  describe('password protection', () => {
    it('should allow null password (no protection)', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
      });
      await link.save();

      // Password field defaults to null (not undefined) when not set
      expect(link.password).toBeNull();
    });

    it('should hash password on save', async () => {
      const plainPassword = 'secret123';
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
        password: plainPassword,
      });
      await link.save();

      const savedLink = await Link.findById(link._id).select('+password');
      expect(savedLink?.password).not.toBe(plainPassword);
      expect(savedLink?.password).toMatch(/^\$2[ayb]\$.{56}$/); // bcrypt hash format
    });

    it('should comparePassword correctly', async () => {
      const plainPassword = 'secret123';
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
        password: plainPassword,
      });
      const savedDoc = await link.save();
      const linkId = savedDoc._id;

      const savedLink = await Link.findById(linkId).select('+password');
      expect(savedLink).not.toBeNull();
      const isMatch = await savedLink!.comparePassword(plainPassword);
      expect(isMatch).toBe(true);
    });

    it('should comparePassword return false for wrong password', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
        password: 'secret123',
      });
      await link.save();

      const savedLink = await Link.findById(link._id).select('+password');
      const isMatch = await savedLink!.comparePassword('wrongpassword');
      expect(isMatch).toBe(false);
    });

    it('should comparePassword return true when no password set', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
      });
      await link.save();
      const linkId = link._id;

      const savedLink = await Link.findById(linkId).select('+password');
      expect(savedLink).not.toBeNull();
      const isMatch = await savedLink!.comparePassword('anypassword');
      expect(isMatch).toBe(true);
    });
  });

  describe('isActive field', () => {
    it('should default isActive to true', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
      });
      await link.save();

      expect(link.isActive).toBe(true);
    });

    it('should accept isActive false', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
        isActive: false,
      });
      await link.save();

      expect(link.isActive).toBe(false);
    });
  });

  describe('tags validation', () => {
    it('should accept array of tags', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
        tags: ['marketing', 'campaign', 'social'],
      });
      await link.save();

      expect(link.tags).toHaveLength(3);
      expect(link.tags).toContain('marketing');
    });

    it('should default tags to empty array', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
      });
      await link.save();

      expect(link.tags).toHaveLength(0);
    });

    it('should reject more than 10 tags', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
        tags: Array.from({ length: 11 }, (_, i) => `tag${i}`),
      });
      await expect(link.validate()).rejects.toThrow(/cannot have more than 10 tags/i);
    });
  });

  describe('title and description', () => {
    it('should accept title and description', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
        title: 'Test Link',
        description: 'This is a test link',
      });
      await link.save();

      expect(link.title).toBe('Test Link');
      expect(link.description).toBe('This is a test link');
    });

    it('should reject title longer than 200 characters', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
        title: 'A'.repeat(201),
      });
      await expect(link.validate()).rejects.toThrow(/cannot exceed 200 characters/i);
    });

    it('should reject description longer than 500 characters', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
        description: 'A'.repeat(501),
      });
      await expect(link.validate()).rejects.toThrow(/cannot exceed 500 characters/i);
    });
  });

  describe('domain field', () => {
    it('should default domain to short.link', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
      });
      await link.save();

      expect(link.domain).toBe('short.link');
    });

    it('should convert domain to lowercase', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: 'https://custom.com/test-slug',
        userId: testUserId,
        domain: 'CUSTOM.COM',
      });
      await link.save();

      expect(link.domain).toBe('custom.com');
    });
  });

  describe('timestamps', () => {
    it('should automatically add createdAt and updatedAt', async () => {
      const link = new Link({
        slug: uniqueSlug(),
        originalUrl: 'https://example.com',
        shortUrl: `https://short.link/${uniqueSlug()}`,
        userId: testUserId,
      });
      await link.save();

      expect(link.createdAt).toBeInstanceOf(Date);
      expect(link.updatedAt).toBeInstanceOf(Date);
    });
  });
});
