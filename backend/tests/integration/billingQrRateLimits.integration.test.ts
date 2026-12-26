import request from 'supertest';
import app from '../../src/app';
import * as redis from '../../src/config/redis';
import User from '../../src/models/user.model';
import { authService } from '../../src/services/auth.service';
import { clearDatabase } from '../helpers/db.helper';
import { createCounterRedis, CounterRedis } from '../helpers/counterRedis.helper';
import { createFakeRedis } from '../unit/hardening/helpers';

const QR_WINDOW_MS = 60 * 1000;
const PAYMENT_WINDOW_MS = 15 * 60 * 1000;

let sequence = 0;

/** One client for the caches and for the counters of the limiters, as in production */
const connectRedis = (): CounterRedis => {
  const counters = createCounterRedis();
  (redis.getRedisClient as jest.Mock).mockReturnValue({
    ...createFakeRedis(),
    multi: counters.multi,
    pExpire: counters.pExpire,
  });
  return counters;
};

const counterOf = (counters: CounterRedis, name: string) => {
  const keys = counters.keys().filter((key) => key.startsWith(`ratelimit:${name}:`));
  expect(keys).toHaveLength(1);
  return { key: keys[0], ...counters.peek(keys[0]) };
};

const signIn = async () => {
  const email = `billing-qr-limits-${++sequence}@example.com`;
  const user = await User.create({ name: 'Test User', email, password: 'Test123456' });
  const { tokens } = await authService.login({ email, password: 'Test123456' });
  return { id: String(user._id), auth: `Bearer ${tokens.accessToken}` };
};

const post = (path: string, auth: string) =>
  request(app).post(path).set('Authorization', auth).send({});

describe('rate limits of QR codes and payments with Redis', () => {
  beforeEach(clearDatabase);
  afterAll(clearDatabase);

  it('count the QR requests of a user where the other backends see them', async () => {
    const user = await signIn();
    const counters = connectRedis();

    // Refused as invalid, and counted all the same
    await post('/api/qr/generate', user.auth).expect(400);
    await post('/api/qr/generate', user.auth).expect(400);

    const { key, value, ttl } = counterOf(counters, 'qr');
    expect(value).toBe('2');
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(QR_WINDOW_MS);
    expect(key).toMatch(/^ratelimit:qr:[0-9a-f]{32}$/);
    expect(key).not.toContain(user.id);
  });

  it('refuse QR requests of a user who has used up the limit on another backend', async () => {
    const user = await signIn();
    const other = await signIn();
    const counters = connectRedis();
    await post('/api/qr/generate', user.auth).expect(400);
    counters.seed(counterOf(counters, 'qr').key, '60', QR_WINDOW_MS / 2);

    const refused = await post('/api/qr/generate', user.auth).expect(429);

    expect(refused.body.error.code).toBe('QR_LIMIT_EXCEEDED');
    // The limit is per user
    await post('/api/qr/generate', other.auth).expect(400);
  });

  it('count the payment requests of a user in one counter for all gateway routes', async () => {
    const user = await signIn();
    const counters = connectRedis();

    await post('/api/payments/checkout', user.auth).expect(400);
    await post('/api/subscriptions/upgrade', user.auth).expect(400);

    const { key, value, ttl } = counterOf(counters, 'payment-gateway');
    expect(value).toBe('2');
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(PAYMENT_WINDOW_MS);
    expect(key).toMatch(/^ratelimit:payment-gateway:[0-9a-f]{32}$/);
    expect(key).not.toContain(user.id);
  });

  it('refuse payment requests of a user who has used up the limit on another backend', async () => {
    const user = await signIn();
    const other = await signIn();
    const counters = connectRedis();
    await post('/api/payments/checkout', user.auth).expect(400);
    counters.seed(counterOf(counters, 'payment-gateway').key, '20', PAYMENT_WINDOW_MS / 2);

    const refused = await post('/api/subscriptions/upgrade', user.auth).expect(429);

    expect(refused.body.error.code).toBe('PAYMENT_LIMIT_EXCEEDED');
    await post('/api/payments/checkout', other.auth).expect(400);
  });
});
