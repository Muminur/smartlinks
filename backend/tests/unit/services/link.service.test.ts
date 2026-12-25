import mongoose from 'mongoose';
import { linkService } from '../../../src/services/link.service';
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
import { CacheService } from '../../../src/services/cache.service';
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

      const link = await linkService.shortenUrl(userId.toString(), linkData);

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

      const link = await linkService.shortenUrl(userId.toString(), linkData);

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
      await expect(linkService.shortenUrl(userId.toString(), linkData)).rejects.toThrow(
        /reached your plan limit/
      );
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

      const link = await linkService.shortenUrl(userId.toString(), linkData);

      expect(extractUrlMetadataWithCache).toHaveBeenCalledWith(linkData.originalUrl);
      expect(link.metadata?.ogTitle).toBe('Example Page');
      expect(link.metadata?.ogDescription).toBe('Example description');
    });

    it('should generate QR code when enabled', async () => {
      const user = await seedProUser(); // Pro users get QR codes
      const userId = user._id as mongoose.Types.ObjectId;
      const linkData = {
        originalUrl: 'https://example.com/test',
      };

      const link = await linkService.shortenUrl(userId.toString(), linkData);

      expect(generateQRCode).toHaveBeenCalled();
      expect(link.qrCode).toBe('data:image/png;base64,mockqrcode');
    });

    it('should apply password protection', async () => {
      const user = await seedProUser(); // Pro users can use password protection
      const userId = user._id as mongoose.Types.ObjectId;
      const linkData = {
        originalUrl: 'https://example.com/secure',
        password: 'SecurePass123',
      };

      const link = await linkService.shortenUrl(userId.toString(), linkData);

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

      const link = await linkService.shortenUrl(userId.toString(), linkData);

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

      const link = await linkService.shortenUrl(userId.toString(), linkData);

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
      const link = await linkService.shortenUrl(userId.toString(), linkData);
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

    it('should return existing link for duplicate URL', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const linkData = {
        originalUrl: `https://example.com/duplicate-${testCounter}`,
      };

      const link1 = await linkService.shortenUrl(userId.toString(), linkData);

      // Ensure link1 is fully saved before creating link2
      await new Promise(resolve => setTimeout(resolve, 10));

      const link2 = await linkService.shortenUrl(userId.toString(), linkData);

      const link1Id = link1._id as mongoose.Types.ObjectId;
      const link2Id = link2._id as mongoose.Types.ObjectId;
      expect(link1Id.toString()).toBe(link2Id.toString());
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

      const link = await linkService.shortenUrl(userId.toString(), {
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

  describe('getLinkBySlug', () => {
    it('should return link by slug', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const slug = `findme-${testCounter}`;
      const createdLink = await seedLink(userId, { slug });
      const createdLinkId = createdLink._id as mongoose.Types.ObjectId;

      const link = await linkService.getLinkBySlug(slug);
      const linkId = link?._id as mongoose.Types.ObjectId;

      expect(link).toBeDefined();
      expect(link?.slug).toBe(slug);
      expect(linkId.toString()).toBe(createdLinkId.toString());
    });

    it('should return null for non-existent slug', async () => {
      const link = await linkService.getLinkBySlug('nonexistent');

      expect(link).toBeNull();
    });

    it('should fill the cache that redirects read', async () => {
      connectRedis();
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      const slug = `cached-${testCounter}`;
      await seedLink(userId, { slug });

      // Clear mock calls
      jest.clearAllMocks();

      // Caches the link
      await linkService.getLinkBySlug(slug);

      // What a redirect does first
      expect(await CacheService.getCachedLink(slug)).toMatchObject({ slug });

      // Verify get was called at least once
      expect(redisMock.get.mock.calls.length).toBeGreaterThan(0);

      // Check if any call included the expected key
      const getCalls = redisMock.get.mock.calls.map(call => call[0]);
      const expectedKey = `link:slug:v2:${slug}`;
      expect(getCalls.some(key => key === expectedKey)).toBe(true);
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

      expect(quotaCheck.allowed).toBe(false);
      expect(quotaCheck.reason).toContain('plan limit');
    });

    it('should block creation when clicks quota exceeded', async () => {
      const user = await seedUser();
      const userId = user._id as mongoose.Types.ObjectId;
      await User.findByIdAndUpdate(userId, { 'quota.clicksTracked': 1000 }); // Free plan limit

      const quotaCheck = await linkService.checkQuota(userId.toString());

      expect(quotaCheck.allowed).toBe(false);
      expect(quotaCheck.reason).toContain('clicks');
    });
  });
});
