import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import cors from 'cors';
import * as limiters from '../../../src/middleware/rateLimiter';
import { config } from '../../../src/config/env';
import { logger } from '../../../src/utils/logger';

const { apiLimiter, parseTrustProxy, RATE_LIMIT_HEADERS, parseCorsOrigins } = limiters;

const app = express();
app.use('/api/', apiLimiter);
// Same order as src/app.ts: the setting is read per request, not at registration
app.set('trust proxy', 1);
app.use((_req, res) => {
  res.json({ ok: true });
});

const sign = (id: string, options: jwt.SignOptions = {}, secret = config.JWT_SECRET) =>
  jwt.sign({ id, email: `${id}@example.com`, role: 'user' }, secret, { expiresIn: '15m', ...options });

const hit = async (ip: string, token?: string, path = '/api/links') => {
  const call = request(app).get(path).set('X-Forwarded-For', ip);
  const { headers } = await (token === undefined ? call : call.set('Authorization', `Bearer ${token}`));
  return {
    limit: Number(headers['ratelimit-limit']),
    remaining: Number(headers['ratelimit-remaining']),
  };
};

describe('apiLimiter', () => {
  it('counts requests with bogus, forged and expired tokens against the IP', async () => {
    const ip = '203.0.113.1';
    const { limit } = await hit(ip);
    expect(limit).toBe(1000);

    const tokens = [
      'bogus',
      '',
      sign('u1', {}, 'some-other-secret'),
      sign('u1', { expiresIn: -1 }),
      sign('u1', { algorithm: 'HS512' }),
    ];
    let expected = limit - 1;
    for (const token of tokens) {
      expected -= 1;
      expect(await hit(ip, token)).toEqual({ limit, remaining: expected });
    }
  });

  it('counts paths containing /auth/ against the IP', async () => {
    const ip = '203.0.113.2';
    expect((await hit(ip, undefined, '/api/auth/refresh-token')).remaining).toBe(999);
    expect((await hit(ip, undefined, '/api/links/auth/x')).remaining).toBe(998);
  });

  it('gives each verified user a much larger bucket, whatever the IP', async () => {
    const first = await hit('203.0.113.3', sign('alice'));
    expect(first.limit).toBeGreaterThanOrEqual(10000);
    expect((await hit('203.0.113.4', sign('alice'))).remaining).toBe(first.remaining - 1);
    expect((await hit('203.0.113.3', sign('bob'))).remaining).toBe(first.remaining);
    // and leaves the shared IP budget alone
    expect((await hit('203.0.113.3')).remaining).toBe(999);
  });

  it('separates clients by forwarded address and groups an IPv6 subnet', async () => {
    expect((await hit('203.0.113.5')).remaining).toBe(999);
    expect((await hit('203.0.113.6')).remaining).toBe(999);
    expect((await hit('2001:db8:1:1::1')).remaining).toBe(999);
    expect((await hit('2001:db8:1:1::2')).remaining).toBe(998);
    expect((await hit('2001:db8:ffff::1')).remaining).toBe(999);
  });

  it('answers 429 once the bucket is empty', async () => {
    const ip = '203.0.113.7';
    await apiLimiter.resetKey(ip);
    const server = app.listen(0);
    try {
      const agent = request(server);
      for (let i = 0; i < 1000; i++) {
        await agent.get('/api/links').set('X-Forwarded-For', ip).set('Authorization', 'Bearer x').expect(200);
      }
      const response = await agent.get('/api/links').set('X-Forwarded-For', ip).set('Authorization', 'Bearer x');
      expect(response.status).toBe(429);
      expect(response.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
    } finally {
      server.close();
    }
  });
});

describe('TRUST_PROXY', () => {
  it.each([
    [undefined, 1],
    ['', 1],
    ['0', 0],
    [' 2 ', 2],
    ['true', true],
    ['FALSE', false],
    ['10.0.0.0/8, loopback', ['10.0.0.0/8', 'loopback']],
  ])('%p becomes %p', (value, expected) => {
    expect(parseTrustProxy(value)).toEqual(expected);
  });

  it('decides which address a client is limited by', async () => {
    const ipWith = async (value: string) => {
      const probe = express();
      probe.set('trust proxy', parseTrustProxy(value));
      probe.get('/', (req, res) => {
        res.json({ ip: req.ip });
      });
      const response = await request(probe).get('/').set('X-Forwarded-For', '1.1.1.1, 2.2.2.2');
      return response.body.ip;
    };
    expect(await ipWith('1')).toBe('2.2.2.2');
    expect(await ipWith('2')).toBe('1.1.1.1');
    expect(await ipWith('false')).toMatch(/127\.0\.0\.1$/);
  });
});

describe('429 responses in a cross-origin browser', () => {
  const EXPOSED = [
    'Retry-After',
    'RateLimit-Policy',
    'RateLimit-Limit',
    'RateLimit-Remaining',
    'RateLimit-Reset',
    'X-RateLimit-Limit',
    'X-RateLimit-Remaining',
    'X-RateLimit-Reset',
  ];

  it.each([
    'apiLimiter',
    'authLimiter',
    'createLinkLimiter',
    'createLinkLimiterForGuests',
    'createLinkLimiterForAuthUsers',
    'freePlanLimiter',
    'proPlanLimiter',
    'businessPlanLimiter',
    'emailRequestIpLimiter',
    'emailRequestTargetLimiter',
    'changePasswordLimiter',
  ] as const)('%s sends a readable, numeric Retry-After', async (name) => {
    const origin = 'http://localhost:3000';
    const limited = express();
    limited.set('trust proxy', 1);
    // As in src/app.ts, which these tests may not import
    limited.use(cors({ origin, credentials: true, exposedHeaders: RATE_LIMIT_HEADERS }));
    limited.use(limiters[name]);
    limited.use((_req, res) => {
      res.status(400).json({});
    });
    const server = limited.listen(0);
    try {
      let response: request.Response;
      let calls = 0;
      do {
        response = await request(server).get('/').set('Origin', origin).set('X-Forwarded-For', '203.0.113.99');
      } while (response.status !== 429 && ++calls < 1001);

      expect(response.status).toBe(429);
      expect(response.headers['retry-after']).toMatch(/^[1-9]\d*$/);
      const exposed = response.headers['access-control-expose-headers'].split(',');
      expect(exposed).toEqual(EXPOSED);
      // No limiter header may be missing from the list
      const sent = Object.keys(response.headers).filter((header) => /ratelimit|retry-after/.test(header));
      expect(sent.length).toBeGreaterThan(3);
      expect(exposed.map((header) => header.toLowerCase())).toEqual(expect.arrayContaining(sent));
    } finally {
      server.close();
    }
  });
});

describe('CORS_ORIGIN', () => {
  const allowOrigin = async (setting: string, origin: string) => {
    const probe = express();
    // As in src/app.ts
    probe.use(cors({ origin: parseCorsOrigins(setting), credentials: true }));
    const response = await request(probe).get('/').set('Origin', origin);
    return response.headers['access-control-allow-origin'];
  };

  it('allows each origin of a list, whatever the spacing and trailing slashes', async () => {
    const setting = 'https://a.com/, https://b.com ,,';
    expect(await allowOrigin(setting, 'https://a.com')).toBe('https://a.com');
    expect(await allowOrigin(setting, 'https://b.com')).toBe('https://b.com');
    expect(await allowOrigin(setting, 'https://evil.com')).toBeUndefined();
  });

  it('keeps working with a single origin', async () => {
    expect(await allowOrigin('http://localhost:3000', 'http://localhost:3000')).toBe('http://localhost:3000');
  });

  it('drops a wildcard with one warning', async () => {
    expect(parseCorsOrigins('*, https://a.com, *')).toEqual(['https://a.com']);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(await allowOrigin('*', 'https://a.com')).toBeUndefined();
  });
});
