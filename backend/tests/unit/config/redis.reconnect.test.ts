import type { Options } from 'express-rate-limit';
import * as redisConfig from '../../../src/config/redis';
import { createRateLimitStore } from '../../../src/middleware/rateLimiter';
import { CacheService } from '../../../src/services/cache.service';
import { logger } from '../../../src/utils/logger';
import { RedisStandIn, startRedisStandIn } from '../../helpers/redisStandIn.helper';

/**
 * A Redis that goes away and comes back, with the real client against a stand-in for the
 * server. The pauses between the client's attempts are recorded and cut short, so that an
 * outage of minutes takes milliseconds here.
 */

// tests/setup.ts replaces this module globally; the real one is under test here.
const actual = jest.requireActual<typeof import('../../../src/config/redis')>(
  '../../../src/config/redis'
);
// The object the client reads its pauses from, not a copy of it
// eslint-disable-next-line @typescript-eslint/no-require-imports
const timersPromises = require('node:timers/promises') as typeof import('node:timers/promises');

const LEVELS = ['debug', 'info', 'warn', 'error'] as const;
const INVALIDATION_CHANNEL = 'cache:invalidation';

const realDelay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const until = async (condition: () => boolean, what: string, timeoutMs = 3000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting until ${what}`);
    }
    await realDelay(5);
  }
};

describe('Redis that goes away and comes back', () => {
  const saved = { url: process.env.REDIS_URL, enabled: process.env.REDIS_ENABLED };
  let server: RedisStandIn;
  /** The pauses the client asked for between its attempts, in ms */
  let pauses: number[];

  const lines = (level: (typeof LEVELS)[number]): string[] =>
    (logger[level] as unknown as jest.Mock).mock.calls.map((call) => call.join(' '));
  const allLines = (): string[] => LEVELS.flatMap((level) => lines(level));
  const forgetLines = (): void => LEVELS.forEach((level) => (logger[level] as unknown as jest.Mock).mockClear());

  const goesAway = async (): Promise<void> => {
    await server.stop();
    await until(() => !actual.isRedisAvailable(), 'the client notices');
  };
  const comesBack = async (): Promise<void> => {
    await server.start();
    await until(() => actual.isRedisAvailable(), 'the client is connected again');
  };

  beforeEach(async () => {
    server = await startRedisStandIn();
    process.env.REDIS_ENABLED = 'true';
    process.env.REDIS_URL = `redis://127.0.0.1:${server.port}`;
    pauses = [];
    // Jest puts the original back before the next test and when this file ends
    jest.spyOn(timersPromises, 'setTimeout').mockImplementation((async (ms?: number) => {
      pauses.push(ms ?? 0);
      await realDelay(5);
    }) as unknown as typeof timersPromises.setTimeout);
    (redisConfig.getRedisClient as jest.Mock).mockImplementation(() => actual.getRedisClient());
  });

  afterEach(async () => {
    await CacheService.disconnectPubSub();
    await actual.disconnectRedis();
    await server.stop();
    process.env.REDIS_URL = saved.url;
    process.env.REDIS_ENABLED = saved.enabled;
  });

  describe('the connection', () => {
    it('is there after the start, which one line says', async () => {
      const client = await actual.connectRedis();

      expect(client).not.toBeNull();
      expect(actual.getRedisClient()).toBe(client);
      expect(actual.isRedisAvailable()).toBe(true);
      expect(await client?.ping()).toBe('PONG');
      expect(allLines()).toEqual([
        expect.stringMatching(new RegExp(`^Redis connected at 127\\.0\\.0\\.1:${server.port}/0`)),
      ]);
      expect(lines('info')).toHaveLength(1);
    });

    it('is not opened a second time', async () => {
      const first = await actual.connectRedis();
      const second = await actual.connectRedis();

      expect(second).toBe(first);
      await realDelay(50);
      expect(server.counts.connections).toBe(1);
    });

    it('is given up for as long as Redis is away, and used again when it is back', async () => {
      const client = await actual.connectRedis();
      await client?.set('greeting', 'hello');
      forgetLines();

      await goesAway();

      expect(actual.getRedisClient()).toBeNull();
      // Many more attempts than a server needs to restart
      await until(() => pauses.length >= 15, 'the client has tried 15 times');
      expect(allLines()).toEqual([expect.stringMatching(/^Redis connection lost \(.+\)\. /)]);
      expect(lines('warn')).toHaveLength(1);
      expect(actual.getRedisClient()).toBeNull();

      await comesBack();

      expect(actual.getRedisClient()).toBe(client);
      expect(await client?.get('greeting')).toBe('hello');
      expect(allLines()).toHaveLength(2);
      expect(lines('info')).toEqual([expect.stringMatching(/^Redis is back at 127\.0\.0\.1:\d+\/0 after \d+ s/)]);
    });

    it('waits longer after every failed attempt, up to 30 s', async () => {
      await actual.connectRedis();

      await goesAway();
      await until(() => pauses.length >= 12, 'the client has tried 12 times');

      const [first, second, third] = pauses;
      expect(first).toBeLessThanOrEqual(500);
      expect(second).toBeGreaterThan(first);
      expect(third).toBeGreaterThan(second);
      expect(Math.max(...pauses)).toBeLessThanOrEqual(30_000);
      expect(Math.min(...pauses.slice(8))).toBeGreaterThanOrEqual(20_000);
    });

    it('finds its way back at its real pace too', async () => {
      (timersPromises.setTimeout as unknown as jest.SpyInstance).mockRestore();
      const client = await actual.connectRedis();
      forgetLines();

      await goesAway();
      // Long enough for the attempt that follows the loss at once, and for the next one
      await realDelay(700);
      expect(actual.getRedisClient()).toBeNull();
      await server.start();
      await until(() => actual.isRedisAvailable(), 'the client is connected again', 5000);

      expect(actual.getRedisClient()).toBe(client);
      expect(await client?.ping()).toBe('PONG');
      expect(lines('warn')).toHaveLength(1);
      expect(lines('info')).toEqual([expect.stringMatching(/^Redis is back at .+ after [1-5] s/)]);
    }, 15_000);

    it('says so again at the next outage', async () => {
      await actual.connectRedis();
      forgetLines();

      await goesAway();
      await comesBack();
      await goesAway();
      await until(() => pauses.length >= 6, 'the client has tried a few times');
      await comesBack();

      expect(lines('warn')).toEqual([
        expect.stringMatching(/^Redis connection lost/),
        expect.stringMatching(/^Redis connection lost/),
      ]);
      expect(lines('info')).toEqual([
        expect.stringMatching(/^Redis is back/),
        expect.stringMatching(/^Redis is back/),
      ]);
      expect(allLines()).toHaveLength(4);
    });

    it('does not hold up the start when Redis is down, and is made when Redis comes up', async () => {
      await server.stop();

      const client = await actual.connectRedis();

      expect(client).toBeNull();
      // The start waited for one attempt: not for the ones that follow, nor for its time limit
      expect(pauses.length).toBeLessThanOrEqual(1);
      expect(actual.isRedisAvailable()).toBe(false);
      expect(allLines()).toEqual([
        expect.stringMatching(new RegExp(`^Redis is not reachable at 127\\.0\\.0\\.1:${server.port}/0 \\(.+\\)\\. `)),
      ]);
      expect(lines('warn')).toHaveLength(1);
      expect(lines('warn')[0]).not.toContain('no answer within');

      await until(() => pauses.length >= 10, 'the client has tried 10 times');
      expect(allLines()).toHaveLength(1);
      await comesBack();

      expect(await actual.getRedisClient()?.ping()).toBe('PONG');
      expect(allLines()).toHaveLength(2);
      expect(lines('info')).toEqual([expect.stringMatching(/^Redis connected at 127\.0\.0\.1:\d+\/0/)]);
    });

    it('is not tried again after the server has shut it down', async () => {
      await actual.connectRedis();
      await goesAway();
      await until(() => pauses.length >= 3, 'the client has tried a few times');
      forgetLines();

      await actual.disconnectRedis();
      await server.start();
      await realDelay(100);

      expect(server.counts.connections).toBe(1);
      expect(actual.getRedisClient()).toBeNull();
      expect(lines('warn')).toEqual([]);
      expect(lines('error')).toEqual([]);
    });

    it('is closed with the server while Redis is there', async () => {
      await actual.connectRedis();
      forgetLines();

      await actual.disconnectRedis();
      await until(() => server.openConnections() === 0, 'the connection is closed');

      expect(actual.getRedisClient()).toBeNull();
      expect(lines('warn')).toEqual([]);
      await realDelay(50);
      expect(server.counts.connections).toBe(1);
    });
  });

  describe('a server that is told to run without Redis', () => {
    const neverConnects = async (): Promise<void> => {
      expect(await actual.connectRedis()).toBeNull();
      await realDelay(100);

      expect(server.counts.connections).toBe(0);
      expect(pauses).toEqual([]);
      expect(actual.getRedisClient()).toBeNull();
      expect(actual.isRedisAvailable()).toBe(false);
    };

    it.each(['false', 'FALSE', '0'])('makes no attempt to connect with REDIS_ENABLED=%s', async (value) => {
      process.env.REDIS_ENABLED = value;

      await neverConnects();

      expect(lines('warn')).toEqual([]);
      expect(lines('info').join(' ')).toContain('REDIS_ENABLED');
    });

    it('makes no attempt to connect without REDIS_URL', async () => {
      delete process.env.REDIS_URL;

      await neverConnects();

      expect(lines('warn').join(' ')).toContain('REDIS_URL');
    });
  });

  describe('what is kept in Redis', () => {
    it('counts rate limits in memory during the outage and in Redis again afterwards', async () => {
      await actual.connectRedis();
      const store = createRateLimitStore('outage');
      store.init?.({ windowMs: 60_000 } as Options);

      expect((await store.increment('client')).totalHits).toBe(1);
      expect((await store.increment('client')).totalHits).toBe(2);

      await goesAway();
      await until(() => pauses.length >= 6, 'the client has tried a few times');
      expect((await store.increment('client')).totalHits).toBe(1);

      await comesBack();
      expect((await store.increment('client')).totalHits).toBe(3);
      expect(allLines().filter((line) => line.startsWith('Rate limits'))).toEqual([]);
    });

    it('survives the outage with the cache connections for invalidation, which work again afterwards', async () => {
      await actual.connectRedis();
      await CacheService.initPubSub();
      expect(server.openConnections()).toBe(3);
      expect(server.subscriberCount(INVALIDATION_CHANNEL)).toBe(1);
      forgetLines();

      // A connection without a listener for errors would stop the process here
      await goesAway();
      await until(() => pauses.length >= 12, 'the clients have tried a few times');
      expect(lines('warn')).toHaveLength(1);
      expect(lines('error')).toEqual([]);

      await comesBack();
      await until(
        () => server.openConnections() === 3 && server.subscriberCount(INVALIDATION_CHANNEL) === 1,
        'the cache connections are back'
      );

      await actual.getRedisClient()?.set('link:abc123', '{"slug":"abc123"}');
      await CacheService.publishInvalidation({ keys: ['link:abc123'] });
      await until(() => !server.entries.has('link:abc123'), 'the entry is gone');
      expect(server.received).toContain(`PUBLISH ${INVALIDATION_CHANNEL} {"keys":["link:abc123"]}`);
      expect(lines('warn')).toHaveLength(1);
      expect(lines('error')).toEqual([]);
    });

    it('removes a cache entry itself while its connection for invalidation is away', async () => {
      await actual.connectRedis();
      await CacheService.initPubSub();
      await actual.getRedisClient()?.set('link:abc123', '{"slug":"abc123"}');
      const { subscriber } = CacheService as unknown as { subscriber: { destroy: () => void } };
      subscriber.destroy();
      await until(() => server.subscriberCount(INVALIDATION_CHANNEL) === 0, 'nobody listens');

      await CacheService.publishInvalidation({ keys: ['link:abc123'] });

      expect(server.entries.has('link:abc123')).toBe(false);
    });

    it('leaves no cache connection behind when the server shuts down during the outage', async () => {
      await actual.connectRedis();
      await CacheService.initPubSub();
      await goesAway();
      await until(() => pauses.length >= 6, 'the clients have tried a few times');

      await CacheService.disconnectPubSub();
      await actual.disconnectRedis();
      await server.start();
      await realDelay(100);

      expect(server.openConnections()).toBe(0);
      expect(server.counts.connections).toBe(3);
    });
  });
});
