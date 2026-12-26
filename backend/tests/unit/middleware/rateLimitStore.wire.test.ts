import { createClient } from 'redis';
import type { Options, Store } from 'express-rate-limit';
import * as redisConfig from '../../../src/config/redis';
import { createRateLimitStore } from '../../../src/middleware/rateLimiter';
import { logger } from '../../../src/utils/logger';
import { RedisStandIn, startRedisStandIn } from '../../helpers/redisStandIn.helper';

/**
 * The store through the real node-redis client, down to the commands on the wire, against
 * a stand-in for the server.
 */

describe('rate limit store on the wire', () => {
  const WINDOW = 60_000;
  const CLIENT = '203.0.113.9';

  let server: RedisStandIn;
  let client: ReturnType<typeof createClient>;
  let sequence = 0;

  const createStore = (): Required<Pick<Store, 'get'>> & Store => {
    const store = createRateLimitStore(`wire-${++sequence}`);
    store.init?.({ windowMs: WINDOW } as Options);
    return store as Required<Pick<Store, 'get'>> & Store;
  };
  /** The commands since the last call, with the name of the counter replaced by KEY */
  const commands = (): string[] =>
    server.received.splice(0).map((command) => command.replace(/ratelimit:wire-\d+:[0-9a-f]{32}/, 'KEY'));

  beforeAll(async () => {
    server = await startRedisStandIn();
    client = createClient({
      url: `redis://127.0.0.1:${server.port}`,
      disableOfflineQueue: true,
      socket: { reconnectStrategy: false },
    });
    client.on('error', () => undefined);
    await client.connect();
  });
  afterAll(async () => {
    if (client.isOpen) client.destroy();
    await server.stop();
  });
  beforeEach(() => {
    (redisConfig.getRedisClient as jest.Mock).mockReturnValue(client);
    server.received.length = 0;
  });

  it('counts a hit in one transaction that starts the window with the first hit', async () => {
    const store = createStore();
    const before = Date.now();

    const first = await store.increment(CLIENT);

    expect(commands()).toEqual(['MULTI', 'SET KEY 0 PX 60000 NX', 'INCR KEY', 'PTTL KEY', 'EXEC']);
    expect(first.totalHits).toBe(1);
    expect(first.resetTime?.getTime()).toBeGreaterThan(before + WINDOW - 1000);
    expect(first.resetTime?.getTime()).toBeLessThanOrEqual(Date.now() + WINDOW);

    expect((await store.increment(CLIENT)).totalHits).toBe(2);
    expect((await store.increment(CLIENT)).totalHits).toBe(3);
    expect([...server.entries.keys()]).toEqual([expect.stringMatching(/^ratelimit:wire-\d+:[0-9a-f]{32}$/)]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('counts parallel hits one by one', async () => {
    const store = createStore();

    const hits = await Promise.all(Array.from({ length: 25 }, () => store.increment(CLIENT)));

    expect(hits.map(({ totalHits }) => totalHits).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 25 }, (_value, index) => index + 1)
    );
  });

  it('takes a hit back, reads a counter and forgets it', async () => {
    const store = createStore();
    await store.increment(CLIENT);
    await store.increment(CLIENT);
    commands();

    await store.decrement(CLIENT);
    expect(commands()).toEqual(['MULTI', 'SET KEY 1 PX 60000 NX', 'DECR KEY', 'EXEC']);

    const counter = await store.get(CLIENT);
    expect(commands()).toEqual(['MULTI', 'GET KEY', 'PTTL KEY', 'EXEC']);
    expect(counter?.totalHits).toBe(1);
    expect(counter?.resetTime?.getTime()).toBeGreaterThan(Date.now());

    await store.resetKey(CLIENT);
    expect(commands()).toEqual(['DEL KEY']);
    expect(await store.get(CLIENT)).toBeUndefined();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('gives a counter that has no expiry one', async () => {
    const store = createStore();
    await store.increment(CLIENT);
    const [key] = [...server.entries.keys()].filter((name) => name.includes(`wire-${sequence}:`));
    server.entries.set(key, { value: '4' });
    commands();

    const hit = await store.increment(CLIENT);

    expect(commands()).toEqual([
      'MULTI',
      'SET KEY 0 PX 60000 NX',
      'INCR KEY',
      'PTTL KEY',
      'EXEC',
      'PEXPIRE KEY 60000',
    ]);
    expect(hit.totalHits).toBe(5);
    expect(server.entries.get(key)?.expiresAt).toBeGreaterThan(Date.now());
  });

  // Last: the connection does not come back
  it('counts in memory, without failing or waiting, once the connection is gone', async () => {
    const store = createStore();
    expect((await store.increment(CLIENT)).totalHits).toBe(1);
    expect((await store.increment(CLIENT)).totalHits).toBe(2);

    await server.stop();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(client.isReady).toBe(false);
    const before = Date.now();

    expect((await store.increment(CLIENT)).totalHits).toBe(1);
    expect((await store.increment(CLIENT)).totalHits).toBe(2);
    await expect(store.decrement(CLIENT)).resolves.toBeUndefined();

    expect(Date.now() - before).toBeLessThan(400);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect((logger.warn as unknown as jest.Mock).mock.calls[0][0]).toMatch(
      /^Rate limits are counted in memory for 10 s, Redis failed: /
    );
    expect(logger.error).not.toHaveBeenCalled();
  });
});
