import { getRedisClient } from '../config/redis';
import { logger } from '../utils/logger';
import type { RedisClientType } from 'redis';

// Cache TTL (Time To Live) in seconds
const CACHE_TTL = {
  LINK: 3600, // 1 hour for link data
  HOT_LINK: 86400, // 24 hours for frequently accessed links
  ANALYTICS: 300, // 5 minutes for analytics data
  AUTH: 300, // 5 minutes for auth/session data
  LIST: 30, // 30 seconds for list responses
};

// Cache key prefixes for organization
const CACHE_PREFIX = {
  LINK: 'link:',
  LINK_SLUG: 'link:slug:',
  USER_LINKS: 'user:links:',
  ANALYTICS: 'analytics:',
  HOT_LINKS: 'hot:links',
  AUTH: 'auth:',
  INVALIDATION_CHANNEL: 'cache:invalidation',
};

/**
 * Cached item with stale-while-revalidate metadata
 */
interface CachedItem<T> {
  data: T;
  cachedAt: number;
  softTTL: number; // When to start background refresh
  hardTTL: number; // When data is truly expired
}

/**
 * Cache Service - High-performance Redis caching layer
 * Provides sub-millisecond access to frequently accessed data
 *
 * Features:
 * - Stale-While-Revalidate (SWR) pattern for optimal performance
 * - Cache stampede protection with mutex locking
 * - Comprehensive cache metrics tracking
 * - Automatic background refresh
 * - Multi-node cache invalidation via Redis pub/sub
 */
export class CacheService {
  // Cache metrics
  private static cacheHits = 0;
  private static cacheMisses = 0;
  private static evictions = 0;
  private static staleFetches = 0;
  private static backgroundRefreshes = 0;

  // Mutex locks for preventing cache stampede
  private static locks = new Map<string, Promise<unknown>>();

  // Redis pub/sub clients (separate connections for pub/sub)
  private static subscriber: RedisClientType | null = null;
  private static publisher: RedisClientType | null = null;
  private static pubSubInitialized = false;

  /**
   * Initialize Redis pub/sub for multi-node cache invalidation
   * Should be called once on application startup
   */
  static async initPubSub(): Promise<void> {
    if (this.pubSubInitialized) {
      logger.debug('Cache pub/sub already initialized');
      return;
    }

    try {
      const redis = getRedisClient();

      if (!redis || !redis.isReady || !redis.isOpen) {
        logger.debug('Redis not available, skipping pub/sub initialization');
        return;
      }

      // Create separate connections for pub/sub
      this.subscriber = redis.duplicate();
      this.publisher = redis.duplicate();

      // Connect subscriber and publisher
      await this.subscriber.connect();
      await this.publisher.connect();

      // Subscribe to invalidation channel
      await this.subscriber.subscribe(CACHE_PREFIX.INVALIDATION_CHANNEL, async (message: string) => {
        try {
          const { pattern, keys } = JSON.parse(message);
          const mainRedis = getRedisClient();

          if (!mainRedis) {
            return;
          }

          if (pattern) {
            // Delete by pattern
            const matchingKeys = await mainRedis.keys(pattern);
            if (matchingKeys.length > 0) {
              await mainRedis.del(matchingKeys);
              this.evictions += matchingKeys.length;
              logger.debug(`Invalidated ${matchingKeys.length} keys matching pattern: ${pattern}`);
            }
          } else if (keys && Array.isArray(keys)) {
            // Delete specific keys
            const deletedCount = await mainRedis.del(keys);
            this.evictions += deletedCount;
            logger.debug(`Invalidated ${deletedCount} specific keys`);
          }
        } catch (error) {
          logger.error('Error processing cache invalidation message:', error);
        }
      });

      this.pubSubInitialized = true;
      logger.info('Cache pub/sub initialized successfully');
    } catch (error) {
      logger.error('Error initializing cache pub/sub:', error);
      // Don't throw - pub/sub is optional
    }
  }

  /**
   * Publish cache invalidation event to all nodes
   * @param options - Invalidation options (pattern or specific keys)
   */
  static async publishInvalidation(options: { pattern?: string; keys?: string[] }): Promise<void> {
    try {
      if (!this.publisher || !this.publisher.isReady) {
        logger.debug('Publisher not available, invalidating locally only');
        // Fall back to local invalidation
        const redis = getRedisClient();
        if (!redis) return;

        if (options.pattern) {
          const matchingKeys = await redis.keys(options.pattern);
          if (matchingKeys.length > 0) {
            await redis.del(matchingKeys);
            this.evictions += matchingKeys.length;
          }
        } else if (options.keys) {
          const deletedCount = await redis.del(options.keys);
          this.evictions += deletedCount;
        }
        return;
      }

      await this.publisher.publish(
        CACHE_PREFIX.INVALIDATION_CHANNEL,
        JSON.stringify(options)
      );
      logger.debug('Published cache invalidation event:', options);
    } catch (error) {
      logger.error('Error publishing cache invalidation:', error);
    }
  }

  /**
   * Invalidate link cache with pub/sub (multi-node safe)
   * @param slug - Link slug
   * @param userId - User ID who owns the link
   */
  static async invalidateLinkCacheWithPubSub(slug: string, userId: string): Promise<void> {
    await this.publishInvalidation({
      keys: [
        `${CACHE_PREFIX.LINK_SLUG}${slug}`,
        `${CACHE_PREFIX.LINK}${slug}:metadata`,
      ],
    });
    // Also invalidate user's link lists
    await this.publishInvalidation({
      pattern: `${CACHE_PREFIX.USER_LINKS}${userId}:*`,
    });
  }

  /**
   * Disconnect pub/sub clients gracefully
   */
  static async disconnectPubSub(): Promise<void> {
    try {
      if (this.subscriber?.isOpen) {
        await this.subscriber.unsubscribe(CACHE_PREFIX.INVALIDATION_CHANNEL);
        await this.subscriber.quit();
      }
      if (this.publisher?.isOpen) {
        await this.publisher.quit();
      }
      this.pubSubInitialized = false;
      logger.info('Cache pub/sub disconnected');
    } catch (error) {
      logger.error('Error disconnecting cache pub/sub:', error);
    }
  }

  /**
   * Generic get method with metrics tracking
   * @param key - Cache key
   * @returns Cached value or null
   */
  static async get<T>(key: string): Promise<T | null> {
    try {
      const redis = getRedisClient();

      if (!redis || !redis.isReady || !redis.isOpen) {
        return null;
      }

      const startTime = Date.now();
      const cached = await redis.get(key);
      const latency = Date.now() - startTime;

      if (cached && typeof cached === 'string') {
        this.cacheHits++;
        logger.debug(`Cache HIT: ${key} (${latency}ms)`);
        return JSON.parse(cached) as T;
      }

      this.cacheMisses++;
      logger.debug(`Cache MISS: ${key} (${latency}ms)`);
      return null;
    } catch (error) {
      this.cacheMisses++;
      logger.error(`Error getting cache key ${key}:`, error);
      return null;
    }
  }

  /**
   * Generic set method with metrics tracking
   * @param key - Cache key
   * @param value - Value to cache
   * @param ttl - TTL in seconds
   */
  static async set<T>(key: string, value: T, ttl: number): Promise<void> {
    try {
      const redis = getRedisClient();

      if (!redis || !redis.isReady || !redis.isOpen) {
        return;
      }

      await redis.setEx(key, ttl, JSON.stringify(value));
      logger.debug(`Cached: ${key} (TTL: ${ttl}s)`);
    } catch (error) {
      logger.error(`Error setting cache key ${key}:`, error);
    }
  }

  /**
   * Delete a cache key
   * @param key - Cache key to delete
   */
  static async delete(key: string): Promise<void> {
    try {
      const redis = getRedisClient();

      if (!redis || !redis.isReady || !redis.isOpen) {
        return;
      }

      await redis.del(key);
      this.evictions++;
      logger.debug(`Deleted cache key: ${key}`);
    } catch (error) {
      logger.error(`Error deleting cache key ${key}:`, error);
    }
  }

  /**
   * Mutex lock to prevent cache stampede
   * @param key - Lock key
   * @param fn - Function to execute under lock
   * @returns Promise resolving to function result
   */
  private static async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const lockKey = `lock:${key}`;

    // Check if already fetching
    if (this.locks.has(lockKey)) {
      logger.debug(`Waiting for existing fetch: ${lockKey}`);
      return this.locks.get(lockKey) as Promise<T>;
    }

    // Create lock and execute
    const promise = fn().finally(() => {
      this.locks.delete(lockKey);
      logger.debug(`Released lock: ${lockKey}`);
    });

    this.locks.set(lockKey, promise);
    logger.debug(`Acquired lock: ${lockKey}`);
    return promise;
  }

  /**
   * Fetch data and cache it with SWR metadata
   * @param key - Cache key
   * @param fetcher - Function to fetch fresh data
   * @param ttlSeconds - TTL in seconds
   * @returns Fresh data
   */
  private static async fetchAndCache<T>(
    key: string,
    fetcher: () => Promise<T>,
    ttlSeconds: number
  ): Promise<T> {
    const data = await fetcher();
    const now = Date.now();

    const cachedItem: CachedItem<T> = {
      data,
      cachedAt: now,
      softTTL: now + (ttlSeconds * 1000 * 0.5), // 50% of TTL
      hardTTL: now + (ttlSeconds * 1000), // 100% of TTL
    };

    await this.set(key, cachedItem, ttlSeconds);
    return data;
  }

  /**
   * Refresh cache in background (fire-and-forget)
   * @param key - Cache key
   * @param fetcher - Function to fetch fresh data
   * @param ttlSeconds - TTL in seconds
   */
  private static refreshInBackground<T>(
    key: string,
    fetcher: () => Promise<T>,
    ttlSeconds: number
  ): void {
    this.backgroundRefreshes++;
    logger.debug(`Starting background refresh: ${key}`);

    // Fire-and-forget: don't await
    this.withLock(key, () => this.fetchAndCache(key, fetcher, ttlSeconds))
      .catch((error) => {
        logger.error(`Background refresh failed for ${key}:`, error);
      });
  }

  /**
   * Get cached data with Stale-While-Revalidate pattern
   * @param key - Cache key
   * @param fetcher - Function to fetch fresh data
   * @param ttlSeconds - TTL in seconds
   * @returns Cached or fresh data
   */
  static async getCachedWithSWR<T>(
    key: string,
    fetcher: () => Promise<T>,
    ttlSeconds: number
  ): Promise<T> {
    const cached = await this.get<CachedItem<T>>(key);
    const now = Date.now();

    if (cached) {
      // Still fresh - return immediately
      if (now < cached.softTTL) {
        return cached.data;
      }

      // Stale but valid - return and refresh in background
      if (now < cached.hardTTL) {
        this.staleFetches++;
        logger.debug(`Serving stale data for ${key}, refreshing in background`);
        this.refreshInBackground(key, fetcher, ttlSeconds);
        return cached.data;
      }
    }

    // Expired or missing - fetch synchronously with stampede protection
    return this.withLock(key, () => this.fetchAndCache(key, fetcher, ttlSeconds));
  }

  /**
   * Get cached link by slug
   * @param slug - Link slug to retrieve
   * @returns Cached link data or null if not found
   */
  static async getCachedLink(slug: string): Promise<Record<string, unknown> | null> {
    try {
      const redis = getRedisClient();

      // If Redis is not available, return null immediately
      if (!redis) {
        return null;
      }

      // Check if Redis is ready and open before attempting to use it
      if (!redis.isReady || !redis.isOpen) {
        logger.debug(`Redis not available (ready: ${redis.isReady}, open: ${redis.isOpen}), skipping cache for slug: ${slug}`);
        return null;
      }

      const cacheKey = `${CACHE_PREFIX.LINK_SLUG}${slug}`;

      const startTime = Date.now();
      const cached = await redis.get(cacheKey);
      const latency = Date.now() - startTime;

      if (cached && typeof cached === 'string') {
        this.cacheHits++;
        logger.debug(`Cache HIT for slug: ${slug} (${latency}ms)`);
        return JSON.parse(cached);
      }

      this.cacheMisses++;
      logger.debug(`Cache MISS for slug: ${slug} (${latency}ms)`);
      return null;
    } catch (error) {
      this.cacheMisses++;
      logger.error('Error getting cached link:', error);
      return null; // Fail gracefully, don't break the redirect
    }
  }

  /**
   * Cache link data with automatic expiration
   * @param slug - Link slug
   * @param link - Link document to cache
   * @param ttl - Optional custom TTL in seconds (default: 1 hour)
   */
  static async setCachedLink(slug: string, link: Record<string, unknown>, ttl?: number): Promise<void> {
    try {
      const redis = getRedisClient();

      // If Redis is not available, skip caching silently
      if (!redis) {
        return;
      }

      // Check if Redis is ready and open before attempting to use it
      if (!redis.isReady || !redis.isOpen) {
        logger.debug(`Redis not available (ready: ${redis.isReady}, open: ${redis.isOpen}), skipping cache set for slug: ${slug}`);
        return;
      }

      const cacheKey = `${CACHE_PREFIX.LINK_SLUG}${slug}`;

      // Serialize link data (exclude sensitive fields)
      const cacheData = {
        _id: link._id,
        slug: link.slug,
        originalUrl: link.originalUrl,
        shortUrl: link.shortUrl,
        userId: link.userId,
        domain: link.domain,
        title: link.title,
        description: link.description,
        metadata: link.metadata,
        expiresAt: link.expiresAt,
        maxClicks: link.maxClicks,
        clicks: link.clicks,
        isActive: link.isActive,
        hasPassword: !!link.password, // Don't cache actual password
      };

      const cacheTTL = ttl || CACHE_TTL.LINK;

      await redis.setEx(cacheKey, cacheTTL, JSON.stringify(cacheData));

      logger.debug(`Cached link: ${slug} (TTL: ${cacheTTL}s)`);

      // Track hot links (links with many cache hits)
      await this.trackHotLink(slug);
    } catch (error) {
      logger.error('Error caching link:', error);
      // Don't throw - caching failure shouldn't break the app
    }
  }

  /**
   * Invalidate cached link (when link is updated or deleted)
   * @param slug - Link slug to invalidate
   */
  static async invalidateLinkCache(slug: string): Promise<void> {
    try {
      const redis = getRedisClient();

      // If Redis is not available, skip invalidation silently
      if (!redis) {
        return;
      }

      const cacheKey = `${CACHE_PREFIX.LINK_SLUG}${slug}`;

      const deleted = await redis.del(cacheKey);
      if (deleted > 0) {
        this.evictions++;
      }
      logger.debug(`Invalidated cache for slug: ${slug}`);

      // Remove from hot links tracking
      await redis.zRem(CACHE_PREFIX.HOT_LINKS, slug);
    } catch (error) {
      logger.error('Error invalidating cache:', error);
    }
  }

  /**
   * Invalidate all cached links for a user
   * @param userId - User ID
   */
  static async invalidateUserLinksCache(userId: string): Promise<void> {
    try {
      const redis = getRedisClient();

      // If Redis is not available, skip invalidation silently
      if (!redis) {
        return;
      }

      const cacheKey = `${CACHE_PREFIX.USER_LINKS}${userId}`;

      await redis.del(cacheKey);
      logger.debug(`Invalidated user links cache for user: ${userId}`);
    } catch (error) {
      logger.error('Error invalidating user links cache:', error);
    }
  }

  /**
   * Track hot links (frequently accessed links)
   * Uses Redis sorted set to track access frequency
   * @param slug - Link slug
   */
  static async trackHotLink(slug: string): Promise<void> {
    try {
      const redis = getRedisClient();

      // If Redis is not available, skip tracking silently
      if (!redis) {
        return;
      }

      // Increment score in sorted set (score = access count)
      await redis.zIncrBy(CACHE_PREFIX.HOT_LINKS, 1, slug);

      // Keep only top 10000 hot links
      const count = await redis.zCard(CACHE_PREFIX.HOT_LINKS);
      if (count > 10000) {
        // Remove lowest scoring entries
        await redis.zRemRangeByRank(CACHE_PREFIX.HOT_LINKS, 0, count - 10001);
      }
    } catch (error) {
      logger.error('Error tracking hot link:', error);
    }
  }

  /**
   * Get top hot links
   * @param limit - Number of top links to retrieve (default: 100)
   * @returns Array of {slug, score} objects
   */
  static async getHotLinks(limit: number = 100): Promise<Array<{ slug: string; score: number }>> {
    try {
      const redis = getRedisClient();

      // If Redis is not available, return empty array
      if (!redis) {
        return [];
      }

      // Get top N links with highest scores
      const results = await redis.zRangeWithScores(
        CACHE_PREFIX.HOT_LINKS,
        -limit,
        -1,
        { REV: true }
      );

      return results.map((item) => ({
        slug: item.value,
        score: item.score,
      }));
    } catch (error) {
      logger.error('Error getting hot links:', error);
      return [];
    }
  }

  /**
   * Cache analytics data temporarily
   * @param key - Cache key
   * @param data - Data to cache
   * @param ttl - TTL in seconds (default: 5 minutes)
   */
  static async cacheAnalytics(key: string, data: Record<string, unknown>, ttl?: number): Promise<void> {
    try {
      const redis = getRedisClient();

      // If Redis is not available, skip caching silently
      if (!redis) {
        return;
      }

      const cacheKey = `${CACHE_PREFIX.ANALYTICS}${key}`;
      const cacheTTL = ttl || CACHE_TTL.ANALYTICS;

      await redis.setEx(cacheKey, cacheTTL, JSON.stringify(data));
      logger.debug(`Cached analytics: ${key} (TTL: ${cacheTTL}s)`);
    } catch (error) {
      logger.error('Error caching analytics:', error);
    }
  }

  /**
   * Get cached analytics data
   * @param key - Cache key
   * @returns Cached data or null
   */
  static async getCachedAnalytics(key: string): Promise<Record<string, unknown> | null> {
    try {
      const redis = getRedisClient();

      // If Redis is not available, return null
      if (!redis) {
        return null;
      }

      const cacheKey = `${CACHE_PREFIX.ANALYTICS}${key}`;

      const cached = await redis.get(cacheKey);
      if (cached && typeof cached === 'string') {
        return JSON.parse(cached);
      }

      return null;
    } catch (error) {
      logger.error('Error getting cached analytics:', error);
      return null;
    }
  }

  /**
   * Clear all cache entries (use with caution)
   */
  static async clearAllCache(): Promise<void> {
    try {
      const redis = getRedisClient();

      // If Redis is not available, skip silently
      if (!redis) {
        logger.debug('Redis not available, skipping cache clear');
        return;
      }

      // Get all keys matching our prefixes
      const linkKeys = await redis.keys(`${CACHE_PREFIX.LINK}*`);
      const analyticsKeys = await redis.keys(`${CACHE_PREFIX.ANALYTICS}*`);
      const userKeys = await redis.keys(`${CACHE_PREFIX.USER_LINKS}*`);

      const allKeys = [...linkKeys, ...analyticsKeys, ...userKeys];

      if (allKeys.length > 0) {
        await redis.del(allKeys);
        this.evictions += allKeys.length;
        logger.info(`Cleared ${allKeys.length} cache entries`);
      }
    } catch (error) {
      logger.error('Error clearing cache:', error);
    }
  }

  /**
   * Get cache metrics
   * @returns Cache metrics object with hit ratio and counts
   */
  static getMetrics(): {
    hits: number;
    misses: number;
    hitRatio: number;
    evictions: number;
    staleFetches: number;
    backgroundRefreshes: number;
    activeLocks: number;
  } {
    const total = this.cacheHits + this.cacheMisses;
    const hitRatio = total > 0 ? this.cacheHits / total : 0;

    return {
      hits: this.cacheHits,
      misses: this.cacheMisses,
      hitRatio: parseFloat(hitRatio.toFixed(4)),
      evictions: this.evictions,
      staleFetches: this.staleFetches,
      backgroundRefreshes: this.backgroundRefreshes,
      activeLocks: this.locks.size,
    };
  }

  /**
   * Reset cache metrics (useful for testing)
   */
  static resetMetrics(): void {
    this.cacheHits = 0;
    this.cacheMisses = 0;
    this.evictions = 0;
    this.staleFetches = 0;
    this.backgroundRefreshes = 0;
    logger.info('Cache metrics reset');
  }

  /**
   * Get cache statistics
   * @returns Cache statistics object
   */
  static async getCacheStats(): Promise<{
    totalKeys: number;
    linkKeys: number;
    analyticsKeys: number;
    hotLinksCount: number;
  }> {
    try {
      const redis = getRedisClient();

      // If Redis is not available, return zeros
      if (!redis) {
        return {
          totalKeys: 0,
          linkKeys: 0,
          analyticsKeys: 0,
          hotLinksCount: 0,
        };
      }

      const linkKeys = await redis.keys(`${CACHE_PREFIX.LINK}*`);
      const analyticsKeys = await redis.keys(`${CACHE_PREFIX.ANALYTICS}*`);
      const hotLinksCount = await redis.zCard(CACHE_PREFIX.HOT_LINKS);

      return {
        totalKeys: linkKeys.length + analyticsKeys.length,
        linkKeys: linkKeys.length,
        analyticsKeys: analyticsKeys.length,
        hotLinksCount,
      };
    } catch (error) {
      logger.error('Error getting cache stats:', error);
      return {
        totalKeys: 0,
        linkKeys: 0,
        analyticsKeys: 0,
        hotLinksCount: 0,
      };
    }
  }

  /**
   * Increment link click count in cache (optimistic update)
   * @param slug - Link slug
   */
  static async incrementCachedClicks(slug: string): Promise<void> {
    try {
      const redis = getRedisClient();

      // If Redis is not available, skip increment silently
      if (!redis) {
        return;
      }

      const cacheKey = `${CACHE_PREFIX.LINK_SLUG}${slug}`;

      const cached = await redis.get(cacheKey);
      if (cached && typeof cached === 'string') {
        const linkData = JSON.parse(cached);
        linkData.clicks += 1;

        // Update cache with incremented clicks (keep original TTL)
        const ttl = await redis.ttl(cacheKey);
        if (ttl > 0) {
          await redis.setEx(cacheKey, ttl, JSON.stringify(linkData));
        }
      }
    } catch (error) {
      logger.error('Error incrementing cached clicks:', error);
    }
  }

  /**
   * Get hot links analytics
   * @returns Hot links analytics with count, top links, and memory usage
   */
  static async getHotLinksAnalytics(): Promise<{
    totalHotLinks: number;
    topLinks: Array<{ slug: string; score: number }>;
    cacheMemoryUsage: number;
  }> {
    try {
      const redis = getRedisClient();

      if (!redis || !redis.isReady || !redis.isOpen) {
        return {
          totalHotLinks: 0,
          topLinks: [],
          cacheMemoryUsage: 0,
        };
      }

      // Get total hot links count
      const totalHotLinks = await redis.zCard(CACHE_PREFIX.HOT_LINKS);

      // Get top 10 hot links with scores
      const topLinksData = await redis.zRangeWithScores(
        CACHE_PREFIX.HOT_LINKS,
        -10,
        -1,
        { REV: true }
      );

      const topLinks = topLinksData.map((item) => ({
        slug: item.value,
        score: item.score,
      }));

      // Get memory info
      const memoryInfo = await redis.info('memory');
      const memoryMatch = memoryInfo.match(/used_memory:(\d+)/);
      const cacheMemoryUsage = memoryMatch ? parseFloat(memoryMatch[1]) : 0;

      logger.debug(`Hot links analytics: ${totalHotLinks} total, top score: ${topLinks[0]?.score || 0}`);

      return {
        totalHotLinks,
        topLinks,
        cacheMemoryUsage,
      };
    } catch (error) {
      logger.error('Error getting hot links analytics:', error);
      return {
        totalHotLinks: 0,
        topLinks: [],
        cacheMemoryUsage: 0,
      };
    }
  }
}

export default CacheService;
