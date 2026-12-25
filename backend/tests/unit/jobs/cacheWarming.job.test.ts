import express from 'express';
import mongoose, { Types } from 'mongoose';
import cron from 'node-cron';
import request from 'supertest';
import * as redis from '../../../src/config/redis';
import {
  scheduleCacheWarming,
  stopCacheWarming,
  warmCacheOnStartup,
} from '../../../src/jobs/cacheWarming.job';
import { trackClick } from '../../../src/middleware/clickTracking.middleware';
import Link from '../../../src/models/link.model';
import User from '../../../src/models/user.model';
import redirectRoutes from '../../../src/routes/redirect.routes';
import { CacheService } from '../../../src/services/cache.service';

jest.mock('node-cron', () => ({ __esModule: true, default: { schedule: jest.fn() } }));
// Recording the click writes to the database after the redirect has been sent
jest.mock('../../../src/middleware/clickTracking.middleware', () => ({
  ...jest.requireActual('../../../src/middleware/clickTracking.middleware'),
  trackClick: jest.fn(),
}));

const schedule = cron.schedule as unknown as jest.Mock;

/** Stand-in for the Mongoose query chain ending in lean() */
const mockLinks = (lean: () => Promise<unknown[]>): jest.SpyInstance => {
  const query: Record<string, unknown> = { lean };
  for (const method of ['sort', 'limit', 'select', 'maxTimeMS']) {
    query[method] = () => query;
  }
  return jest.spyOn(Link, 'find').mockReturnValue(query as never);
};

/** Stand-in for the lookup of banned owners */
const mockBannedOwners = (lean: () => Promise<unknown[]>): jest.SpyInstance => {
  const query: Record<string, unknown> = { lean };
  for (const method of ['select', 'maxTimeMS']) {
    query[method] = () => query;
  }
  return jest.spyOn(User, 'find').mockReturnValue(query as never);
};

const linkOf = (slug: string, userId?: Types.ObjectId) => ({
  _id: new Types.ObjectId(),
  slug,
  originalUrl: `https://example.com/${slug}`,
  shortUrl: `http://localhost:5000/${slug}`,
  domain: 'localhost:5000',
  isActive: true,
  clicks: 5,
  ...(userId && { userId }),
});

describe('Cache warming job', () => {
  const originalEnv = process.env.NODE_ENV;
  let cache: jest.SpyInstance;

  beforeEach(() => {
    (redis.isRedisAvailable as jest.Mock).mockReturnValue(true);
    cache = jest.spyOn(CacheService, 'setCachedLink').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    process.env.NODE_ENV = originalEnv;
    jest.useRealTimers();
    await stopCacheWarming();
  });

  describe('warmCacheOnStartup', () => {
    it('does nothing without Redis', async () => {
      (redis.isRedisAvailable as jest.Mock).mockReturnValue(false);
      const find = mockLinks(async () => [{ slug: 'a' }]);

      await expect(warmCacheOnStartup()).resolves.toBeUndefined();

      expect(find).not.toHaveBeenCalled();
      expect(cache).not.toHaveBeenCalled();
    });

    it('never throws, and recovers after a failure', async () => {
      mockLinks(() => Promise.reject(new Error('database unavailable')));
      await expect(warmCacheOnStartup()).resolves.toBeUndefined();

      mockLinks(async () => [{ slug: 'a' }]);
      cache.mockRejectedValueOnce(new Error('redis unavailable'));
      await expect(warmCacheOnStartup()).resolves.toBeUndefined();

      cache.mockClear();
      await warmCacheOnStartup();
      expect(cache).toHaveBeenCalledTimes(1);
    });

    it('stops when Redis goes away half-way', async () => {
      mockLinks(async () => Array.from({ length: 30 }, (_, i) => ({ slug: `slug-${i}` })));
      cache.mockImplementation(async () => {
        (redis.isRedisAvailable as jest.Mock).mockReturnValue(false);
      });

      await warmCacheOnStartup();

      expect(cache).toHaveBeenCalledTimes(10);
    });

    it('does not hold up startup when the database is slow', async () => {
      jest.useFakeTimers();
      let finishQuery: (links: unknown[]) => void = () => undefined;
      const find = mockLinks(() => new Promise((resolve) => (finishQuery = resolve)));

      const startup = warmCacheOnStartup();
      await jest.advanceTimersByTimeAsync(5000);
      await expect(startup).resolves.toBeUndefined();
      expect(cache).not.toHaveBeenCalled();

      // The first run is still busy: a second one must not pile up behind it
      await warmCacheOnStartup();
      expect(find).toHaveBeenCalledTimes(1);

      finishQuery([{ slug: 'late' }]);
      await jest.advanceTimersByTimeAsync(0);
      expect(cache).toHaveBeenCalledTimes(1);
    });
  });

  describe('owners', () => {
    const [good, banned] = [new Types.ObjectId(), new Types.ObjectId()];

    it('are looked up in one query, and links of banned ones are not cached', async () => {
      mockLinks(async () => [
        ...Array.from({ length: 25 }, (_, i) => linkOf(`good-${i}`, good)),
        linkOf('banned', banned),
        linkOf('anonymous'),
      ]);
      const findOwners = mockBannedOwners(async () => [{ _id: banned }]);

      await warmCacheOnStartup();

      expect(findOwners).toHaveBeenCalledTimes(1);
      expect(findOwners.mock.calls[0][0]._id.$in.map(String)).toEqual([String(good), String(banned)]);
      const entries = new Map(cache.mock.calls.map(([slug, entry]) => [slug, entry]));
      expect(entries.size).toBe(26);
      expect(entries.has('banned')).toBe(false);
      expect(entries.get('good-0')).toMatchObject({ isOwnerBanned: false });
      expect(entries.get('anonymous')).toMatchObject({ isOwnerBanned: false });
    });

    it('that cannot be looked up keep everything out of the cache', async () => {
      mockLinks(async () => [linkOf('unknown', good)]);
      mockBannedOwners(() => Promise.reject(new Error('database unavailable')));

      await expect(warmCacheOnStartup()).resolves.toBeUndefined();

      expect(cache).not.toHaveBeenCalled();
    });

    it.each([
      ['a user', good],
      ['nobody', undefined],
    ])('let a warmed link of %s be served from the cache without any database call', async (_name, userId) => {
      const link = linkOf('warmed', userId);
      const store = new Map<string, string>();
      (redis.getRedisClient as jest.Mock).mockReturnValue({
        isReady: true,
        isOpen: true,
        get: async (key: string) => store.get(key) ?? null,
        setEx: async (key: string, _ttl: number, value: string) => void store.set(key, value),
        incr: async () => 1,
        expire: async () => 1,
        zIncrBy: async () => 1,
        zCard: async () => 0,
      });
      cache.mockRestore();
      mockLinks(async () => [link]);
      mockBannedOwners(async () => []);
      await warmCacheOnStartup();
      expect(store.size).toBe(1);

      jest.restoreAllMocks();
      const databaseCalls = [
        jest.spyOn(mongoose.Query.prototype, 'exec').mockResolvedValue(null),
        jest.spyOn(mongoose.Aggregate.prototype, 'exec').mockResolvedValue([]),
      ];
      const res = await request(express().use(redirectRoutes))
        .get('/warmed')
        .set('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0')
        .expect(301);

      expect(res.headers.location).toBe(link.originalUrl);
      for (const call of databaseCalls) expect(call).not.toHaveBeenCalled();
      expect(trackClick).toHaveBeenCalledWith(
        expect.anything(),
        String(link._id),
        userId ? String(userId) : '',
        'warmed'
      );
    });
  });

  describe('scheduleCacheWarming', () => {
    it('does not schedule anything in tests', () => {
      scheduleCacheWarming();
      expect(schedule).not.toHaveBeenCalled();
    });

    it('schedules once, without keeping the process alive, and can be stopped', async () => {
      process.env.NODE_ENV = 'development';
      const destroy = jest.fn();
      schedule.mockReturnValue({ destroy });

      scheduleCacheWarming();
      scheduleCacheWarming();
      expect(schedule).toHaveBeenCalledTimes(1);
      expect(schedule.mock.calls[0][2]).toMatchObject({ unref: true, noOverlap: true });

      await stopCacheWarming();
      expect(destroy).toHaveBeenCalledTimes(1);
    });

    it('never throws', () => {
      process.env.NODE_ENV = 'development';
      schedule.mockImplementation(() => {
        throw new Error('invalid schedule');
      });
      expect(() => scheduleCacheWarming()).not.toThrow();
    });
  });
});
