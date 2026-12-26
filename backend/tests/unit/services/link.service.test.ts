import mongoose from 'mongoose';
import { CreateLinkData, linkService } from '../../../src/services/link.service';
import Domain from '../../../src/models/domain.model';
import Link from '../../../src/models/link.model';
import User from '../../../src/models/user.model';
import Analytics from '../../../src/models/analytics.model';
import { clearDatabase, seedUser, seedProUser, seedLink } from '../../helpers/db.helper';
import {
  NotFoundError,
  ValidationError,
  ForbiddenError,
  ConflictError,
} from '../../../src/utils/errorHandler';
import { getRedisClient } from '../../../src/config/redis';
import { redisMock } from '../../mocks/redis.mock';
import { createFakeRedis } from '../hardening/helpers';

// Mock Redis
jest.mock('../../../src/config/redis', () => ({
  getRedisClient: jest.fn(() => ({
    ...redisMock,
    isReady: true,
  })),
}));

// Mock logger
jest.mock('../../../src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

// Mock URL metadata extraction
jest.mock('../../../src/utils/metadataExtractor', () => ({
  extractUrlMetadataWithCache: jest.fn().mockResolvedValue({
    title: 'Example Page',
    description: 'Example description',
    image: 'https://example.com/image.jpg',
  }),
  isSafeUrl: jest.fn().mockReturnValue(true),
}));

// Mock QR code generation
jest.mock('../../../src/utils/qrGenerator', () => ({
  generateQRCode: jest.fn().mockResolvedValue('data:image/png;base64,mockqrcode'),
  isQRCodeEnabled: jest.fn().mockReturnValue(true),
}));

// Mock slug generator
jest.mock('../../../src/utils/slugGenerator', () => ({
  generateUniqueSlug: jest.fn().mockResolvedValue('abc123'),
  isValidCustomSlug: jest.fn((slug: string) => {
    return /^[a-z0-9-]{3,50}$/.test(slug);
  }),
  isSlugAvailable: jest.fn().mockResolvedValue(true),
  isReservedSlug: jest.fn((slug: string) => {
    const reserved = ['api', 'admin', 'dashboard', 'login', 'register'];
    return reserved.includes(slug);
  }),
}));

const {
  extractUrlMetadataWithCache,
  isSafeUrl,
} = require('../../../src/utils/metadataExtractor');
const { generateQRCode, isQRCodeEnabled } = require('../../../src/utils/qrGenerator');
const {
  isSlugAvailable,
} = require('../../../src/utils/slugGenerator');

/**
 * Jest resets every mock before each test, so by default these tests run without Redis.
 * Tests about caching call this to run with a working client behind redisMock.
 */
const connectRedis = () => {
  const fake = createFakeRedis();
  redisMock.get.mockImplementation(fake.get);
  redisMock.set.mockImplementation(fake.set);
  redisMock.setEx.mockImplementation(fake.setEx);
  redisMock.del.mockImplementation(fake.del as unknown as (key: string) => Promise<number>);
  const { get, set, setEx, del } = redisMock;
  (getRedisClient as jest.Mock).mockReturnValue({ ...fake, get, set, setEx, del });
};

const DAY_MS = 24 * 60 * 60 * 1000;
const daysFromNow = (days: number): Date => new Date(Date.now() + days * DAY_MS);

/** Clicks as the redirect records them, reduced to what plan usage is counted from */
const addClicks = async (userId: unknown, count: number, timestamp = new Date()): Promise<void> => {
  await Analytics.collection.insertMany(
    Array.from({ length: count }, () => ({
      userId,
      linkId: new mongoose.Types.ObjectId(),
      timestamp,
    }))
  );
};

/** Everything but the clock stays real when a test moves the time */
const REAL_TIMERS = [
  'nextTick',
  'setImmediate',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'queueMicrotask',
  'performance',
  'hrtime',
] as const;

describe('LinkService', () => {
  let testCounter = 0;

  // Clear database once at start, not before each test (avoids race conditions)
  beforeAll(async () => {
    await clearDatabase();
  });

  beforeEach(async () => {
    redisMock.clear();
    jest.clearAllMocks();
    testCounter++;

    // Reset mocks to default behavior
    const {
      generateUniqueSlug,
      isValidCustomSlug,
      isSlugAvailable,
      isReservedSlug,
    } = require('../../../src/utils/slugGenerator');

    (generateUniqueSlug as jest.Mock).mockResolvedValue(`abc${testCounter}${Date.now()}`);
    (isValidCustomSlug as jest.Mock).mockImplementation((slug: string) => {
      return /^[a-z0-9-]{3,50}$/.test(slug);
    });
    (isSlugAvailable as jest.Mock).mockResolvedValue(true);
    (isReservedSlug as jest.Mock).mockImplementation((slug: string) => {
      const reserved = ['api', 'admin', 'dashboard', 'login', 'register'];
      return reserved.includes(slug);
    });

    // Reset metadata and QR code mocks
    (extractUrlMetadataWithCache as jest.Mock).mockResolvedValue({
      title: 'Example Page',
      description: 'Example description',
      image: 'https://example.com/image.jpg',
    });
    (isSafeUrl as jest.Mock).mockReturnValue(true);
    (generateQRCode as jest.Mock).mockResolvedValue('data:image/png;base64,mockqrcode');
    (isQRCodeEnabled as jest.Mock).mockReturnValue(true);
  });

  afterAll(async () => {
    await clearDatabase();
    await mongoose.connection.close();
  });

  describe('shortenUrl (createLink)', () => {
    it('should create link with auto-generated slug', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const linkData = {
        originalUrl: 'https://example.com/very-long-url',
      };

      const { link } = await linkService.shortenUrl(userId.toString(), linkData);

      expect(link).toBeDefined();
      expect(link.slug).toMatch(/^abc\d+/); // Mock returns abc{testCounter}{timestamp}
      expect(link.originalUrl).toBe(linkData.originalUrl);
      expect(link.userId?.toString()).toBe(userId.toString());
      expect(link.shortUrl).toContain(link.slug);
    });

    it('should create link with custom slug', async () => {
      const user = await seedProUser(); // Pro users can use custom slugs
      const userId = user._id as mongoose.Types.ObjectId;
      const linkData = {
        originalUrl: 'https://example.com/test',
        customSlug: 'my-custom-slug',
      };

      const { link } = await linkService.shortenUrl(userId.toString(), linkData);

      expect(link.slug).toBe('my-custom-slug');
    });

    it('should validate URL format', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const linkData = {
        originalUrl: 'not-a-valid-url',
      };

      await expect(linkService.shortenUrl(userId.toString(), linkData)).rejects.toThrow(
        ValidationError
      );
      await expect(linkService.shortenUrl(userId.toString(), linkData)).rejects.toThrow(
        'Invalid URL format'
      );
    });

    it('should detect SSRF attempts (internal IPs)', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      (isSafeUrl as jest.Mock).mockReturnValueOnce(false);

      const linkData = {
        originalUrl: 'http://192.168.1.1/admin',
      };

      await linkService.shortenUrl(userId.toString(), linkData);
      // Should create link but skip metadata extraction
      expect(extractUrlMetadataWithCache).not.toHaveBeenCalled();
    });

    it('should enforce user quota limits', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;

      // Update user to be at quota limit
      await User.findByIdAndUpdate(userId, {
        'quota.linksCreated': 50, // Free plan limit
      });

      const linkData = {
        originalUrl: 'https://example.com/test',
      };

      await expect(linkService.shortenUrl(userId.toString(), linkData)).rejects.toThrow(
        ForbiddenError
      );
      await expect(linkService.shortenUrl(userId.toString(), linkData)).rejects.toMatchObject({
        statusCode: 403,
        code: 'LINK_LIMIT_REACHED',
        message:
          'You have reached your plan limit of 50 links. Please upgrade your plan to create more links.',
      });
    });

    it('should handle slug collisions', async () => {
      const user = await seedProUser(); // Need pro user for custom slugs
      const userId = user._id as mongoose.Types.ObjectId;

      const customSlug = `taken-slug-${testCounter}`;
      const linkData = {
        originalUrl: `https://example.com/collision-test-${testCounter}`,
        customSlug: customSlug,
      };

      // First create a link with this slug
      await seedLink(userId, { slug: customSlug });

      // Now mark the slug as unavailable for the mock
      (isSlugAvailable as jest.Mock).mockResolvedValueOnce(false);

      // Try to create another link with the same slug
      await expect(linkService.shortenUrl(userId.toString(), linkData)).rejects.toThrow(
        ConflictError
      );
    });

    it('should extract URL metadata', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const linkData = {
        originalUrl: 'https://example.com/article',
      };

      const { link } = await linkService.shortenUrl(userId.toString(), linkData);

      expect(extractUrlMetadataWithCache).toHaveBeenCalledWith(linkData.originalUrl);
      expect(link.metadata?.ogTitle).toBe('Example Page');
      expect(link.metadata?.ogDescription).toBe('Example description');
    });

    it.each(['free', 'pro', 'business', 'enterprise'])(
      'stores a QR code with the link of a signed-in user on the %s plan',
      async (plan) => {
        const user = await seedUser({ plan: { type: plan } });
        const userId = user._id as mongoose.Types.ObjectId;

        const { link } = await linkService.shortenUrl(userId.toString(), {
          originalUrl: `https://example.com/qr-${plan}-${testCounter}`,
        });

        expect(generateQRCode).toHaveBeenCalledWith(link.shortUrl);
        expect(link.qrCode).toBe('data:image/png;base64,mockqrcode');
        expect((await Link.findById(link._id).lean())?.qrCode).toBe(link.qrCode);
      }
    );

    it('stores no QR code with a link made without an account', async () => {
      const { link } = await linkService.shortenUrl(null, {
        originalUrl: `https://example.com/anonymous-qr-${testCounter}`,
      });

      expect(generateQRCode).not.toHaveBeenCalled();
      expect(link.qrCode).toBeFalsy();
      expect((await Link.findById(link._id).lean())?.qrCode).toBeFalsy();
    });

    it('stores no QR code while QR codes are switched off', async () => {
      (isQRCodeEnabled as jest.Mock).mockReturnValue(false);
      const user = await seedProUser();

      const { link } = await linkService.shortenUrl(String(user._id), {
        originalUrl: `https://example.com/qr-off-${testCounter}`,
      });

      expect(generateQRCode).not.toHaveBeenCalled();
      expect(link.qrCode).toBeFalsy();
    });

    it('should apply password protection', async () => {
      const user = await seedProUser(); // Pro users can use password protection
      const userId = user._id as mongoose.Types.ObjectId;
      const linkData = {
        originalUrl: 'https://example.com/secure',
        password: 'SecurePass123',
      };

      const { link } = await linkService.shortenUrl(userId.toString(), linkData);

      expect(link.password).toBeDefined();
      expect(link.password).not.toBe(linkData.password); // Should be hashed
    });

    it('should set expiration date', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const expiryDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days
      const linkData = {
        originalUrl: 'https://example.com/temp',
        expiresAt: expiryDate,
      };

      const { link } = await linkService.shortenUrl(userId.toString(), linkData);

      expect(link.expiresAt).toBeDefined();
      expect(link.expiresAt?.getTime()).toBeCloseTo(expiryDate.getTime(), -2);
    });

    it('should handle UTM parameters', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const linkData = {
        originalUrl: 'https://example.com/campaign',
        utm: {
          source: 'twitter',
          medium: 'social',
          campaign: 'summer2024',
        },
      };

      const { link } = await linkService.shortenUrl(userId.toString(), linkData);

      expect(link.utm?.source).toBe('twitter');
      expect(link.utm?.medium).toBe('social');
      expect(link.utm?.campaign).toBe('summer2024');
    });

    it('should reject password protection on free plan', async () => {
      const user = await seedUser(); // Free plan
      const userId = user._id as mongoose.Types.ObjectId;
      const linkData = {
        originalUrl: 'https://example.com/secure',
        password: 'SecurePass123',
      };

      await expect(linkService.shortenUrl(userId.toString(), linkData)).rejects.toThrow(
        ForbiddenError
      );
      await expect(linkService.shortenUrl(userId.toString(), linkData)).rejects.toThrow(
        /Password protection is not available/
      );
    });

    it('should reject custom slug on free plan if not allowed', async () => {
      const user = await seedUser(); // Free plan allows custom slugs in our config
      const userId = user._id as mongoose.Types.ObjectId;
      const linkData = {
        originalUrl: 'https://example.com/test',
        customSlug: 'my-slug',
      };

      // Free plan allows custom slugs, so this should succeed
      const { link } = await linkService.shortenUrl(userId.toString(), linkData);
      expect(link.slug).toBe('my-slug');
    });

    it('should reject reserved slugs', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const linkData = {
        originalUrl: 'https://example.com/test',
        customSlug: 'admin', // Reserved slug
      };

      await expect(linkService.shortenUrl(userId.toString(), linkData)).rejects.toThrow(
        ValidationError
      );
      await expect(linkService.shortenUrl(userId.toString(), linkData)).rejects.toThrow(
        'reserved'
      );
    });

    it('should update user quota after creation', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const initialQuota = user.quota.linksCreated;

      await linkService.shortenUrl(userId.toString(), {
        originalUrl: `https://example.com/quota-test-${testCounter}`,
      });

      const updatedUser = await User.findById(userId);
      expect(updatedUser?.quota.linksCreated).toBe(initialQuota + 1);
    });

    it('should cache link data in Redis', async () => {
      connectRedis();
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;

      // Clear mock calls before test
      jest.clearAllMocks();

      const { link } = await linkService.shortenUrl(userId.toString(), {
        originalUrl: `https://example.com/cache-test-${testCounter}`,
      });

      // Check if setEx or set was called (service might use either)
      const wasSetExCalled = redisMock.setEx.mock.calls.length > 0;
      const wasSetCalled = redisMock.set.mock.calls.length > 0;
      expect(wasSetExCalled || wasSetCalled).toBe(true);

      const cacheKey = `link:slug:v2:${link.slug}`;
      const cached = await redisMock.get(cacheKey);
      expect(JSON.parse(cached as string)).toMatchObject({
        slug: link.slug,
        originalUrl: link.originalUrl,
      });
    });
  });

  describe('shortenUrl for an address the user has already shortened', () => {
    const PASSWORD = 'CorrectHorse1';
    const EXPIRES_AT = daysFromNow(3);
    let originalUrl: string;
    let domain: string;
    let userId: string;
    let slotsBefore: number;

    const shorten = (options: Partial<CreateLinkData> = {}) =>
      linkService.shortenUrl(userId, { originalUrl, ...options });
    const linkCount = () => Link.countDocuments({ userId });
    const slotsUsed = async () => (await User.findById(userId))?.quota.linksCreated;

    /** What a request can name, each on its own */
    const OPTIONS: [string, () => Partial<CreateLinkData>][] = [
      ['a slug', () => ({ customSlug: `promo-${testCounter}` })],
      ['a custom domain', () => ({ domain })],
      ['a password', () => ({ password: PASSWORD })],
      ['an expiry date', () => ({ expiresAt: EXPIRES_AT })],
      ['a click limit', () => ({ maxClicks: 5 })],
      ['a title', () => ({ title: 'Spring sale' })],
      ['a description', () => ({ description: 'Everything must go' })],
      ['tags', () => ({ tags: ['spring', 'sale'] })],
      ['UTM values', () => ({ utm: { source: 'newsletter', campaign: 'spring' } })],
    ];

    beforeEach(async () => {
      const { generateUniqueSlug } = require('../../../src/utils/slugGenerator');
      let slugs = 0;
      (generateUniqueSlug as jest.Mock).mockImplementation(
        async () => `known${testCounter}x${++slugs}`
      );

      originalUrl = `https://example.com/known-${testCounter}`;
      domain = `go${testCounter}.known.example`;
      const user = await seedProUser();
      userId = String(user._id);
      slotsBefore = user.quota.linksCreated;
      await Domain.create({ domain, userId, isVerified: true, isActive: true });
    });

    it('returns the link the user has when the request asks for nothing else', async () => {
      const first = await shorten();

      const again = await shorten();

      expect(first.duplicate).toBe(false);
      expect(again.duplicate).toBe(true);
      expect(String(again.link._id)).toBe(String(first.link._id));
      expect(await linkCount()).toBe(1);
      expect(await slotsUsed()).toBe(slotsBefore + 1);
    });

    it.each(OPTIONS)(
      'creates a new link when the request names %s that the link lacks',
      async (_name, options) => {
        const first = await shorten();

        const asked = await shorten(options());

        expect(asked.duplicate).toBe(false);
        expect(String(asked.link._id)).not.toBe(String(first.link._id));
        expect(await linkCount()).toBe(2);
        expect(await slotsUsed()).toBe(slotsBefore + 2);
      }
    );

    it.each(OPTIONS)('returns the link that has %s when the same is asked again', async (_name, options) => {
      await shorten();
      const first = await shorten(options());

      const again = await shorten(options());

      expect(again.duplicate).toBe(true);
      expect(String(again.link._id)).toBe(String(first.link._id));
      expect(await linkCount()).toBe(2);
    });

    it.each<[string, () => Partial<CreateLinkData>]>([
      ['on a custom domain', () => ({ domain })],
      ['protected by a password', () => ({ password: PASSWORD })],
      ['that expires', () => ({ expiresAt: EXPIRES_AT })],
      ['with a click limit', () => ({ maxClicks: 5 })],
    ])('does not return a link %s when that was not asked for', async (_name, options) => {
      const restricted = await shorten(options());

      const plain = await shorten();

      expect(plain.duplicate).toBe(false);
      expect(String(plain.link._id)).not.toBe(String(restricted.link._id));
      const stored = await Link.findById(plain.link._id).select('+password').lean();
      expect(stored).toMatchObject({ expiresAt: null, maxClicks: null, password: null });
      expect(stored?.domain).toBeUndefined();
    });

    it.each<[string, Partial<CreateLinkData>, Partial<CreateLinkData>]>([
      ['password', { password: PASSWORD }, { password: 'AnotherHorse2' }],
      ['expiry date', { expiresAt: EXPIRES_AT }, { expiresAt: daysFromNow(4) }],
      ['click limit', { maxClicks: 5 }, { maxClicks: 6 }],
      ['title', { title: 'Spring sale' }, { title: 'Summer sale' }],
      ['tags', { tags: ['spring'] }, { tags: ['spring', 'sale'] }],
      ['UTM source', { utm: { source: 'newsletter' } }, { utm: { source: 'banner' } }],
    ])('creates a new link when the %s differs', async (_name, has, asks) => {
      const first = await shorten(has);

      const second = await shorten(asks);

      expect(second.duplicate).toBe(false);
      expect(String(second.link._id)).not.toBe(String(first.link._id));
      expect(await linkCount()).toBe(2);
    });

    it('returns a link however it is named and labelled when the request names none of that', async () => {
      await shorten();
      const labelled = await shorten({
        customSlug: `named-${testCounter}`,
        title: 'Spring sale',
        description: 'Everything must go',
        tags: ['spring'],
        utm: { source: 'newsletter' },
      });

      const again = await shorten();

      // Of the links that fit, the newest
      expect(again.duplicate).toBe(true);
      expect(String(again.link._id)).toBe(String(labelled.link._id));
    });

    it('does not return a link whose click limit is used up', async () => {
      const first = await shorten({ maxClicks: 5 });
      await Link.updateOne({ _id: first.link._id }, { clicks: 5 });

      const again = await shorten({ maxClicks: 5 });

      expect(again.duplicate).toBe(false);
      expect(String(again.link._id)).not.toBe(String(first.link._id));
    });

    it('does not return a link that is switched off, or the link of another user', async () => {
      const other = await seedUser();
      await linkService.shortenUrl(String(other._id), { originalUrl });
      const mine = await shorten();
      expect(mine.duplicate).toBe(false);

      await linkService.toggleLinkStatus(String(mine.link._id), userId);
      const next = await shorten();

      expect(next.duplicate).toBe(false);
      expect(await linkCount()).toBe(2);
    });

    it.each([
      [PASSWORD, true],
      [undefined, false],
    ])('says whether the link it found has a password (%s), without the hash', async (password, expected) => {
      await shorten({ password });

      const again = await shorten({ password });

      expect(again.duplicate).toBe(true);
      const json = JSON.stringify(again.link);
      expect(json).not.toMatch(/\$2[aby]\$/);
      expect(JSON.parse(json)).not.toHaveProperty('password');
      expect(JSON.parse(json).isPasswordProtected).toBe(expected);
    });

    it('tries the password of a request on the newest protected links only', async () => {
      const passwords = ['First-1', 'Second-2', 'Third-3', 'Fourth-4', 'Fifth-5', 'Sixth-6'];
      for (const password of passwords) {
        await shorten({ password });
      }

      const newest = await shorten({ password: 'Sixth-6' });
      const oldest = await shorten({ password: 'First-1' });

      expect(newest.duplicate).toBe(true);
      // Behind five newer links: it is not found, and the request gets a link of its own
      expect(oldest.duplicate).toBe(false);
      expect(await linkCount()).toBe(7);
    });

    it('applies the rules of the plan and of slugs before returning anything', async () => {
      const free = await seedUser();
      userId = String(free._id);
      await shorten();

      await expect(shorten({ password: PASSWORD })).rejects.toMatchObject({
        statusCode: 403,
        code: 'PASSWORD_PROTECTION_NOT_AVAILABLE',
      });
      await expect(shorten({ domain })).rejects.toMatchObject({
        statusCode: 403,
        code: 'CUSTOM_DOMAIN_NOT_AVAILABLE',
      });
      await expect(shorten({ customSlug: 'admin' })).rejects.toThrow('reserved');
      (isSlugAvailable as jest.Mock).mockResolvedValue(false);
      await expect(shorten({ customSlug: 'taken-slug' })).rejects.toThrow(ConflictError);
      expect(await linkCount()).toBe(1);
    });

    it('creates a link every time for a caller without an account', async () => {
      const first = await linkService.shortenUrl(null, { originalUrl });
      const second = await linkService.shortenUrl(null, { originalUrl });

      expect([first.duplicate, second.duplicate]).toEqual([false, false]);
      expect(String(second.link._id)).not.toBe(String(first.link._id));
    });
  });

  describe('getUserLinks', () => {
    it('should return paginated links', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;

      // Create multiple links with unique slugs
      for (let i = 0; i < 5; i++) {
        await seedLink(userId, { slug: `paginated-link-${testCounter}-${i}` });
      }

      const result = await linkService.getUserLinks(userId.toString(), {
        page: 1,
        limit: 3,
      });

      expect(result.data).toHaveLength(3);
      expect(result.pagination.totalItems).toBe(5);
      expect(result.pagination.totalPages).toBe(2);
      expect(result.pagination.hasNextPage).toBe(true);
    });

    it('should filter by search term', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;

      await seedLink(userId, { slug: `search-test1-${testCounter}`, title: 'First Test' });
      await seedLink(userId, { slug: `search-prod1-${testCounter}`, title: 'Production Link' });
      await seedLink(userId, { slug: `search-test2-${testCounter}`, title: 'Second Test' });

      const result = await linkService.getUserLinks(userId.toString(), {
        search: 'Test',
      });

      expect(result.data).toHaveLength(2);
      expect(result.data.every((link) => link.title?.includes('Test'))).toBe(true);
    });

    it('should filter by tags', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;

      await seedLink(userId, { slug: `tags-link1-${testCounter}`, tags: ['marketing', 'social'] });
      await seedLink(userId, { slug: `tags-link2-${testCounter}`, tags: ['development'] });
      await seedLink(userId, { slug: `tags-link3-${testCounter}`, tags: ['marketing'] });

      const result = await linkService.getUserLinks(userId.toString(), {
        tags: ['marketing'],
      });

      expect(result.data).toHaveLength(2);
      expect(result.data.every((link) => link.tags?.includes('marketing'))).toBe(true);
    });

    it('should filter by active status', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;

      await seedLink(userId, { slug: `active-${testCounter}`, isActive: true });
      await seedLink(userId, { slug: `inactive-${testCounter}`, isActive: false });

      const result = await linkService.getUserLinks(userId.toString(), {
        isActive: true,
      });

      expect(result.data).toHaveLength(1);
      expect(result.data[0].isActive).toBe(true);
    });

    it('should sort by different fields', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;

      await new Promise((resolve) => setTimeout(resolve, 10));
      await seedLink(userId, { slug: `sort-old-${testCounter}`, clicks: 100 });
      await new Promise((resolve) => setTimeout(resolve, 10));
      await seedLink(userId, { slug: `sort-new-${testCounter}`, clicks: 50 });

      const resultByDate = await linkService.getUserLinks(userId.toString(), {
        sortBy: 'createdAt',
        order: 'desc',
      });
      expect(resultByDate.data[0].slug).toBe(`sort-new-${testCounter}`);

      const resultByClicks = await linkService.getUserLinks(userId.toString(), {
        sortBy: 'clicks',
        order: 'desc',
      });
      expect(resultByClicks.data[0].clicks).toBe(100);
    });
  });

  describe('updateLink', () => {
    it('should update link fields', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const link = await seedLink(userId);
      const linkId = link._id as mongoose.Types.ObjectId;

      const updated = await linkService.updateLink(
        linkId.toString(),
        userId.toString(),
        {
          title: 'Updated Title',
          description: 'Updated Description',
          tags: ['updated'],
        }
      );

      expect(updated.title).toBe('Updated Title');
      expect(updated.description).toBe('Updated Description');
      expect(updated.tags).toContain('updated');
    });

    it('should throw NotFoundError for non-existent link', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const fakeId = new mongoose.Types.ObjectId().toString();

      await expect(
        linkService.updateLink(fakeId, userId.toString(), { title: 'Test' })
      ).rejects.toThrow(NotFoundError);
    });

    it('should throw ForbiddenError for unauthorized user', async () => {
      const user1 = await seedUser();
      const user2 = await seedUser({ email: `user2-${Date.now()}-${Math.random()}@example.com` });
      const userId1 = user1._id as mongoose.Types.ObjectId;
      const userId2 = user2._id as mongoose.Types.ObjectId;
      const link = await seedLink(userId1);
      const linkId = link._id as mongoose.Types.ObjectId;

      await expect(
        linkService.updateLink(linkId.toString(), userId2.toString(), { title: 'Test' })
      ).rejects.toThrow(ForbiddenError);
    });

    it('should invalidate cache on update', async () => {
      connectRedis();
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const link = await seedLink(userId);
      const linkId = link._id as mongoose.Types.ObjectId;

      // Clear mock calls
      jest.clearAllMocks();

      await linkService.updateLink(linkId.toString(), userId.toString(), {
        title: 'Updated',
      });

      // Verify del was called (cache invalidation)
      expect(redisMock.del.mock.calls.length).toBeGreaterThan(0);
      const deletedKeys = redisMock.del.mock.calls.flat(2);
      expect(deletedKeys).toContain(`link:slug:v2:${link.slug}`);
      expect(deletedKeys).toContain(`link:${linkId}`);
    });
  });

  describe('deleteLink', () => {
    it('should soft delete link', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const link = await seedLink(userId);
      const linkId = link._id as mongoose.Types.ObjectId;

      await linkService.deleteLink(linkId.toString(), userId.toString(), false);

      const deletedLink = await Link.findById(linkId);
      expect(deletedLink?.isActive).toBe(false);
    });

    it('should hard delete link and analytics', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const link = await seedLink(userId, { slug: `hard-delete-${testCounter}` });
      const linkId = link._id as mongoose.Types.ObjectId;

      // Create some analytics
      await Analytics.create({
        linkId: linkId,
        userId: userId,
        ip: '192.168.1.1',
        timestamp: new Date(),
      });

      await linkService.deleteLink(linkId.toString(), userId.toString(), true);

      const deletedLink = await Link.findById(linkId);
      expect(deletedLink).toBeNull();

      const analytics = await Analytics.find({ linkId: linkId });
      expect(analytics).toHaveLength(0);
    });

    it('should throw NotFoundError for non-existent link', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const fakeId = new mongoose.Types.ObjectId().toString();

      await expect(
        linkService.deleteLink(fakeId, userId.toString(), false)
      ).rejects.toThrow(NotFoundError);
    });

    it('should throw ForbiddenError for unauthorized user', async () => {
      const user1 = await seedUser();
      const user2 = await seedUser({ email: `user2-${Date.now()}-${Math.random()}@example.com` });
      const userId1 = user1._id as mongoose.Types.ObjectId;
      const userId2 = user2._id as mongoose.Types.ObjectId;
      const link = await seedLink(userId1);
      const linkId = link._id as mongoose.Types.ObjectId;

      await expect(
        linkService.deleteLink(linkId.toString(), userId2.toString(), false)
      ).rejects.toThrow(ForbiddenError);
    });

    it('should invalidate cache on delete', async () => {
      connectRedis();
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const link = await seedLink(userId);
      const linkId = link._id as mongoose.Types.ObjectId;

      // Clear mock calls
      jest.clearAllMocks();

      await linkService.deleteLink(linkId.toString(), userId.toString(), false);

      // Verify del was called (cache invalidation)
      expect(redisMock.del.mock.calls.length).toBeGreaterThan(0);
      const deletedKeys = redisMock.del.mock.calls.flat(2);
      expect(deletedKeys).toContain(`link:slug:v2:${link.slug}`);
      expect(deletedKeys).toContain(`link:${linkId}`);
    });

    it('should decrement user quota', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      await User.findByIdAndUpdate(userId, { 'quota.linksCreated': 5 });
      const link = await seedLink(userId);
      const linkId = link._id as mongoose.Types.ObjectId;

      await linkService.deleteLink(linkId.toString(), userId.toString(), false);

      const updatedUser = await User.findById(userId);
      expect(updatedUser?.quota.linksCreated).toBe(4);
    });
  });

  describe('getLinkById', () => {
    it('should return link by ID', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const link = await seedLink(userId);
      const linkId = link._id as mongoose.Types.ObjectId;

      const foundLink = await linkService.getLinkById(
        linkId.toString(),
        userId.toString()
      );
      const foundLinkId = foundLink._id as mongoose.Types.ObjectId;

      expect(foundLink).toBeDefined();
      expect(foundLinkId.toString()).toBe(linkId.toString());
    });

    it('should throw ValidationError for invalid ID format', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;

      await expect(
        linkService.getLinkById('invalid-id', userId.toString())
      ).rejects.toThrow(ValidationError);
    });

    it('should throw NotFoundError for non-existent link', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const fakeId = new mongoose.Types.ObjectId().toString();

      await expect(linkService.getLinkById(fakeId, userId.toString())).rejects.toThrow(
        NotFoundError
      );
    });

    it('should throw ForbiddenError for unauthorized access', async () => {
      const user1 = await seedUser();
      const user2 = await seedUser({ email: `user2-${Date.now()}-${Math.random()}@example.com` });
      const userId1 = user1._id as mongoose.Types.ObjectId;
      const userId2 = user2._id as mongoose.Types.ObjectId;
      const link = await seedLink(userId1);
      const linkId = link._id as mongoose.Types.ObjectId;

      await expect(
        linkService.getLinkById(linkId.toString(), userId2.toString())
      ).rejects.toThrow(ForbiddenError);
    });

    it('should cache link data', async () => {
      connectRedis();
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const link = await seedLink(userId);
      const linkId = link._id as mongoose.Types.ObjectId;

      // Clear mock calls
      jest.clearAllMocks();

      await linkService.getLinkById(linkId.toString(), userId.toString());

      // Verify set or setEx was called (caching)
      const wasSetCalled = redisMock.set.mock.calls.length > 0;
      const wasSetExCalled = redisMock.setEx.mock.calls.length > 0;
      expect(wasSetCalled || wasSetExCalled).toBe(true);
    });
  });

  describe('bulkDeleteLinks', () => {
    it('should delete multiple links', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const link1 = await seedLink(userId, { slug: `bulk1-${testCounter}` });
      const link2 = await seedLink(userId, { slug: `bulk2-${testCounter}` });
      const link3 = await seedLink(userId, { slug: `bulk3-${testCounter}` });
      const link1Id = link1._id as mongoose.Types.ObjectId;
      const link2Id = link2._id as mongoose.Types.ObjectId;
      const link3Id = link3._id as mongoose.Types.ObjectId;

      const deletedCount = await linkService.bulkDeleteLinks(
        [link1Id.toString(), link2Id.toString(), link3Id.toString()],
        userId.toString(),
        false
      );

      expect(deletedCount).toBe(3);

      const links = await Link.find({
        _id: { $in: [link1Id, link2Id, link3Id] },
      });
      expect(links.every((link) => !link.isActive)).toBe(true);
    });

    it('should throw ValidationError for no valid IDs', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;

      await expect(
        linkService.bulkDeleteLinks(['invalid-id'], userId.toString(), false)
      ).rejects.toThrow(ValidationError);
    });

    it('should only delete user-owned links', async () => {
      const user1 = await seedUser();
      const user2 = await seedUser({ email: `user2-${Date.now()}-${Math.random()}@example.com` });
      const userId1 = user1._id as mongoose.Types.ObjectId;
      const userId2 = user2._id as mongoose.Types.ObjectId;
      const link1 = await seedLink(userId1, { slug: `bulk-user1-${testCounter}` });
      const link2 = await seedLink(userId2, { slug: `bulk-user2-${testCounter}` });
      const link1Id = link1._id as mongoose.Types.ObjectId;
      const link2Id = link2._id as mongoose.Types.ObjectId;

      // Should only delete link1, not link2 (different owner)
      const deletedCount = await linkService.bulkDeleteLinks(
        [link1Id.toString(), link2Id.toString()],
        userId1.toString(),
        false
      );

      expect(deletedCount).toBe(1); // Only 1 link deleted (link1)

      const link1After = await Link.findById(link1Id);
      const link2After = await Link.findById(link2Id);

      expect(link1After?.isActive).toBe(false); // link1 should be deleted
      expect(link2After?.isActive).toBe(true); // link2 should remain active
    });
  });

  describe('toggleLinkStatus', () => {
    it('should toggle link active status', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const link = await seedLink(userId, { isActive: true });
      const linkId = link._id as mongoose.Types.ObjectId;

      const toggled = await linkService.toggleLinkStatus(
        linkId.toString(),
        userId.toString()
      );

      expect(toggled.isActive).toBe(false);

      const toggledAgain = await linkService.toggleLinkStatus(
        linkId.toString(),
        userId.toString()
      );

      expect(toggledAgain.isActive).toBe(true);
    });
  });

  describe('getLinkAnalyticsSummary', () => {
    it('should return analytics summary', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const link = await seedLink(userId, { slug: `analytics-summary-${testCounter}` });
      const linkId = link._id as mongoose.Types.ObjectId;

      // Create some analytics
      await Analytics.create([
        {
          linkId: linkId,
          userId: userId,
          ip: '192.168.1.1',
          timestamp: new Date(),
          location: { country: 'US' },
          device: { type: 'desktop' },
          browser: { name: 'Chrome' },
          referrer: { domain: 'google.com', type: 'search' },
        },
        {
          linkId: linkId,
          userId: userId,
          ip: '192.168.1.2',
          timestamp: new Date(),
          location: { country: 'US' },
          device: { type: 'mobile' },
          browser: { name: 'Safari' },
          referrer: { domain: 'twitter.com', type: 'social' },
        },
      ]);

      const summary = await linkService.getLinkAnalyticsSummary(
        linkId.toString(),
        userId.toString()
      );

      expect(summary.totalClicks).toBe(2);
      expect(summary.uniqueVisitors).toBe(2);
      expect(summary.topCountries).toHaveLength(1);
      expect(summary.topDevices).toHaveLength(2);
      expect(summary.topBrowsers).toHaveLength(2);
    });

    it('should throw ForbiddenError for unauthorized access', async () => {
      const user1 = await seedUser();
      const user2 = await seedUser({ email: `user2-${Date.now()}-${Math.random()}@example.com` });
      const userId1 = user1._id as mongoose.Types.ObjectId;
      const userId2 = user2._id as mongoose.Types.ObjectId;
      const link = await seedLink(userId1);
      const linkId = link._id as mongoose.Types.ObjectId;

      await expect(
        linkService.getLinkAnalyticsSummary(linkId.toString(), userId2.toString())
      ).rejects.toThrow(ForbiddenError);
    });

    describe('within the history that the plan of the owner includes', () => {
      /** The first moment of a plan with this many days of history: whole UTC days before today */
      const earliestFor = (days: number): Date =>
        new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS - days * DAY_MS);
      const CLICK_AGES_IN_DAYS = [0, 10, 40, 100];

      const seedLinkWithClicks = async (plan: object) => {
        const user = await seedUser({ plan });
        const link = await seedLink(user._id as mongoose.Types.ObjectId, {
          slug: `history-${testCounter}-${Math.random().toString(36).slice(2, 8)}`,
        });
        await Analytics.collection.insertMany(
          CLICK_AGES_IN_DAYS.map((age) => ({
            linkId: link._id,
            userId: user._id,
            ip: `visitor-${age}`,
            // Half a day off the day boundary, so that the test does not depend on the hour
            timestamp: new Date(earliestFor(age).getTime() + DAY_MS / 2),
          }))
        );
        return { linkId: String(link._id), userId: String(user._id) };
      };

      it.each([
        ['free', 30, 2],
        ['pro', 90, 3],
        ['business', 365, 4],
      ])('counts the clicks of the last %s plan days only', async (type, days, clicks) => {
        const { linkId, userId } = await seedLinkWithClicks({ type });

        const summary = await linkService.getLinkAnalyticsSummary(linkId, userId);

        expect(summary.totalClicks).toBe(clicks);
        expect(summary.uniqueVisitors).toBe(clicks);
        expect(summary.clicksByDate).toHaveLength(clicks);
        // Asking for everything is asking for more than the plan includes
        expect(summary.retention).toEqual({ days, earliestDate: earliestFor(days), limited: true });
      });

      it('starts where the request says when that is within the plan', async () => {
        const { linkId, userId } = await seedLinkWithClicks({ type: 'free' });

        const summary = await linkService.getLinkAnalyticsSummary(linkId, userId, daysFromNow(-5));

        expect(summary.totalClicks).toBe(1);
        expect(summary.retention).toEqual({
          days: 30,
          earliestDate: earliestFor(30),
          limited: false,
        });
      });

      it('starts where the plan starts when the request reaches further back', async () => {
        const { linkId, userId } = await seedLinkWithClicks({ type: 'free' });

        const summary = await linkService.getLinkAnalyticsSummary(
          linkId,
          userId,
          daysFromNow(-200),
          daysFromNow(-5)
        );

        expect(summary.totalClicks).toBe(1);
        expect(summary.retention.limited).toBe(true);
      });

      it('is empty for a range that ends before the plan starts', async () => {
        const { linkId, userId } = await seedLinkWithClicks({ type: 'free' });

        const summary = await linkService.getLinkAnalyticsSummary(
          linkId,
          userId,
          daysFromNow(-200),
          daysFromNow(-35)
        );

        expect(summary.totalClicks).toBe(0);
        expect(summary.retention.limited).toBe(true);
      });

      it('applies the free history as soon as the access to a paid plan has ended', async () => {
        const { linkId, userId } = await seedLinkWithClicks({
          type: 'business',
          startDate: daysFromNow(-31),
          endDate: daysFromNow(-1),
          autoRenew: false,
        });

        const summary = await linkService.getLinkAnalyticsSummary(linkId, userId);

        expect(summary.totalClicks).toBe(2);
        expect(summary.retention.days).toBe(30);
      });
    });
  });

  describe('getUserTags', () => {
    it('should return unique tags', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;

      await seedLink(userId, { slug: `tags1-${testCounter}`, tags: ['marketing', 'social'] });
      await seedLink(userId, { slug: `tags2-${testCounter}`, tags: ['development', 'api'] });
      await seedLink(userId, { slug: `tags3-${testCounter}`, tags: ['marketing'] });

      const tags = await linkService.getUserTags(userId.toString());

      expect(tags).toContain('marketing');
      expect(tags).toContain('social');
      expect(tags).toContain('development');
      expect(tags).toContain('api');
      expect(tags).toHaveLength(4);
    });

    it('should only return tags from active links', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;

      await seedLink(userId, { slug: `active-tags-${testCounter}`, tags: ['active-tag'], isActive: true });
      await seedLink(userId, {
        slug: `inactive-tags-${testCounter}`,
        tags: ['inactive-tag'],
        isActive: false,
      });

      const tags = await linkService.getUserTags(userId.toString());

      expect(tags).toContain('active-tag');
      expect(tags).not.toContain('inactive-tag');
    });
  });

  describe('checkQuota', () => {
    it('should allow creation within quota', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;

      const quotaCheck = await linkService.checkQuota(userId.toString());

      expect(quotaCheck.allowed).toBe(true);
      expect(quotaCheck.reason).toBeUndefined();
    });

    it('should block creation when links quota exceeded', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      await User.findByIdAndUpdate(userId, { 'quota.linksCreated': 50 }); // Free plan limit

      const quotaCheck = await linkService.checkQuota(userId.toString());

      expect(quotaCheck).toEqual({
        allowed: false,
        code: 'LINK_LIMIT_REACHED',
        reason:
          'You have reached your plan limit of 50 links. Please upgrade your plan to create more links.',
      });
    });

    it('blocks creation when the clicks of the billing period have reached the limit', async () => {
      const user = await seedUser();
      await addClicks(user._id, 1000); // Free plan limit

      const quotaCheck = await linkService.checkQuota(String(user._id));

      expect(quotaCheck).toEqual({
        allowed: false,
        code: 'CLICK_LIMIT_REACHED',
        reason:
          'Your links have reached your plan limit of 1000 tracked clicks for the current billing period, so new links cannot be created. Your existing links keep working. Please upgrade your plan or wait for the next period.',
      });
    });

    it('counts the recorded clicks, not the counter stored on the user', async () => {
      const user = await seedUser();
      await User.updateOne({ _id: user._id }, { 'quota.clicksTracked': 5000 });

      expect((await linkService.checkQuota(String(user._id))).allowed).toBe(true);
    });

    it('counts the current period only, and only clicks on the links of this user', async () => {
      // A free plan that began 40 days ago is in its second month
      const start = daysFromNow(-40);
      const user = await seedUser({ plan: { type: 'free', startDate: start } });
      const other = await seedUser();
      await addClicks(user._id, 600, new Date(start.getTime() + DAY_MS));
      await addClicks(user._id, 999, daysFromNow(-1));
      await addClicks(other._id, 500);

      expect((await linkService.checkQuota(String(user._id))).allowed).toBe(true);
    });

    it('applies the free limit as soon as the access to a paid plan has ended', async () => {
      const plan = { type: 'pro', startDate: daysFromNow(-31), endDate: daysFromNow(-1), autoRenew: false };
      const stillFine = await seedUser({ plan });
      const overLimit = await seedUser({ plan });
      // Clicks from the paid period do not count against the free plan that follows it
      await addClicks(stillFine._id, 1500, daysFromNow(-2));
      await addClicks(overLimit._id, 1000, new Date());

      expect((await linkService.checkQuota(String(stillFine._id))).allowed).toBe(true);
      expect(await linkService.checkQuota(String(overLimit._id))).toMatchObject({
        allowed: false,
        code: 'CLICK_LIMIT_REACHED',
        reason: expect.stringContaining('limit of 1000 tracked clicks'),
      });
    });

    it('does not count clicks for a plan without a click limit', async () => {
      const user = await seedUser({ plan: { type: 'enterprise' } });
      const count = jest.spyOn(Analytics, 'countDocuments');

      expect((await linkService.checkQuota(String(user._id))).allowed).toBe(true);
      expect(count).not.toHaveBeenCalled();
    });

    it('reuses a count of clicks for one minute', async () => {
      const user = await seedUser();
      const userId = String(user._id);
      await addClicks(user._id, 999);
      const count = jest.spyOn(Analytics, 'countDocuments');
      const start = Date.now();

      jest.useFakeTimers({ now: start, doNotFake: [...REAL_TIMERS] });
      try {
        expect((await linkService.checkQuota(userId)).allowed).toBe(true);
        await addClicks(user._id, 1);

        jest.setSystemTime(start + 59 * 1000);
        expect((await linkService.checkQuota(userId)).allowed).toBe(true);
        expect(count).toHaveBeenCalledTimes(1);

        jest.setSystemTime(start + 61 * 1000);
        expect((await linkService.checkQuota(userId)).allowed).toBe(false);
        expect(count).toHaveBeenCalledTimes(2);
      } finally {
        jest.useRealTimers();
      }
    });

    it('applies a new plan at once, whatever was counted under the old one', async () => {
      const user = await seedUser();
      const userId = String(user._id);
      await addClicks(user._id, 1000);
      expect((await linkService.checkQuota(userId)).allowed).toBe(false);

      await User.updateOne(
        { _id: user._id },
        { plan: { type: 'pro', startDate: daysFromNow(-1), endDate: daysFromNow(29), autoRenew: true } }
      );

      expect((await linkService.checkQuota(userId)).allowed).toBe(true);
    });
  });

  describe('plan rules when creating and activating links', () => {
    const expiredPro = {
      type: 'pro',
      startDate: daysFromNow(-31),
      endDate: daysFromNow(-1),
      autoRenew: false,
    };
    let urls = 0;
    const newUrl = (): string => `https://example.com/plan-rules-${testCounter}-${++urls}`;

    it('refuses a new link at the click limit, with a code clients can rely on', async () => {
      const user = await seedUser();
      await addClicks(user._id, 1000);

      await expect(
        linkService.shortenUrl(String(user._id), { originalUrl: newUrl() })
      ).rejects.toMatchObject({
        statusCode: 403,
        code: 'CLICK_LIMIT_REACHED',
        message: expect.stringContaining('limit of 1000 tracked clicks'),
      });
      expect(await Link.countDocuments({ userId: user._id })).toBe(0);
    });

    it('treats a paid plan whose access has ended as free at once', async () => {
      const user = await seedUser({ plan: expiredPro, quota: { linksCreated: 50 } });
      const userId = String(user._id);

      await expect(linkService.shortenUrl(userId, { originalUrl: newUrl() })).rejects.toMatchObject({
        code: 'LINK_LIMIT_REACHED',
        message: expect.stringContaining('limit of 50 links'),
      });

      await User.updateOne({ _id: user._id }, { 'quota.linksCreated': 0 });
      await expect(
        linkService.shortenUrl(userId, { originalUrl: newUrl(), password: 'SecurePass123' })
      ).rejects.toMatchObject({
        statusCode: 403,
        code: 'PASSWORD_PROTECTION_NOT_AVAILABLE',
        message:
          'Password protection is not available on your plan. Please upgrade to Pro or higher.',
      });
    });

    it('keeps the paid plan while a renewal is late but within the grace period', async () => {
      const user = await seedUser({
        plan: { type: 'pro', startDate: daysFromNow(-33), endDate: daysFromNow(-3), autoRenew: true },
        quota: { linksCreated: 50 },
      });

      const { link } = await linkService.shortenUrl(String(user._id), {
        originalUrl: newUrl(),
        password: 'SecurePass123',
      });

      expect(link.password).toBeDefined();
    });

    it('refuses to activate a link beyond the limit of the plan in force', async () => {
      const user = await seedUser({ plan: expiredPro, quota: { linksCreated: 50 } });
      const link = await seedLink(user._id as mongoose.Types.ObjectId, {
        slug: `inactive-${testCounter}`,
        isActive: false,
      });

      await expect(
        linkService.toggleLinkStatus(String(link._id), String(user._id))
      ).rejects.toMatchObject({
        statusCode: 403,
        code: 'LINK_LIMIT_REACHED',
        message:
          'You have reached your plan limit of 50 links. Please upgrade your plan to add more active links.',
      });
      expect((await Link.findById(link._id))?.isActive).toBe(false);
    });

    it('refuses a custom domain on a plan without one, and names the plan that has it', async () => {
      const user = await seedUser();

      await expect(
        linkService.shortenUrl(String(user._id), { originalUrl: newUrl(), domain: 'go.example.org' })
      ).rejects.toMatchObject({
        statusCode: 403,
        code: 'CUSTOM_DOMAIN_NOT_AVAILABLE',
        message: 'Custom domains are not available on your plan. Please upgrade to Pro or higher.',
      });
    });
  });
});
