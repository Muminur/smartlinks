import express from 'express';
import request from 'supertest';
import type { Express, NextFunction, Request, Response } from 'express';
import { createCounterRedis } from '../../helpers/counterRedis.helper';

const ID = '507f1f77bcf86cd799439011';

/**
 * The domain and admin routers of a backend process of its own: its modules, and with
 * them its counters in memory, are not shared with another backend. Sign-in and the
 * handlers are stubbed; the limiters are the real ones. Mocks are reset before every
 * test, so start it in the test.
 */
const startBackend = (redisClient: unknown): Express => {
  const app = express().use(express.json());
  jest.isolateModules(() => {
    const signedIn = (req: Request, _res: Response, next: NextFunction): void => {
      (req as Request & { user?: unknown }).user = { id: 'user-1', role: 'admin' };
      next();
    };
    const reached = (_req: Request, res: Response) => res.json({ reached: true });
    const handlers = () =>
      new Proxy({}, { get: (_target, name) => (name === '__esModule' ? true : reached) });

    jest.doMock('../../../src/middleware/auth.middleware', () => ({
      authenticateToken: signedIn,
      extractUserId: signedIn,
      authorizeRoles: () => signedIn,
    }));
    jest.doMock('../../../src/controllers/domain.controller', handlers);
    jest.doMock('../../../src/controllers/admin.controller', handlers);
    jest.doMock('../../../src/middleware/admin.validation', () => ({
      ...jest.requireActual('../../../src/middleware/admin.validation'),
      loadAdmin: signedIn,
      requirePermission: () => signedIn,
    }));
    jest.doMock('../../../src/middleware/validateRequest', () => ({
      ...jest.requireActual('../../../src/middleware/validateRequest'),
      validateRequest: () => signedIn,
    }));

    /* eslint-disable @typescript-eslint/no-require-imports */
    const redis = require('../../../src/config/redis');
    (redis.getRedisClient as jest.Mock).mockReturnValue(redisClient);
    app.use('/domains', require('../../../src/routes/domain.routes').default);
    app.use('/admin', require('../../../src/routes/admin.routes').default);
    /* eslint-enable @typescript-eslint/no-require-imports */
  });
  return app;
};

type Method = 'get' | 'post';

/** Name of the counters in Redis, requests in a window, refusal code, routes behind it */
const LIMITERS: Array<[string, number, string, Array<[Method, string]>]> = [
  ['domain-verify', 10, 'DOMAIN_VERIFY_LIMIT_EXCEEDED', [['post', `/domains/${ID}/verify`]]],
  [
    'domain-check',
    20,
    'DOMAIN_CHECK_LIMIT_EXCEEDED',
    [
      ['get', `/domains/${ID}/status`],
      ['post', `/domains/${ID}/ssl/validate`],
      ['get', `/domains/${ID}/ssl/info`],
    ],
  ],
  [
    'domain-transfer',
    30,
    'DOMAIN_TRANSFER_LIMIT_EXCEEDED',
    [
      ['post', `/domains/${ID}/transfer-offer`],
      ['post', `/domains/transfers/${ID}/accept`],
      ['post', `/domains/transfers/${ID}/decline`],
    ],
  ],
  [
    'admin-backup',
    10,
    'BACKUP_LIMIT_EXCEEDED',
    [
      ['post', '/admin/backups'],
      ['post', `/admin/backups/${ID}/restore`],
    ],
  ],
];

describe('limiters of the domain and admin routes', () => {
  it.each(LIMITERS)('%s is one limit of %i over two backends', async (name, max, code, routes) => {
    const redis = createCounterRedis();
    const backends = [startBackend(redis), startBackend(redis)];
    const call = (index: number) => {
      const [method, path] = routes[index % routes.length];
      return request(backends[index % backends.length])[method](path).send({});
    };

    for (let i = 0; i < max; i++) {
      expect((await call(i)).body).toEqual({ reached: true });
    }
    for (let i = max; i < max + 2; i++) {
      const refused = await call(i);
      expect(refused.status).toBe(429);
      expect(refused.body.error.code).toBe(code);
    }

    const names = new Set(redis.keys().map((key) => key.split(':').slice(0, 2).join(':')));
    expect([...names]).toEqual([`ratelimit:${name}`]);
  });

  it('keep counting, each backend for itself, without Redis', async () => {
    const backends = [startBackend(null), startBackend(null)];
    for (const backend of backends) {
      for (let i = 0; i < 10; i++) {
        await request(backend).post(`/domains/${ID}/verify`).expect(200);
      }
      await request(backend).post(`/domains/${ID}/verify`).expect(429);
    }
  });

  it('count switching SSL on as a check of the domain, and no other update', async () => {
    const redis = createCounterRedis();
    const backend = startBackend(redis);
    const update = (body: object) => request(backend).put(`/domains/${ID}`).send(body);

    for (const body of [{ isActive: false }, { sslEnabled: false }, { sslEnabled: 'true' }, {}]) {
      expect((await update(body)).body).toEqual({ reached: true });
    }
    expect(redis.keys()).toHaveLength(0);

    // The server then connects to the domain to read its certificate
    for (let i = 0; i < 20; i++) {
      expect((await update({ sslEnabled: true })).body).toEqual({ reached: true });
    }
    const refused = await update({ sslEnabled: true });
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('DOMAIN_CHECK_LIMIT_EXCEEDED');
    expect(redis.keys().map((key) => key.split(':')[1])).toEqual(['domain-check']);
    // The bucket is that of the other checks
    expect((await request(backend).get(`/domains/${ID}/status`)).status).toBe(429);
    expect((await update({ isActive: false })).status).toBe(200);
  });

  it('do not put the user or the address of the client in the name of a counter', async () => {
    const redis = createCounterRedis();
    const backend = startBackend(redis);
    for (const [, , , routes] of LIMITERS) {
      const [method, path] = routes[0];
      await request(backend)[method](path).send({});
    }
    expect(redis.keys()).toHaveLength(LIMITERS.length);
    expect(redis.keys().join()).not.toMatch(/user-1|127\.0\.0\.1/);
  });
});
