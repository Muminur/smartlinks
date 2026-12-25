import { createClient } from 'redis';
import { logger } from '../../../src/utils/logger';

jest.mock('redis', () => ({ createClient: jest.fn() }));

// tests/setup.ts replaces this module globally; the real one is under test here.
const { connectRedis } = jest.requireActual<typeof import('../../../src/config/redis')>(
  '../../../src/config/redis'
);

describe('redis connection logging (bug 12)', () => {
  const saved = { url: process.env.REDIS_URL, enabled: process.env.REDIS_ENABLED };

  afterEach(() => {
    process.env.REDIS_URL = saved.url;
    process.env.REDIS_ENABLED = saved.enabled;
  });

  it('logs host, port and db but no credentials', async () => {
    process.env.REDIS_ENABLED = 'true';
    process.env.REDIS_URL = 'redis://cache-user:sup3r-s3cret@cache.internal:6380/2';
    (createClient as jest.Mock).mockReturnValue({ on: () => undefined, connect: async () => undefined });

    await connectRedis();

    const logged = JSON.stringify(
      (['debug', 'info', 'warn', 'error'] as const).map(
        (level) => (logger[level] as unknown as jest.Mock).mock.calls
      )
    );
    expect(logged).toContain('cache.internal:6380/2');
    expect(logged).not.toContain('sup3r-s3cret');
    expect(logged).not.toContain('cache-user');
  });
});
