import { EventEmitter } from 'events';
import { createClient } from 'redis';
import { logger } from '../../../src/utils/logger';

jest.mock('redis', () => ({ createClient: jest.fn() }));

// tests/setup.ts replaces this module globally; the real one is under test here.
const { connectRedis, disconnectRedis, getRedisClient } = jest.requireActual<
  typeof import('../../../src/config/redis')
>('../../../src/config/redis');

const LEVELS = ['debug', 'info', 'warn', 'error'] as const;

/** A client that connects, fails and answers when the test says so */
const createFakeClient = () => {
  const client = Object.assign(new EventEmitter(), {
    isReady: false,
    isOpen: false,
    /** Like the real one: settles when the connection is there, which can take for ever */
    connect: jest.fn((): Promise<void> => {
      client.isOpen = true;
      return new Promise((resolve) => client.once('ready', () => resolve()));
    }),
    destroy: jest.fn(() => {
      client.isOpen = false;
      client.isReady = false;
    }),
    quit: jest.fn(async () => {
      client.isOpen = false;
      client.isReady = false;
    }),
    becomeReady: (): void => {
      client.isReady = true;
      client.emit('ready');
    },
    fail: (error: Error): void => {
      client.isReady = false;
      client.emit('error', error);
    },
  });
  return client;
};

describe('redis connection', () => {
  const saved = { url: process.env.REDIS_URL, enabled: process.env.REDIS_ENABLED };
  let client: ReturnType<typeof createFakeClient>;

  const lines = (level: (typeof LEVELS)[number]): string[] =>
    (logger[level] as unknown as jest.Mock).mock.calls.map((call) => call.join(' '));
  const logged = (): string => JSON.stringify(LEVELS.map((level) => lines(level)));
  const options = () => (createClient as jest.Mock).mock.calls[0][0];
  /** Connects with a server that answers at once */
  const connect = async () => {
    client.connect.mockImplementation(async () => {
      client.isOpen = true;
      client.becomeReady();
    });
    return connectRedis();
  };

  beforeEach(() => {
    process.env.REDIS_ENABLED = 'true';
    process.env.REDIS_URL = 'redis://cache-user:sup3r-s3cret@cache.internal:6380/2';
    client = createFakeClient();
    (createClient as jest.Mock).mockReturnValue(client);
  });

  afterEach(async () => {
    jest.useRealTimers();
    await disconnectRedis();
    process.env.REDIS_URL = saved.url;
    process.env.REDIS_ENABLED = saved.enabled;
  });

  it('logs host, port and db but no credentials', async () => {
    await connect();

    expect(logged()).toContain('cache.internal:6380/2');
    expect(logged()).not.toContain('sup3r-s3cret');
    expect(logged()).not.toContain('cache-user');
  });

  it('logs no credentials when an error quotes them', async () => {
    process.env.REDIS_URL = 'redis://cache-user:p%40ss%2Fword@cache.internal:6380/2';
    await connect();

    client.fail(
      new Error('WRONGPASS cache-user p@ss/word in redis://cache-user:p%40ss%2Fword@cache.internal:6380/2')
    );

    expect(lines('warn')).toEqual([expect.stringMatching(/^Redis connection lost \(WRONGPASS \*\*\* \*\*\* in /)]);
    expect(logged()).not.toContain('p@ss/word');
    expect(logged()).not.toContain('p%40ss%2Fword');
    expect(logged()).not.toContain('cache-user');
  });

  it('keeps an error to one line of limited length', async () => {
    await connect();

    client.fail(new Error(`first line\n  second line ${'x'.repeat(500)}`));

    const [line] = lines('warn');
    expect(line).toContain('(first line second line xxx');
    expect(line).not.toContain('\n');
    expect(line.length).toBeLessThan(400);
  });

  it('names the reason when the error has a code and no message', async () => {
    await connect();

    client.fail(Object.assign(new AggregateError([], ''), { code: 'ECONNREFUSED' }));

    expect(lines('warn')).toEqual([expect.stringMatching(/^Redis connection lost \(ECONNREFUSED\)\. /)]);
  });

  describe('pauses between attempts to reconnect', () => {
    const strategy = (): ((retries: number, cause?: Error) => unknown) => options().socket.reconnectStrategy;

    it('never give up', async () => {
      await connect();

      for (const retries of [0, 1, 2, 3, 4, 5, 10, 100, 1000, 100_000]) {
        const pause = strategy()(retries, new Error('connect ECONNREFUSED'));
        expect(typeof pause).toBe('number');
        expect(pause).toBeGreaterThan(0);
        expect(pause).toBeLessThanOrEqual(30_000);
      }
    });

    it('double from half a second to 30 s', async () => {
      await connect();
      jest.spyOn(Math, 'random').mockReturnValue(1);

      expect([0, 1, 2, 3, 4, 5, 6, 7, 50].map((retries) => strategy()(retries))).toEqual([
        500, 1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000,
      ]);
    });

    it('differ between instances by up to a quarter', async () => {
      await connect();
      jest.spyOn(Math, 'random').mockReturnValue(0);

      expect([0, 1, 6, 50].map((retries) => strategy()(retries))).toEqual([375, 750, 22_500, 22_500]);
    });
  });

  describe('a server that accepts the connection and then says nothing', () => {
    it('holds up the start for 5 s at most, and is used when it answers later', async () => {
      jest.useFakeTimers();
      let isStarted = false;
      const start = connectRedis().then((result) => {
        isStarted = true;
        return result;
      });

      await jest.advanceTimersByTimeAsync(4900);
      expect(isStarted).toBe(false);
      await jest.advanceTimersByTimeAsync(200);

      expect(await start).toBeNull();
      expect(getRedisClient()).toBeNull();
      expect(lines('warn')).toEqual([
        expect.stringMatching(/^Redis is not reachable at cache\.internal:6380\/2 \(no answer within 5 s\)\. /),
      ]);
      expect(client.destroy).not.toHaveBeenCalled();

      client.becomeReady();

      expect(getRedisClient()).toBe(client);
      expect(lines('info')).toEqual([expect.stringMatching(/^Redis connected at cache\.internal:6380\/2/)]);
      expect(lines('warn')).toHaveLength(1);
    });

    it('leaves no timer behind when the server answers in time', async () => {
      jest.useFakeTimers();

      await connect();

      expect(jest.getTimerCount()).toBe(0);
    });
  });

  it('reports the error of a connection that stays up, without calling it lost', async () => {
    await connect();

    client.isReady = true;
    client.emit('error', new Error('odd reply'));

    expect(lines('warn')).toEqual(['Redis client error: odd reply']);
    expect(getRedisClient()).toBe(client);
  });

  it('ignores what happens to a client after the server has shut it down', async () => {
    await connect();
    await disconnectRedis();
    const before = logged();

    client.fail(new Error('Socket closed unexpectedly'));
    client.becomeReady();

    expect(logged()).toBe(before);
    expect(getRedisClient()).toBeNull();
  });

  it('selects database 0 for a URL that ends with a slash', async () => {
    process.env.REDIS_URL = 'redis://cache.internal:6380/';

    await connect();

    expect(options().database).toBe(0);
    expect(logged()).toContain('cache.internal:6380/0');
  });

  it.each([
    ['is not a URL', 'not a url with sup3r-s3cret', () => undefined],
    [
      'is refused by the client',
      'http://cache-user:sup3r-s3cret@cache.internal:6380',
      () =>
        (createClient as jest.Mock).mockImplementation(() => {
          throw new TypeError('Invalid protocol');
        }),
    ],
  ])('runs without Redis when REDIS_URL %s', async (_case, url, arrange) => {
    process.env.REDIS_URL = url;
    arrange();

    expect(await connectRedis()).toBeNull();

    expect(getRedisClient()).toBeNull();
    expect(client.connect).not.toHaveBeenCalled();
    expect(lines('warn')).toEqual([expect.stringMatching(/^REDIS_URL cannot be used \(Invalid (URL|protocol)\)\. /)]);
    expect(logged()).not.toContain('sup3r-s3cret');
  });
});
