import request from 'supertest';
import app from '../../src/app';
import * as redis from '../../src/config/redis';
import Link from '../../src/models/link.model';
import User from '../../src/models/user.model';
import { authService } from '../../src/services/auth.service';
import { logger } from '../../src/utils/logger';
import { clearDatabase } from '../helpers/db.helper';
import { createCounterRedis, CounterRedis } from '../helpers/counterRedis.helper';
import { createFakeRedis } from '../unit/hardening/helpers';

const HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0 Safari/537.36';
const PASSWORD = 'CorrectHorse1';
const PASSWORD_WINDOW_MS = 15 * 60 * 1000;

let sequence = 0;
let clientIp: string;
let slug: string;

/** One client for the link cache and for the counters of the limiters, as in production */
const connectRedis = (): CounterRedis => {
  const counters = createCounterRedis();
  (redis.getRedisClient as jest.Mock).mockReturnValue({
    ...createFakeRedis(),
    multi: counters.multi,
    pExpire: counters.pExpire,
  });
  return counters;
};

/** The limiters that have counted, by the name of their store */
const limitersIn = (counters: CounterRedis): string[] =>
  [...new Set(counters.keys().map((key) => key.split(':')[1]))].sort();
const counterOf = (counters: CounterRedis, name: string) => {
  const keys = counters.keys().filter((key) => key.startsWith(`ratelimit:${name}:`));
  expect(keys).toHaveLength(1);
  return { key: keys[0], ...counters.peek(keys[0]) };
};

const send = (method: 'get' | 'post', path: string, accept = HTML) =>
  request(app)
    [method](path)
    .redirects(0)
    .set('User-Agent', USER_AGENT)
    .set('Accept', accept)
    .set('X-Forwarded-For', clientIp);
const submit = (password: string) => send('post', `/${slug}`).type('form').send({ password });

const signIn = async (): Promise<string> => {
  const email = `shared-limits-${sequence}@example.com`;
  await User.create({ name: 'Test User', email, password: 'Test123456' });
  const { tokens } = await authService.login({ email, password: 'Test123456' });
  return `Bearer ${tokens.accessToken}`;
};

const createProtectedLink = () =>
  Link.create({
    slug,
    originalUrl: 'https://secret.example.com/destination',
    shortUrl: `http://localhost:5000/${slug}`,
    password: PASSWORD,
  });

describe('rate limits with Redis', () => {
  beforeEach(async () => {
    sequence += 1;
    clientIp = `10.7.${Math.floor(sequence / 250)}.${(sequence % 250) + 1}`;
    slug = `shared-limits-${sequence}`;
    await clearDatabase();
  });
  afterAll(clearDatabase);

  describe('are counted where the other backends see them', () => {
    it('for a visit of a link', async () => {
      const counters = connectRedis();

      await send('get', `/${slug}`).expect(404);
      await send('get', `/${slug}`).expect(404);

      expect(limitersIn(counters)).toEqual(['redirect']);
      const { value, ttl } = counterOf(counters, 'redirect');
      expect(value).toBe('2');
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(60_000);
    });

    it('for a password, where only the wrong ones stay counted', async () => {
      const counters = connectRedis();
      await createProtectedLink();

      await submit('WrongSecret9').expect(401);
      await submit('WrongSecret9').expect(401);
      await send('get', `/${slug}?pwd=WrongSecret9`, 'application/json').expect(401);
      await submit(PASSWORD).expect(302);
      await send('get', `/${slug}`).expect(200);

      expect(limitersIn(counters)).toEqual(['link-password', 'redirect']);
      const { value, ttl } = counterOf(counters, 'link-password');
      expect(value).toBe('3');
      expect(ttl).toBeGreaterThan(PASSWORD_WINDOW_MS - 60_000);
      expect(ttl).toBeLessThanOrEqual(PASSWORD_WINDOW_MS);
    });

    it('for the preview of a link', async () => {
      const counters = connectRedis();

      await send('get', `/api/links/preview/${slug}`, 'application/json').expect(404);

      expect(limitersIn(counters)).toEqual(['api', 'link-preview']);
    });

    it('for analytics and exports of a user', async () => {
      const auth = await signIn();
      const counters = connectRedis();

      await send('get', '/api/analytics/user/geographic', 'application/json')
        .set('Authorization', auth)
        .expect(200);
      expect(limitersIn(counters)).toEqual(['analytics-user', 'api']);

      await send('get', '/api/analytics/user/export/csv', 'application/json')
        .set('Authorization', auth)
        .expect(200);
      expect(limitersIn(counters)).toEqual(['analytics-export', 'analytics-user', 'api']);
      expect(counterOf(counters, 'analytics-user').value).toBe('2');
      expect(counterOf(counters, 'analytics-export').value).toBe('1');
    });

    it('for a report of web vitals', async () => {
      const counters = connectRedis();

      await send('post', '/api/vitals', 'application/json')
        .send({ name: 'LCP', value: 1200, rating: 'good', path: '/' })
        .expect(204);

      expect(limitersIn(counters)).toEqual(['api', 'vitals']);
    });

    it('without the address of the visitor, the slug or the user in the name', async () => {
      const auth = await signIn();
      const counters = connectRedis();
      await createProtectedLink();

      await submit('WrongSecret9').expect(401);
      await send('get', '/api/analytics/user/geographic', 'application/json')
        .set('Authorization', auth)
        .expect(200);

      const user = await User.findOne().lean();
      for (const key of counters.keys()) {
        expect(key).toMatch(/^ratelimit:[a-z-]+:[0-9a-f]{32}$/);
        expect(key).not.toContain(String(user?._id));
      }
    });
  });

  describe('follow what the other backends have counted', () => {
    it('refuses a visitor who has used up the limit elsewhere, with the usual page', async () => {
      const counters = connectRedis();
      await send('get', `/${slug}`).expect(404);
      const { key } = counterOf(counters, 'redirect');
      counters.seed(key, '100', 30_000);

      const page = await send('get', `/${slug}`).expect(429);
      expect(page.headers['content-type']).toMatch(/^text\/html/);
      expect(Number(page.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(page.headers['retry-after'])).toBeLessThanOrEqual(30);
      const api = await send('get', `/${slug}`, 'application/json').expect(429);
      expect(api.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
    });

    it('refuses the right password after 10 wrong ones elsewhere, and does not count the refusal', async () => {
      const counters = connectRedis();
      await createProtectedLink();
      await submit('WrongSecret9').expect(401);
      const { key } = counterOf(counters, 'link-password');
      counters.seed(key, '10', PASSWORD_WINDOW_MS);

      await submit(PASSWORD).expect(429);
      await submit('WrongSecret9').expect(429);

      expect(counters.peek(key).value).toBe('10');
    });

    it('holds for parallel guesses', async () => {
      connectRedis();
      await createProtectedLink();

      const results = await Promise.all(Array.from({ length: 15 }, () => submit('WrongSecret9')));

      expect(results.filter(({ status }) => status === 401)).toHaveLength(10);
      expect(results.filter(({ status }) => status === 429)).toHaveLength(5);
    });
  });

  // Last: after a failure, the limiters leave Redis alone for some seconds
  describe('when Redis fails', () => {
    it('keep working from memory, without failing a request', async () => {
      const counters = connectRedis();
      await createProtectedLink();
      await submit('WrongSecret9').expect(401);
      const { key } = counterOf(counters, 'link-password');

      counters.behaviour.failWith = new Error('Socket closed unexpectedly');

      for (let i = 0; i < 10; i++) await submit('WrongSecret9').expect(401);
      await submit(PASSWORD).expect(429);
      await send('get', `/${slug}`).expect(200);
      expect(counters.peek(key).value).toBe('1');

      const warnings = (logger.warn as unknown as jest.Mock).mock.calls.filter(([message]) =>
        /^Rate limits are counted in memory/.test(String(message))
      );
      expect(warnings).toHaveLength(1);
      expect(JSON.stringify(warnings)).not.toContain(clientIp);
      expect(logger.error).not.toHaveBeenCalled();
    });
  });
});
