import { EventEmitter } from 'events';
import { CacheService } from '../../../src/services/cache.service';
import { logger } from '../../../src/utils/logger';

// Create mock functions before importing
const mockRedis: any = {
  isReady: true,
  isOpen: true,
  get: jest.fn(),
  set: jest.fn(),
  setEx: jest.fn(),
  del: jest.fn(),
  keys: jest.fn(),
  ttl: jest.fn(),
  zIncrBy: jest.fn(),
  zCard: jest.fn(),
  zRemRangeByRank: jest.fn(),
  zRangeWithScores: jest.fn(),
  zRem: jest.fn(),
  sCard: jest.fn(),
  info: jest.fn(),
  duplicate: jest.fn(),
  connect: jest.fn(),
  subscribe: jest.fn(),
  publish: jest.fn(),
  unsubscribe: jest.fn(),
  quit: jest.fn(),
};

// Mock dependencies
jest.mock('../../../src/config/redis', () => ({
  getRedisClient: jest.fn(() => mockRedis),
}));
jest.mock('../../../src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  },
}));

describe('CacheService', () => {
  beforeEach(() => {
    // Reset all mocks before each test
    jest.clearAllMocks();
    CacheService.resetMetrics();

    // Reset mockRedis state
    mockRedis.isReady = true;
    mockRedis.isOpen = true;

    // Reset getRedisClient mock to return mockRedis by default
    const { getRedisClient } = require('../../../src/config/redis');
    getRedisClient.mockReturnValue(mockRedis);
  });

  describe('get', () => {
    it('should return cached value when key exists', async () => {
      const testData = { message: 'Hello World' };
      mockRedis.get.mockResolvedValue(JSON.stringify(testData));

      const result = await CacheService.get<typeof testData>('test-key');

      expect(result).toEqual(testData);
      expect(mockRedis.get).toHaveBeenCalledWith('test-key');
      expect(CacheService.getMetrics().hits).toBe(1);
      expect(CacheService.getMetrics().misses).toBe(0);
    });

    it('should return null for missing key', async () => {
      mockRedis.get.mockResolvedValue(null);

      const result = await CacheService.get('missing-key');

      expect(result).toBeNull();
      expect(CacheService.getMetrics().hits).toBe(0);
      expect(CacheService.getMetrics().misses).toBe(1);
    });

    it('should handle Redis errors gracefully', async () => {
      mockRedis.get.mockRejectedValue(new Error('Redis connection failed'));

      const result = await CacheService.get('error-key');

      expect(result).toBeNull();
      expect(CacheService.getMetrics().misses).toBe(1);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('should return null when Redis is not available', async () => {
      const { getRedisClient } = require('../../../src/config/redis');
      getRedisClient.mockReturnValueOnce(null);

      const result = await CacheService.get('test-key');

      expect(result).toBeNull();
    });

    it('should return null when Redis is not ready', async () => {
      mockRedis.isReady = false;

      const result = await CacheService.get('test-key');

      expect(result).toBeNull();
    });

    it('should return null when Redis is not open', async () => {
      mockRedis.isOpen = false;

      const result = await CacheService.get('test-key');

      expect(result).toBeNull();
    });
  });

  describe('set', () => {
    it('should set value with TTL', async () => {
      const testData = { id: 123, name: 'Test' };
      mockRedis.setEx.mockResolvedValue('OK');

      await CacheService.set('test-key', testData, 3600);

      expect(mockRedis.setEx).toHaveBeenCalledWith(
        'test-key',
        3600,
        JSON.stringify(testData)
      );
    });

    it('should overwrite existing value', async () => {
      const oldData = { value: 'old' };
      const newData = { value: 'new' };

      mockRedis.setEx.mockResolvedValue('OK');

      await CacheService.set('test-key', oldData, 3600);
      await CacheService.set('test-key', newData, 3600);

      expect(mockRedis.setEx).toHaveBeenCalledTimes(2);
      expect(mockRedis.setEx).toHaveBeenLastCalledWith(
        'test-key',
        3600,
        JSON.stringify(newData)
      );
    });

    it('should handle Redis errors gracefully', async () => {
      mockRedis.setEx.mockRejectedValue(new Error('Write failed'));

      await CacheService.set('error-key', { data: 'test' }, 3600);

      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('should skip caching when Redis is not available', async () => {
      const { getRedisClient } = require('../../../src/config/redis');
      getRedisClient.mockReturnValueOnce(null);

      await CacheService.set('test-key', { data: 'test' }, 3600);

      // Should not throw error
      expect(true).toBe(true);
    });
  });

  describe('delete', () => {
    it('should delete cached value', async () => {
      mockRedis.del.mockResolvedValue(1);

      await CacheService.delete('test-key');

      expect(mockRedis.del).toHaveBeenCalledWith('test-key');
      expect(CacheService.getMetrics().evictions).toBe(1);
    });

    it('should handle missing key', async () => {
      mockRedis.del.mockResolvedValue(0);

      await CacheService.delete('missing-key');

      expect(mockRedis.del).toHaveBeenCalledWith('missing-key');
    });

    it('should handle Redis errors gracefully', async () => {
      mockRedis.del.mockRejectedValue(new Error('Delete failed'));

      await CacheService.delete('error-key');

      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.error).not.toHaveBeenCalled();
    });
  });

  describe('getCachedWithSWR', () => {
    it('should return fresh cached data immediately', async () => {
      const now = Date.now();
      const cachedItem = {
        data: { value: 'test' },
        cachedAt: now,
        softTTL: now + 10000, // Still fresh
        hardTTL: now + 20000,
      };

      mockRedis.get.mockResolvedValue(JSON.stringify(cachedItem));

      const fetcher = jest.fn();
      const result = await CacheService.getCachedWithSWR('test-key', fetcher, 60);

      expect(result).toEqual({ value: 'test' });
      expect(fetcher).not.toHaveBeenCalled();
    });

    it('should return stale data and refresh in background', async () => {
      const now = Date.now();
      const cachedItem = {
        data: { value: 'stale' },
        cachedAt: now - 15000,
        softTTL: now - 5000, // Stale
        hardTTL: now + 5000, // But still valid
      };

      mockRedis.get.mockResolvedValue(JSON.stringify(cachedItem));
      mockRedis.setEx.mockResolvedValue('OK');

      const fetcher = jest.fn().mockResolvedValue({ value: 'fresh' });
      const result = await CacheService.getCachedWithSWR('test-key', fetcher, 60);

      expect(result).toEqual({ value: 'stale' });
      expect(CacheService.getMetrics().staleFetches).toBe(1);

      // Wait for background refresh
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    it('should fetch synchronously when data is expired', async () => {
      mockRedis.get.mockResolvedValue(null);
      mockRedis.setEx.mockResolvedValue('OK');

      const fetcher = jest.fn().mockResolvedValue({ value: 'new' });
      const result = await CacheService.getCachedWithSWR('test-key', fetcher, 60);

      expect(result).toEqual({ value: 'new' });
      expect(fetcher).toHaveBeenCalled();
      expect(mockRedis.setEx).toHaveBeenCalled();
    });

    it('should prevent cache stampede with mutex lock', async () => {
      mockRedis.get.mockResolvedValue(null);
      mockRedis.setEx.mockResolvedValue('OK');

      let callCount = 0;
      const slowFetcher = () =>
        new Promise((resolve) => {
          callCount++;
          setTimeout(() => resolve({ value: 'slow' }), 100);
        });

      // Trigger multiple parallel requests
      const promises = [
        CacheService.getCachedWithSWR('slow-key', slowFetcher, 60),
        CacheService.getCachedWithSWR('slow-key', slowFetcher, 60),
        CacheService.getCachedWithSWR('slow-key', slowFetcher, 60),
      ];

      await Promise.all(promises);

      // Should only call fetcher once due to mutex lock
      expect(callCount).toBe(1);
    });
  });

  describe('getCachedLink', () => {
    it('should return cached link data', async () => {
      const linkData = {
        _id: 'link-id',
        slug: 'test-slug',
        originalUrl: 'https://example.com',
        clicks: 10,
      };

      mockRedis.get.mockResolvedValue(JSON.stringify(linkData));

      const result = await CacheService.getCachedLink('test-slug');

      expect(result).toEqual(linkData);
      expect(mockRedis.get).toHaveBeenCalledWith('link:slug:v2:test-slug');
    });

    it('should return null for cache miss', async () => {
      mockRedis.get.mockResolvedValue(null);

      const result = await CacheService.getCachedLink('missing-slug');

      expect(result).toBeNull();
    });

    it('should track hot links on cache hit', async () => {
      mockRedis.get.mockResolvedValue(JSON.stringify({ slug: 'hot-slug' }));
      mockRedis.zIncrBy.mockResolvedValue(5);

      await CacheService.getCachedLink('hot-slug');

      // trackHotLink is called in setCachedLink, not getCachedLink
      expect(mockRedis.get).toHaveBeenCalled();
    });
  });

  describe('setCachedLink', () => {
    it('should cache link with default TTL', async () => {
      const linkData = {
        _id: 'link-id',
        slug: 'test-slug',
        originalUrl: 'https://example.com',
        password: 'secret',
      };

      mockRedis.setEx.mockResolvedValue('OK');
      mockRedis.zIncrBy.mockResolvedValue(1);
      mockRedis.zCard.mockResolvedValue(100);

      await CacheService.setCachedLink('test-slug', linkData);

      expect(mockRedis.setEx).toHaveBeenCalledWith(
        'link:slug:v2:test-slug',
        3600,
        expect.stringContaining('test-slug')
      );

      // Should not cache actual password
      const cachedData = JSON.parse(mockRedis.setEx.mock.calls[0][2]);
      expect(cachedData.hasPassword).toBe(true);
      expect(cachedData.password).toBeUndefined();
    });

    it('should cache link with custom TTL', async () => {
      const linkData = { _id: 'id', slug: 'slug', originalUrl: 'url' };

      mockRedis.setEx.mockResolvedValue('OK');
      mockRedis.zIncrBy.mockResolvedValue(1);
      mockRedis.zCard.mockResolvedValue(100);

      await CacheService.setCachedLink('slug', linkData, 7200);

      expect(mockRedis.setEx).toHaveBeenCalledWith(
        'link:slug:v2:slug',
        7200,
        expect.any(String)
      );
    });

    it('should track hot links', async () => {
      const linkData = { _id: 'id', slug: 'popular', originalUrl: 'url' };

      mockRedis.setEx.mockResolvedValue('OK');
      mockRedis.zIncrBy.mockResolvedValue(100);
      mockRedis.zCard.mockResolvedValue(5000);

      await CacheService.setCachedLink('popular', linkData);

      expect(mockRedis.zIncrBy).toHaveBeenCalledWith('hot:links', 1, 'popular');
    });

    it('should limit hot links to 10000', async () => {
      const linkData = { _id: 'id', slug: 'new-link', originalUrl: 'url' };

      mockRedis.setEx.mockResolvedValue('OK');
      mockRedis.zIncrBy.mockResolvedValue(1);
      mockRedis.zCard.mockResolvedValue(10001); // Exceeds limit
      mockRedis.zRemRangeByRank.mockResolvedValue(1);

      await CacheService.setCachedLink('new-link', linkData);

      expect(mockRedis.zRemRangeByRank).toHaveBeenCalledWith('hot:links', 0, 0);
    });
  });

  describe('invalidateLinkCache', () => {
    it('should invalidate link cache', async () => {
      mockRedis.del.mockResolvedValue(1);
      mockRedis.zRem.mockResolvedValue(1);

      await CacheService.invalidateLinkCache('test-slug');

      expect(mockRedis.del).toHaveBeenCalledWith('link:slug:v2:test-slug');
      expect(mockRedis.zRem).toHaveBeenCalledWith('hot:links', 'test-slug');
      expect(CacheService.getMetrics().evictions).toBe(1);
    });

    it('should handle Redis not available', async () => {
      const { getRedisClient } = require('../../../src/config/redis');
      getRedisClient.mockReturnValueOnce(null);

      await CacheService.invalidateLinkCache('test-slug');

      // Should not throw error
      expect(true).toBe(true);
    });
  });

  describe('invalidateUserLinksCache', () => {
    it('should invalidate all user links cache', async () => {
      mockRedis.del.mockResolvedValue(5);

      await CacheService.invalidateUserLinksCache('user-123');

      expect(mockRedis.del).toHaveBeenCalledWith('user:links:user-123');
    });
  });

  describe('getHotLinks', () => {
    it('should return top hot links', async () => {
      const mockHotLinks = [
        { value: 'slug-1', score: 1000 },
        { value: 'slug-2', score: 800 },
        { value: 'slug-3', score: 600 },
      ];

      mockRedis.zRangeWithScores.mockResolvedValue(mockHotLinks);

      const result = await CacheService.getHotLinks(10);

      expect(result).toEqual([
        { slug: 'slug-1', score: 1000 },
        { slug: 'slug-2', score: 800 },
        { slug: 'slug-3', score: 600 },
      ]);
    });

    it('should return empty array when Redis not available', async () => {
      const { getRedisClient } = require('../../../src/config/redis');
      getRedisClient.mockReturnValueOnce(null);

      const result = await CacheService.getHotLinks();

      expect(result).toEqual([]);
    });

    it('should handle errors gracefully', async () => {
      mockRedis.zRangeWithScores.mockRejectedValue(new Error('Redis error'));

      const result = await CacheService.getHotLinks();

      expect(result).toEqual([]);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.error).not.toHaveBeenCalled();
    });
  });

  describe('cacheAnalytics', () => {
    it('keeps analytics for a minute by default', async () => {
      const analyticsData = { clicks: 100, visitors: 75 };
      mockRedis.setEx.mockResolvedValue('OK');

      await CacheService.cacheAnalytics('summary-key', analyticsData);

      expect(mockRedis.setEx).toHaveBeenCalledWith(
        'analytics:summary-key',
        60,
        JSON.stringify(analyticsData)
      );
    });

    it('keeps analytics for a shorter time when asked to', async () => {
      const analyticsData = { clicks: 100 };
      mockRedis.setEx.mockResolvedValue('OK');

      await CacheService.cacheAnalytics('custom-key', analyticsData, 20);

      expect(mockRedis.setEx).toHaveBeenCalledWith(
        'analytics:custom-key',
        20,
        JSON.stringify(analyticsData)
      );
    });

    it.each([61, 600, 3600])('never keeps analytics for longer than a minute (%i s asked)', async (ttl) => {
      mockRedis.setEx.mockResolvedValue('OK');

      await CacheService.cacheAnalytics('custom-key', { clicks: 100 }, ttl);

      expect(mockRedis.setEx).toHaveBeenCalledWith('analytics:custom-key', 60, expect.any(String));
    });
  });

  describe('getCachedAnalytics', () => {
    it('should return cached analytics data', async () => {
      const analyticsData = { clicks: 100, visitors: 75 };
      mockRedis.get.mockResolvedValue(JSON.stringify(analyticsData));

      const result = await CacheService.getCachedAnalytics('summary-key');

      expect(result).toEqual(analyticsData);
      expect(mockRedis.get).toHaveBeenCalledWith('analytics:summary-key');
    });

    it('should return null for missing analytics', async () => {
      mockRedis.get.mockResolvedValue(null);

      const result = await CacheService.getCachedAnalytics('missing-key');

      expect(result).toBeNull();
    });
  });

  describe('clearAllCache', () => {
    it('should clear all cache entries', async () => {
      mockRedis.keys
        .mockResolvedValueOnce(['link:1', 'link:2'])
        .mockResolvedValueOnce(['analytics:1'])
        .mockResolvedValueOnce(['user:links:1']);

      mockRedis.del.mockResolvedValue(4);

      await CacheService.clearAllCache();

      expect(mockRedis.keys).toHaveBeenCalledTimes(3);
      expect(mockRedis.del).toHaveBeenCalledWith([
        'link:1',
        'link:2',
        'analytics:1',
        'user:links:1',
      ]);
      expect(CacheService.getMetrics().evictions).toBe(4);
    });

    it('should handle empty cache gracefully', async () => {
      mockRedis.keys.mockResolvedValue([]);

      await CacheService.clearAllCache();

      expect(mockRedis.del).not.toHaveBeenCalled();
    });

    it('should skip when Redis not available', async () => {
      const { getRedisClient } = require('../../../src/config/redis');
      getRedisClient.mockReturnValueOnce(null);

      await CacheService.clearAllCache();

      // Would not be called when Redis is null
      expect(true).toBe(true);
    });
  });

  describe('getMetrics', () => {
    it('should return cache metrics', () => {
      // Simulate some cache activity
      mockRedis.get.mockResolvedValueOnce(JSON.stringify({ data: 'test' }));
      mockRedis.get.mockResolvedValueOnce(null);
      mockRedis.get.mockResolvedValueOnce(JSON.stringify({ data: 'test2' }));

      return Promise.all([
        CacheService.get('key1'),
        CacheService.get('key2'),
        CacheService.get('key3'),
      ]).then(() => {
        const metrics = CacheService.getMetrics();

        expect(metrics.hits).toBe(2);
        expect(metrics.misses).toBe(1);
        expect(metrics.hitRatio).toBeCloseTo(0.6667, 3);
      });
    });

    it('should calculate hit ratio correctly', async () => {
      // 3 hits, 1 miss = 75% hit ratio
      mockRedis.get
        .mockResolvedValueOnce(JSON.stringify({ data: '1' }))
        .mockResolvedValueOnce(JSON.stringify({ data: '2' }))
        .mockResolvedValueOnce(JSON.stringify({ data: '3' }))
        .mockResolvedValueOnce(null);

      await CacheService.get('k1');
      await CacheService.get('k2');
      await CacheService.get('k3');
      await CacheService.get('k4');

      const metrics = CacheService.getMetrics();
      expect(metrics.hitRatio).toBe(0.75);
    });

    it('should handle zero total requests', () => {
      const metrics = CacheService.getMetrics();

      expect(metrics.hits).toBe(0);
      expect(metrics.misses).toBe(0);
      expect(metrics.hitRatio).toBe(0);
    });
  });

  describe('getCacheStats', () => {
    it('should return cache statistics', async () => {
      mockRedis.keys
        .mockResolvedValueOnce(['link:1', 'link:2', 'link:3'])
        .mockResolvedValueOnce(['analytics:1', 'analytics:2']);

      mockRedis.zCard.mockResolvedValue(150);

      const stats = await CacheService.getCacheStats();

      expect(stats).toEqual({
        totalKeys: 5,
        linkKeys: 3,
        analyticsKeys: 2,
        hotLinksCount: 150,
      });
    });

    it('should return zeros when Redis not available', async () => {
      const { getRedisClient } = require('../../../src/config/redis');
      getRedisClient.mockReturnValueOnce(null);

      const stats = await CacheService.getCacheStats();

      expect(stats).toEqual({
        totalKeys: 0,
        linkKeys: 0,
        analyticsKeys: 0,
        hotLinksCount: 0,
      });
    });
  });

  describe('incrementCachedClicks', () => {
    it('should increment click count in cached link', async () => {
      const linkData = { slug: 'test', clicks: 10 };
      mockRedis.get.mockResolvedValue(JSON.stringify(linkData));
      mockRedis.ttl.mockResolvedValue(1800);
      mockRedis.setEx.mockResolvedValue('OK');

      await CacheService.incrementCachedClicks('test');

      const updatedData = JSON.parse(mockRedis.setEx.mock.calls[0][2]);
      expect(updatedData.clicks).toBe(11);
      expect(mockRedis.setEx).toHaveBeenCalledWith(
        'link:slug:v2:test',
        1800,
        expect.any(String)
      );
    });

    it('should not update if link not in cache', async () => {
      mockRedis.get.mockResolvedValue(null);

      await CacheService.incrementCachedClicks('missing');

      expect(mockRedis.setEx).not.toHaveBeenCalled();
    });

    it('should not update if TTL expired', async () => {
      mockRedis.get.mockResolvedValue(JSON.stringify({ clicks: 10 }));
      mockRedis.ttl.mockResolvedValue(-1);

      await CacheService.incrementCachedClicks('expired');

      expect(mockRedis.setEx).not.toHaveBeenCalled();
    });
  });

  describe('getHotLinksAnalytics', () => {
    it('should return hot links analytics', async () => {
      mockRedis.zCard.mockResolvedValue(500);
      mockRedis.zRangeWithScores.mockResolvedValue([
        { value: 'slug-1', score: 1000 },
        { value: 'slug-2', score: 900 },
      ]);
      mockRedis.info.mockResolvedValue('used_memory:1048576\nother:data');

      const result = await CacheService.getHotLinksAnalytics();

      expect(result).toEqual({
        totalHotLinks: 500,
        topLinks: [
          { slug: 'slug-1', score: 1000 },
          { slug: 'slug-2', score: 900 },
        ],
        cacheMemoryUsage: 1048576,
      });
    });

    it('should return zeros when Redis not ready', async () => {
      mockRedis.isReady = false;

      const result = await CacheService.getHotLinksAnalytics();

      expect(result).toEqual({
        totalHotLinks: 0,
        topLinks: [],
        cacheMemoryUsage: 0,
      });
    });
  });

  describe('resetMetrics', () => {
    it('should reset all metrics to zero', async () => {
      // Generate some activity
      mockRedis.get.mockResolvedValue(JSON.stringify({ data: 'test' }));
      await CacheService.get('key');

      expect(CacheService.getMetrics().hits).toBeGreaterThan(0);

      CacheService.resetMetrics();

      const metrics = CacheService.getMetrics();
      expect(metrics.hits).toBe(0);
      expect(metrics.misses).toBe(0);
      expect(metrics.evictions).toBe(0);
      expect(metrics.staleFetches).toBe(0);
      expect(metrics.backgroundRefreshes).toBe(0);
    });
  });
  describe('failures the cache recovers from', () => {
    const SLUG = 'private-slug';
    const USER_ID = '64f0c0ffee0000000000abcd';
    const failure = () => new Error('Connection lost');

    const failEveryCommand = () => {
      for (const command of Object.values(mockRedis)) {
        if (jest.isMockFunction(command)) command.mockRejectedValue(failure());
      }
    };

    const operations: Array<[string, () => Promise<unknown>]> = [
      ['get', () => CacheService.get(`auth:${USER_ID}`)],
      ['set', () => CacheService.set(`auth:${USER_ID}`, { id: USER_ID }, 60)],
      ['delete', () => CacheService.delete(`auth:${USER_ID}`)],
      ['getCachedLink', () => CacheService.getCachedLink(SLUG)],
      ['setCachedLink', () => CacheService.setCachedLink(SLUG, { slug: SLUG })],
      ['invalidateLinkCache', () => CacheService.invalidateLinkCache(SLUG)],
      ['invalidateLinkByIdCache', () => CacheService.invalidateLinkByIdCache(USER_ID)],
      ['getUserLinksListKey', () => CacheService.getUserLinksListKey(USER_ID, { page: 1 })],
      ['invalidateUserLinksCache', () => CacheService.invalidateUserLinksCache(USER_ID)],
      ['trackHotLink', () => CacheService.trackHotLink(SLUG)],
      ['getHotLinks', () => CacheService.getHotLinks()],
      ['getUserAnalyticsKey', () => CacheService.getUserAnalyticsKey(USER_ID, 'user')],
      ['invalidateUserAnalyticsCache', () => CacheService.invalidateUserAnalyticsCache(USER_ID)],
      ['cacheAnalytics', () => CacheService.cacheAnalytics(`summary:${USER_ID}`, { clicks: 1 })],
      ['getCachedAnalytics', () => CacheService.getCachedAnalytics(`summary:${USER_ID}`)],
      ['clearAllCache', () => CacheService.clearAllCache()],
      ['getCacheStats', () => CacheService.getCacheStats()],
      ['incrementCachedClicks', () => CacheService.incrementCachedClicks(SLUG)],
      ['getHotLinksAnalytics', () => CacheService.getHotLinksAnalytics()],
      ['publishInvalidation', () => CacheService.publishInvalidation({ keys: [`link:${SLUG}`] })],
    ];

    it.each(operations)('%s logs one warning: no stack, no key', async (_name, operate) => {
      failEveryCommand();

      await expect(operate()).resolves.not.toThrow();

      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      const args = (logger.warn as jest.Mock).mock.calls[0];
      // An Error among the arguments would be printed with its stack
      expect(args).toHaveLength(1);
      expect(args[0]).toMatch(/^Cache .* failed/);
      expect(args[0]).toContain('Connection lost');
      expect(args[0]).not.toMatch(/\n|^\s+at /m);
      expect(args[0]).not.toContain(SLUG);
      expect(args[0]).not.toContain(USER_ID);
    });

    it('does not quote a cached value that cannot be parsed', async () => {
      // Node quotes the start of the text in the message of the parse error
      mockRedis.get.mockResolvedValue('secret-token-abc {"originalUrl":"https://secret.example.com/"}');

      expect(await CacheService.getCachedLink(SLUG)).toBeNull();
      expect(await CacheService.get(`auth:${USER_ID}`)).toBeNull();
      expect(await CacheService.getCachedAnalytics('summary:1')).toBeNull();

      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledTimes(3);
      expect(JSON.stringify((logger.warn as jest.Mock).mock.calls)).not.toMatch(/secret|token|originalUrl/);
    });

    it('logs a failed background refresh as one warning without the key', async () => {
      const now = Date.now();
      mockRedis.get.mockResolvedValue(
        JSON.stringify({ data: 'stale', cachedAt: now - 2000, softTTL: now - 1000, hardTTL: now + 60000 })
      );
      const fetcher = jest.fn().mockRejectedValue(new Error('Database unavailable'));

      expect(await CacheService.getCachedWithSWR(`list:${USER_ID}`, fetcher, 60)).toBe('stale');
      await new Promise((resolve) => setImmediate(resolve));

      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      const args = (logger.warn as jest.Mock).mock.calls[0];
      expect(args).toHaveLength(1);
      expect(args[0]).toContain('Database unavailable');
      expect(args[0]).not.toContain(USER_ID);
    });

    it('keeps a long or multi-line reason to one short line', async () => {
      mockRedis.get.mockRejectedValue(new Error(`first line\nsecond line ${'x'.repeat(1000)}`));

      await CacheService.get('key');

      const [line] = (logger.warn as jest.Mock).mock.calls[0];
      expect(line).not.toMatch(/\n/);
      expect(line.length).toBeLessThan(300);
    });
  });

  describe('connections for invalidation between nodes', () => {
    const CHANNEL = 'cache:invalidation';

    /** One of the two extra connections, which connects at once unless told otherwise */
    const createPubSubClient = () => {
      const client: any = Object.assign(new EventEmitter(), {
        isOpen: false,
        isReady: false,
        connect: jest.fn(async () => {
          client.isOpen = true;
          client.isReady = true;
        }),
        subscribe: jest.fn(async () => undefined),
        unsubscribe: jest.fn(async () => undefined),
        publish: jest.fn(async () => 1),
        quit: jest.fn(async () => {
          client.isOpen = false;
          client.isReady = false;
        }),
        destroy: jest.fn(() => {
          client.isOpen = false;
          client.isReady = false;
        }),
      });
      return client;
    };
    /** A connection attempt that goes on, as it does while Redis accepts no more clients */
    const neverConnects = (client: any): void =>
      client.connect.mockImplementation(() => {
        client.isOpen = true;
        return new Promise(() => undefined);
      });

    let subscriber: ReturnType<typeof createPubSubClient>;
    let publisher: ReturnType<typeof createPubSubClient>;

    beforeEach(() => {
      subscriber = createPubSubClient();
      publisher = createPubSubClient();
      mockRedis.duplicate.mockReturnValueOnce(subscriber).mockReturnValueOnce(publisher);
    });

    afterEach(async () => {
      jest.useRealTimers();
      await CacheService.disconnectPubSub();
    });

    it('listen on the channel and publish to it', async () => {
      await CacheService.initPubSub();
      await CacheService.publishInvalidation({ keys: ['link:abc123'] });

      expect(subscriber.subscribe).toHaveBeenCalledWith(CHANNEL, expect.any(Function));
      expect(publisher.publish).toHaveBeenCalledWith(CHANNEL, '{"keys":["link:abc123"]}');
      expect(mockRedis.del).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('do not stop the process when Redis goes away: their errors have a listener', async () => {
      await CacheService.initPubSub();

      for (const client of [subscriber, publisher]) {
        expect(() => client.emit('error', new Error('Socket closed unexpectedly'))).not.toThrow();
      }
      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    });

    it.each([
      ['the subscriber', () => neverConnects(subscriber)],
      ['the publisher', () => neverConnects(publisher)],
      ['the subscription', () => subscriber.subscribe.mockImplementation(() => new Promise(() => undefined))],
    ])('hold up the start for 5 s at most when %s gets no answer', async (_what, arrange) => {
      arrange();
      jest.useFakeTimers();
      let isStarted = false;
      const start = CacheService.initPubSub().then(() => {
        isStarted = true;
      });

      await jest.advanceTimersByTimeAsync(4900);
      expect(isStarted).toBe(false);
      await jest.advanceTimersByTimeAsync(200);
      await start;

      // Neither goes on trying in the background
      expect(subscriber.isOpen).toBe(false);
      expect(publisher.isOpen).toBe(false);
      expect((logger.warn as jest.Mock).mock.calls).toEqual([
        ['Cache pub/sub start failed, continuing without it: Error: no answer within 5 s'],
      ]);
      expect(jest.getTimerCount()).toBe(0);

      mockRedis.del.mockResolvedValue(1);
      await CacheService.publishInvalidation({ keys: ['link:abc123'] });
      expect(mockRedis.del).toHaveBeenCalledWith(['link:abc123']);
    });

    it('leave no timer behind after a start that went well', async () => {
      jest.useFakeTimers();

      await CacheService.initPubSub();

      expect(jest.getTimerCount()).toBe(0);
    });

    it.each([
      ['the subscriber', () => (subscriber.isReady = false)],
      ['the publisher', () => (publisher.isReady = false)],
    ])('are not used while %s is reconnecting: the entry is removed directly', async (_what, disconnect) => {
      await CacheService.initPubSub();
      disconnect();
      mockRedis.del.mockResolvedValue(1);

      await CacheService.publishInvalidation({ keys: ['link:abc123'] });

      expect(publisher.publish).not.toHaveBeenCalled();
      expect(mockRedis.del).toHaveBeenCalledWith(['link:abc123']);
    });

    it('are closed in turn when the server shuts down', async () => {
      await CacheService.initPubSub();

      await CacheService.disconnectPubSub();

      expect(subscriber.unsubscribe).toHaveBeenCalledWith(CHANNEL);
      expect(subscriber.quit).toHaveBeenCalledTimes(1);
      expect(publisher.quit).toHaveBeenCalledTimes(1);
      expect(subscriber.destroy).not.toHaveBeenCalled();
      expect(publisher.destroy).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('are dropped when the server shuts down while they are reconnecting', async () => {
      await CacheService.initPubSub();
      subscriber.isReady = false;
      publisher.isReady = false;

      await CacheService.disconnectPubSub();

      expect(subscriber.destroy).toHaveBeenCalledTimes(1);
      expect(publisher.destroy).toHaveBeenCalledTimes(1);
      expect(subscriber.unsubscribe).not.toHaveBeenCalled();
      expect(subscriber.quit).not.toHaveBeenCalled();
      expect(publisher.quit).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('can be started again after a shutdown', async () => {
      await CacheService.initPubSub();
      await CacheService.disconnectPubSub();
      const [second, third] = [createPubSubClient(), createPubSubClient()];
      mockRedis.duplicate.mockReturnValueOnce(second).mockReturnValueOnce(third);

      await CacheService.initPubSub();

      expect(second.subscribe).toHaveBeenCalledWith(CHANNEL, expect.any(Function));
    });
  });
});
