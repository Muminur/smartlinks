import express from 'express';
import request from 'supertest';
import type { Options, RateLimitRequestHandler, Store } from 'express-rate-limit';
import { createCounterRedis } from '../../helpers/counterRedis.helper';

type Limiters = typeof import('../../../src/middleware/rateLimiter');

interface Backend {
  limiters: Limiters;
  rateLimit: (options: Partial<Options>) => RateLimitRequestHandler;
  logger: Record<'info' | 'warn' | 'error' | 'debug', jest.Mock>;
  /** Gives this backend a Redis, or takes its Redis away */
  connect: (client: unknown) => void;
}

/**
 * A backend process of its own: its modules, and with them its counters in memory, are
 * not shared with another backend. Mocks are reset before every test, so start it in the test.
 */
const startBackend = (client?: unknown): Backend => {
  let backend!: Backend;
  jest.isolateModules(() => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const redis = require('../../../src/config/redis');
    const { logger } = require('../../../src/utils/logger');
    const limiters = require('../../../src/middleware/rateLimiter');
    const { rateLimit } = require('express-rate-limit');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const connect = (next: unknown) => (redis.getRedisClient as jest.Mock).mockReturnValue(next);
    connect(client);
    // What the modules said while they were loaded is not what a test asks about
    for (const log of Object.values(logger)) (log as jest.Mock).mockClear();
    backend = { limiters, rateLimit, logger, connect };
  });
  return backend;
};

const WINDOW = 60_000;
const CLIENT = '203.0.113.9';
const KEY = /^ratelimit:test:[0-9a-f]{32}$/;

const storeOf = (backend: Backend, name = 'test'): Required<Pick<Store, 'get'>> & Store => {
  const store = backend.limiters.createRateLimitStore(name);
  store.init?.({ windowMs: WINDOW } as Options);
  return store as Required<Pick<Store, 'get'>> & Store;
};

describe('rate limit store', () => {
  /** Starts backends, then stops the clock: mongoose objects to being loaded under fake timers */
  const start = (client?: unknown, count = 1): Backend[] => {
    const backends = Array.from({ length: count }, () => startBackend(client));
    jest.useFakeTimers({ now: new Date('2026-06-01T12:00:00.000Z') });
    return backends;
  };
  afterEach(() => {
    jest.useRealTimers();
  });

  describe('with Redis', () => {
    it('counts in Redis, in one round trip, under a key that does not name the client', async () => {
      const redis = createCounterRedis();
      const store = storeOf(start(redis)[0]);

      expect(await store.increment(CLIENT)).toEqual({
        totalHits: 1,
        resetTime: new Date(Date.now() + WINDOW),
      });
      expect(redis.stats.roundTrips).toBe(1);
      expect((await store.increment(CLIENT)).totalHits).toBe(2);
      expect(redis.stats.roundTrips).toBe(2);

      await store.increment(`email:${'a'.repeat(500)}@example.com`);
      expect(redis.keys()).toHaveLength(2);
      for (const key of redis.keys()) {
        expect(key).toMatch(KEY);
        expect(key).not.toContain(CLIENT);
      }
    });

    it('shares a counter and its window between backends', async () => {
      const redis = createCounterRedis();
      const [one, two] = start(redis, 2).map((backend) => storeOf(backend));

      await one.increment(CLIENT);
      jest.advanceTimersByTime(20_000);

      expect(await two.increment(CLIENT)).toEqual({
        totalHits: 2,
        resetTime: new Date(Date.now() + 40_000),
      });
      expect((await one.increment(CLIENT)).totalHits).toBe(3);
      expect((await two.increment('198.51.100.1')).totalHits).toBe(1);
    });

    it('keeps the counters of two limiters apart', async () => {
      const [backend] = start(createCounterRedis());
      const logins = storeOf(backend, 'logins');
      const links = storeOf(backend, 'links');

      await logins.increment(CLIENT);
      await logins.increment(CLIENT);

      expect((await links.increment(CLIENT)).totalHits).toBe(1);
    });

    it('starts a new window when the old one has ended', async () => {
      const redis = createCounterRedis();
      const store = storeOf(start(redis)[0]);
      await store.increment(CLIENT);
      await store.increment(CLIENT);

      jest.advanceTimersByTime(WINDOW);

      expect(redis.keys()).toEqual([]);
      expect(await store.increment(CLIENT)).toEqual({
        totalHits: 1,
        resetTime: new Date(Date.now() + WINDOW),
      });
    });

    it('takes a hit back and keeps the window', async () => {
      const store = storeOf(start(createCounterRedis())[0]);
      const { resetTime } = await store.increment(CLIENT);
      await store.increment(CLIENT);
      await store.increment(CLIENT);
      jest.advanceTimersByTime(1000);

      await store.decrement(CLIENT);

      expect(await store.get(CLIENT)).toEqual({ totalHits: 2, resetTime });
      expect((await store.increment(CLIENT)).totalHits).toBe(3);
    });

    it('takes a hit back after the window without leaving a counter below zero or without an end', async () => {
      const redis = createCounterRedis();
      const store = storeOf(start(redis)[0]);
      await store.increment(CLIENT);
      jest.advanceTimersByTime(WINDOW + 1);

      await store.decrement(CLIENT);

      const [key] = redis.keys();
      expect(redis.peek(key)).toEqual({ value: '0', ttl: WINDOW });
      expect((await store.increment(CLIENT)).totalHits).toBe(1);
    });

    it('forgets a client', async () => {
      const redis = createCounterRedis();
      const store = storeOf(start(redis)[0]);
      await store.increment(CLIENT);
      await store.increment('198.51.100.1');

      await store.resetKey(CLIENT);

      expect(redis.keys()).toHaveLength(1);
      expect(await store.get(CLIENT)).toBeUndefined();
      expect((await store.increment(CLIENT)).totalHits).toBe(1);
      expect((await store.increment('198.51.100.1')).totalHits).toBe(2);
    });

    it('gives an end to a counter that has none', async () => {
      const redis = createCounterRedis();
      const store = storeOf(start(redis)[0]);
      await store.increment(CLIENT);
      const [key] = redis.keys();
      redis.seed(key, '7');

      expect(await store.increment(CLIENT)).toEqual({
        totalHits: 8,
        resetTime: new Date(Date.now() + WINDOW),
      });
      expect(redis.peek(key)).toEqual({ value: '8', ttl: WINDOW });
    });

    it('never reports fewer than one hit', async () => {
      const redis = createCounterRedis();
      const store = storeOf(start(redis)[0]);
      await store.increment(CLIENT);
      const [key] = redis.keys();
      redis.seed(key, '-3', WINDOW);

      expect((await store.increment(CLIENT)).totalHits).toBe(1);
      expect((await store.get(CLIENT))?.totalHits).toBe(0);
    });

    it('refuses a second store with the same name, and a name that does not fit a key', () => {
      const [{ limiters }] = start();
      limiters.createRateLimitStore('test');

      expect(() => limiters.createRateLimitStore('test')).toThrow(/"test".*name of its own/);
      for (const name of ['', 'Has Space', 'a:b', 'a*']) {
        expect(() => limiters.createRateLimitStore(name)).toThrow(/name/);
      }
    });
  });

  describe('without Redis', () => {
    it.each([null, undefined])('counts in memory, silently, when there is no Redis (%p)', async (client) => {
      const [backend] = start(client);
      const store = storeOf(backend);

      expect(await store.increment(CLIENT)).toEqual({
        totalHits: 1,
        resetTime: new Date(Date.now() + WINDOW),
      });
      expect((await store.increment(CLIENT)).totalHits).toBe(2);
      await store.decrement(CLIENT);
      expect((await store.get(CLIENT))?.totalHits).toBe(1);
      await store.resetKey(CLIENT);
      expect((await store.increment(CLIENT)).totalHits).toBe(1);

      expect(backend.logger.warn).not.toHaveBeenCalled();
      expect(backend.logger.error).not.toHaveBeenCalled();
    });

    it('does not share the counters in memory between backends', async () => {
      const [one, two] = start(null, 2).map((backend) => storeOf(backend));

      await one.increment(CLIENT);

      expect((await two.increment(CLIENT)).totalHits).toBe(1);
    });

    it('counts in memory when Redis fails, and says so once, on one line, without the client', async () => {
      const redis = createCounterRedis();
      const [backend] = start(redis);
      const store = storeOf(backend);
      const failure = new Error('Socket closed\nunexpectedly');
      failure.stack = `Error: Socket closed\n    at ${CLIENT} (redis.js:1:1)`;
      redis.behaviour.failWith = failure;

      expect(await store.increment(CLIENT)).toEqual({
        totalHits: 1,
        resetTime: new Date(Date.now() + WINDOW),
      });
      expect((await store.increment(CLIENT)).totalHits).toBe(2);
      await expect(store.decrement(CLIENT)).resolves.toBeUndefined();
      expect((await store.get(CLIENT))?.totalHits).toBe(1);
      await expect(store.resetKey(CLIENT)).resolves.toBeUndefined();

      expect(backend.logger.error).not.toHaveBeenCalled();
      expect(backend.logger.warn).toHaveBeenCalledTimes(1);
      const [message, ...rest] = backend.logger.warn.mock.calls[0];
      expect(rest).toEqual([]);
      expect(message).toMatch(/^Rate limits are counted in memory .*Socket closed unexpectedly$/);
      expect(message).not.toMatch(/\n|redis\.js|203\.0\.113|[0-9a-f]{32}/);
    });

    it('does not make a request wait for a Redis that does not answer', async () => {
      const redis = createCounterRedis();
      const [backend] = start(redis);
      const store = storeOf(backend);
      redis.behaviour.hang = true;

      const counted = store.increment(CLIENT);
      await jest.advanceTimersByTimeAsync(500);

      expect((await counted).totalHits).toBe(1);
      expect(backend.logger.warn).toHaveBeenCalledTimes(1);
    });

    it('leaves a Redis that failed alone for ten seconds, then counts there again', async () => {
      const redis = createCounterRedis();
      const [backend] = start(redis);
      const store = storeOf(backend);
      redis.behaviour.failWith = new Error('LOADING Redis is loading the dataset in memory');
      await store.increment(CLIENT);
      redis.behaviour.failWith = undefined;
      const { roundTrips } = redis.stats;

      jest.advanceTimersByTime(9_999);
      expect((await store.increment(CLIENT)).totalHits).toBe(2);
      expect(redis.stats.roundTrips).toBe(roundTrips);

      jest.advanceTimersByTime(1);
      expect((await store.increment(CLIENT)).totalHits).toBe(1);
      expect(redis.stats.roundTrips).toBe(roundTrips + 1);
      expect(redis.keys()).toEqual([expect.stringMatching(KEY)]);
      expect(backend.logger.warn).toHaveBeenCalledTimes(1);
    });

    it('moves to memory when Redis goes away, and back when it returns', async () => {
      const redis = createCounterRedis();
      const [backend] = start(redis);
      const store = storeOf(backend);
      await store.increment(CLIENT);
      await store.increment(CLIENT);

      backend.connect(null);
      expect((await store.increment(CLIENT)).totalHits).toBe(1);

      backend.connect(redis);
      expect((await store.increment(CLIENT)).totalHits).toBe(3);
      expect(backend.logger.warn).not.toHaveBeenCalled();
    });

    it('counts in memory with a client that lacks the commands', async () => {
      const [backend] = start({ isReady: true, isOpen: true });
      const store = storeOf(backend);

      expect((await store.increment(CLIENT)).totalHits).toBe(1);
      expect((await store.increment(CLIENT)).totalHits).toBe(2);
      expect(backend.logger.warn).toHaveBeenCalledTimes(1);
    });
  });
});

describe('limiters on the shared store', () => {
  const appOf = (limiter: RateLimitRequestHandler) =>
    express()
      .use(express.json())
      .use(limiter)
      .use((req, res) => {
        res.status(Number(req.query.status ?? 200)).json({});
      });

  const limited = (backend: Backend, options: Partial<Options> = {}) =>
    appOf(
      backend.rateLimit({
        windowMs: WINDOW,
        limit: 3,
        standardHeaders: true,
        legacyHeaders: false,
        store: backend.limiters.createRateLimitStore('test'),
        ...options,
      })
    );

  let complaints: jest.SpyInstance[];
  beforeEach(() => {
    // express-rate-limit reports a store that it does not trust on the console
    complaints = [jest.spyOn(console, 'error'), jest.spyOn(console, 'warn')].map((spy) =>
      spy.mockImplementation(() => undefined)
    );
  });
  afterEach(() => {
    for (const complaint of complaints) expect(complaint).not.toHaveBeenCalled();
  });

  it('enforce one limit over two backends', async () => {
    const redis = createCounterRedis();
    const one = limited(startBackend(redis));
    const two = limited(startBackend(redis));

    await request(one).get('/').expect(200).expect('RateLimit-Remaining', '2');
    await request(two).get('/').expect(200).expect('RateLimit-Remaining', '1');
    await request(one).get('/').expect(200).expect('RateLimit-Remaining', '0');

    const refused = await request(two).get('/').expect(429);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(refused.headers['retry-after'])).toBeLessThanOrEqual(WINDOW / 1000);
    await request(one).get('/').expect(429);
  });

  it('count only the failed requests over two backends when asked to', async () => {
    const redis = createCounterRedis();
    const options = { limit: 2, skipSuccessfulRequests: true };
    const one = limited(startBackend(redis), options);
    const two = limited(startBackend(redis), options);

    for (let i = 0; i < 3; i++) {
      await request(one).get('/').expect(200);
      await request(two).get('/').expect(200);
    }
    await request(one).get('/?status=401').expect(401);
    await request(two).get('/?status=401').expect(401);

    await request(one).get('/').expect(429);
    await request(two).get('/?status=401').expect(429);
  });

  it('keep answering, from memory, when Redis fails in the middle', async () => {
    const redis = createCounterRedis();
    const backend = startBackend(redis);
    const app = limited(backend);
    await request(app).get('/').expect(200).expect('RateLimit-Remaining', '2');

    redis.behaviour.failWith = new Error('Socket closed unexpectedly');

    await request(app).get('/').expect(200).expect('RateLimit-Remaining', '2');
    await request(app).get('/').expect(200);
    await request(app).get('/').expect(200);
    await request(app).get('/').expect(429);
    expect(backend.logger.warn).toHaveBeenCalledTimes(1);
  });

  it('each count in Redis under a name of their own', async () => {
    const redis = createCounterRedis();
    const { limiters } = startBackend(redis);
    const all = Object.entries(limiters).filter(
      (entry): entry is [string, RateLimitRequestHandler] =>
        typeof entry[1] === 'function' && 'resetKey' in entry[1]
    );
    // This one skips every request, so it never counts
    const counting = all.filter(([name]) => name !== 'noOpLimiter');
    expect(counting.length).toBeGreaterThanOrEqual(12);

    for (const [, limiter] of counting) {
      await request(appOf(limiter)).post('/').send({ email: 'someone@example.com' }).expect(200);
    }

    const names = redis.keys().map((key) => key.split(':').slice(0, 2).join(':'));
    expect(names.every((name) => /^ratelimit:[a-z0-9-]+$/.test(name))).toBe(true);
    expect(new Set(names).size).toBe(counting.length);
    expect(redis.keys().join()).not.toMatch(/someone|example\.com|127\.0\.0\.1/);
  });
});
