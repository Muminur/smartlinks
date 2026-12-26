import crypto from 'crypto';
import express from 'express';
import { AddressInfo } from 'net';
import { gzipSync } from 'zlib';
import request from 'supertest';
import { Types } from 'mongoose';
import app from '../../src/app';
import * as redis from '../../src/config/redis';
import { warmCacheOnStartup } from '../../src/jobs/cacheWarming.job';
import { cdnMiddleware } from '../../src/middleware/cdn.middleware';
import Link, { ILinkDocument } from '../../src/models/link.model';
import User from '../../src/models/user.model';
import { authService } from '../../src/services/auth.service';
import { CacheService } from '../../src/services/cache.service';
import { linkService } from '../../src/services/link.service';
import { metricsService } from '../../src/services/metrics.service';
import {
  CursorPaginationOptions,
  CursorPaginationResult,
  encodeCursor,
  paginateWithCursor,
} from '../../src/utils/pagination';
import { clearDatabase } from '../helpers/db.helper';

const ENV_KEYS = ['NODE_ENV', 'METRICS_TOKEN', 'QR_CODE_ENABLED', 'ENABLE_QR_CODES'];
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

let sequence = 0;
let clientIp: string;

interface TestUser {
  id: string;
  auth: string;
}

const createUser = async (
  plan = 'pro',
  role = 'user',
  quota: Record<string, number> = {}
): Promise<TestUser> => {
  const email = `platform-${++sequence}@example.com`;
  const password = 'Test123456';
  const user = await User.create({ name: 'Test User', email, password, role, plan: { type: plan }, quota });
  const { tokens } = await authService.login({ email, password });
  return { id: String(user._id), auth: `Bearer ${tokens.accessToken}` };
};

const createLink = (
  userId?: string | Types.ObjectId,
  extra: Record<string, unknown> = {}
): Promise<ILinkDocument> => {
  const slug = `platform-${++sequence}`;
  return Link.create({
    slug,
    originalUrl: `https://example.com/${slug}`,
    shortUrl: `http://localhost:5000/${slug}`,
    userId,
    ...extra,
  } as Partial<ILinkDocument>) as Promise<ILinkDocument>;
};

const send = (method: 'get' | 'post', path: string, auth?: string): request.Test => {
  const req = request(app)[method](path).set('X-Forwarded-For', clientIp);
  return auth ? req.set('Authorization', auth) : req;
};

/** The metrics middleware records on 'close', which can follow the client's response */
const waitFor = async (condition: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !condition(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

/** The Redis commands that caching a link needs, on a Map */
const useFakeRedis = (): Map<string, string> => {
  const store = new Map<string, string>();
  const set = async (key: string, value: string): Promise<string> => {
    store.set(key, value);
    return 'OK';
  };
  (redis.getRedisClient as jest.Mock).mockReturnValue({
    isReady: true,
    isOpen: true,
    get: async (key: string) => store.get(key) ?? null,
    set,
    setEx: async (key: string, _ttl: number, value: string) => set(key, value),
    del: async (keys: string | string[]) =>
      [keys].flat().filter((key) => store.delete(key)).length,
    keys: async () => [],
    scan: async () => ({ cursor: '0', keys: [] }),
    zRem: async () => 0,
    zIncrBy: async () => 1,
    zCard: async () => 0,
    incr: async () => 1,
    expire: async () => 1,
  });
  return store;
};

describe('Platform modules', () => {
  beforeEach(async () => {
    // Rate limits are counted per IP or per user. A fresh IP and fresh users for
    // every test keep one test's requests from counting against another.
    sequence += 1;
    clientIp = `10.0.${Math.floor(sequence / 250)}.${(sequence % 250) + 1}`;

    delete process.env.METRICS_TOKEN;
    delete process.env.ENABLE_QR_CODES;
    process.env.NODE_ENV = 'test';
    process.env.QR_CODE_ENABLED = 'true';

    // resetMocks clears the return values that tests/setup.ts installs
    (redis.getRedisClient as jest.Mock).mockReturnValue(null);
    (redis.isRedisAvailable as jest.Mock).mockReturnValue(false);

    metricsService.reset();
    await clearDatabase();
  });

  afterAll(async () => {
    for (const key of ENV_KEYS) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    await clearDatabase();
  });

  describe('GET /api/metrics', () => {
    it('is open outside production and exposes nothing but numbers', async () => {
      const res = await send('get', '/api/metrics').expect(200);

      expect(Object.values(res.body.data).every((value) => typeof value === 'number')).toBe(true);
    });

    it('refuses anonymous callers and ordinary users in production', async () => {
      const user = await createUser();
      process.env.NODE_ENV = 'production';

      await send('get', '/api/metrics').expect(401);
      await send('get', '/api/metrics', user.auth).expect(403);
    });

    it('accepts an administrator in production', async () => {
      const admin = await createUser('free', 'admin');
      process.env.NODE_ENV = 'production';

      await send('get', '/api/metrics', admin.auth).expect(200);
    });

    it('accepts METRICS_TOKEN in production, compared in constant time', async () => {
      process.env.NODE_ENV = 'production';
      process.env.METRICS_TOKEN = 'monitoring-token';
      const compare = jest.spyOn(crypto, 'timingSafeEqual');

      await send('get', '/api/metrics', 'Bearer monitoring-token').expect(200);
      expect(compare).toHaveBeenCalled();

      await send('get', '/api/metrics', 'Bearer monitoring-tokem').expect(401);
      await send('get', '/api/metrics', 'Bearer short').expect(401);
      await send('get', '/api/metrics', 'Basic monitoring-token').expect(401);
    });

    it('has no token access while METRICS_TOKEN is unset or empty', async () => {
      process.env.NODE_ENV = 'production';
      await send('get', '/api/metrics', 'Bearer undefined').expect(401);

      process.env.METRICS_TOKEN = '';
      await send('get', '/api/metrics', 'Bearer ').expect(401);
    });

    it('limits requests per client', async () => {
      for (let i = 0; i < 60; i++) {
        await send('get', '/api/metrics').expect(200);
      }
      const limited = await send('get', '/api/metrics').expect(429);
      expect(limited.body.error.code).toBe('METRICS_LIMIT_EXCEEDED');

      await send('get', '/api/metrics').set('X-Forwarded-For', '10.1.0.1').expect(200);
    });
  });

  describe('GET /api/metrics/details', () => {
    it('is limited to administrators in every environment', async () => {
      const user = await createUser();
      const admin = await createUser('free', 'admin');
      process.env.METRICS_TOKEN = 'monitoring-token';

      for (const environment of ['test', 'development', 'production']) {
        process.env.NODE_ENV = environment;
        await send('get', '/api/metrics/details').expect(401);
        await send('get', '/api/metrics/details', 'Bearer monitoring-token').expect(401);
        await send('get', '/api/metrics/details', user.auth).expect(403);
        await send('get', '/api/metrics/details', admin.auth).expect(200);
      }
    });

    it('labels requests by route pattern, never by URL', async () => {
      const user = await createUser();
      const link = await createLink(user.id);

      await send('get', `/api/links/${link._id}`, user.auth).expect(200);
      await send('get', `/${link.slug}`).expect(301);
      await send('get', '/missing-slug').expect(404);

      const routes = () => metricsService.getDetailedMetrics().routes;
      await waitFor(() => Boolean(routes()['/:slug (no redirect)']));

      expect(routes()['/api/links/:id'].count).toBe(1);
      expect(routes()['/:slug'].count).toBe(1);
      expect(routes()['/:slug (no redirect)'].count).toBe(1);
      expect(JSON.stringify(routes())).not.toContain(link.slug);
      expect(JSON.stringify(routes())).not.toContain(String(link._id));
    });

    it('does not record a failed API request as a redirect', async () => {
      const user = await createUser();
      await send('get', `/api/links/${new Types.ObjectId()}`, user.auth).expect(404);

      const routes = () => metricsService.getDetailedMetrics().routes;
      await waitFor(() => Boolean(routes()['(unresolved)']));

      expect(Object.keys(routes())).toEqual(['(unresolved)']);
    });

    it('caps the number of labels without losing samples', () => {
      for (let i = 0; i < 5000; i++) {
        metricsService.recordRequestLatency(`/route-${i}`, 1);
        metricsService.recordDatabaseQuery(`operation-${i}`, 1);
      }

      const { routes, db_operations } = metricsService.getDetailedMetrics();
      for (const summaries of [routes, db_operations].map((labels) => Object.values(labels))) {
        expect(summaries.length).toBeLessThanOrEqual(201);
        expect(summaries.reduce((total, { count }) => total + count, 0)).toBe(5000);
      }
    });
  });

  describe('CDN headers', () => {
    const cacheControl = async (
      handler: express.RequestHandler,
      headers: Record<string, string> = {}
    ): Promise<string> => {
      const server = express().use(cdnMiddleware).get('/', handler);
      return (await request(server).get('/').set(headers)).headers['cache-control'];
    };
    const sendPublic: express.RequestHandler = (_req, res) => {
      res.setHeader('Cache-Control', 'public, max-age=60').send('ok');
    };

    it('forbids caching unless a handler opts in', async () => {
      expect(await cacheControl((_req, res) => void res.json({}))).toBe('private, no-store');
      expect(await cacheControl(sendPublic)).toBe('public, max-age=60');
    });

    it('refuses shared caching of personal responses', async () => {
      expect(await cacheControl(sendPublic, { Authorization: 'Bearer x' })).toBe('private, no-store');
      expect(await cacheControl(sendPublic, { Cookie: 'session=x' })).toBe('private, no-store');
      expect(
        await cacheControl((_req, res) => {
          res.cookie('session', 'x').setHeader('Cache-Control', 's-maxage=60').send('ok');
        })
      ).toBe('private, no-store');
    });

    it('refuses shared caching of redirects', async () => {
      expect(
        await cacheControl((_req, res) => {
          res.setHeader('Cache-Control', 'public, max-age=60');
          res.redirect(301, 'https://example.com');
        })
      ).toBe('private, no-store');
    });

    it('covers the API and short link redirects', async () => {
      const user = await createUser();
      const link = await createLink(user.id, { qrCode: 'data:image/png;base64,iVBORw0KGgo=' });

      const qr = await send('get', `/api/links/${link._id}/qr`, user.auth).expect(200);
      expect(qr.headers['cache-control']).toContain('no-store');
      expect(qr.headers['cache-control']).not.toContain('public');

      const redirect = await send('get', `/${link.slug}`).expect(301);
      expect(redirect.headers['cache-control']).toContain('no-store');
    });
  });

  describe('/api/vitals', () => {
    const report = {
      name: 'LCP',
      value: 1200.5,
      rating: 'good',
      delta: 1200.5,
      id: 'v5-1700000000000-1234567890123',
      navigationType: 'navigate',
      page: '/dashboard',
      userAgent: 'Mozilla/5.0',
      timestamp: '2026-01-01T00:00:00.000Z',
    };

    it('lets a browser on another origin read the beacon response, and only that', async () => {
      // sendBeacon is a no-cors request: with the default same-origin policy the
      // browser reports every beacon as a blocked response in the console
      const beacon = await send('post', '/api/vitals')
        .set('Content-Type', 'text/plain;charset=UTF-8')
        .send(JSON.stringify(report))
        .expect(204);
      expect(beacon.headers['cross-origin-resource-policy']).toBe('cross-origin');

      const other = await send('get', '/api/health').expect(200);
      expect(other.headers['cross-origin-resource-policy']).toBe('same-origin');
    });

    it('records reports sent as JSON and by sendBeacon', async () => {
      const admin = await createUser('free', 'admin');

      await send('post', '/api/vitals').send(report).expect(204);
      await send('post', '/api/vitals')
        .set('Content-Type', 'text/plain;charset=UTF-8')
        .send(JSON.stringify({ ...report, value: 5000, rating: 'poor' }))
        .expect(204);

      const res = await send('get', '/api/vitals', admin.auth).expect(200);
      expect(res.body.data.vitals).toEqual({
        LCP: { count: 2, p75: 5000, ratings: { good: 1, 'needs-improvement': 0, poor: 1 } },
      });
    });

    it('shows the aggregates to administrators only', async () => {
      const user = await createUser();
      await send('get', '/api/vitals').expect(401);
      await send('get', '/api/vitals', user.auth).expect(403);
    });

    it.each([
      ['an unknown metric', { ...report, name: 'constructor' }],
      ['a negative value', { ...report, value: -1 }],
      ['an excessive value', { ...report, value: 600001 }],
      ['a non-numeric value', { ...report, value: 'fast' }],
      ['an unknown rating', { ...report, rating: '__proto__' }],
      ['an id with line breaks', { ...report, id: 'v5\ninjected' }],
      ['an overlong page', { ...report, page: `/${'a'.repeat(2048)}` }],
      ['an array', [report]],
      ['an empty object', {}],
    ])('rejects %s', async (_description, body) => {
      await send('post', '/api/vitals').send(body).expect(400);
      expect(metricsService.getWebVitals()).toEqual({});
    });

    it('rejects a missing body and malformed beacon JSON', async () => {
      await send('post', '/api/vitals').expect(400);
      await send('post', '/api/vitals').set('Content-Type', 'text/plain').send('{oops').expect(400);
    });

    it('rejects oversized reports', async () => {
      const oversized = JSON.stringify({ ...report, padding: 'x'.repeat(9000) });
      await send('post', '/api/vitals').type('json').send(oversized).expect(413);
      await send('post', '/api/vitals').type('text/plain').send(oversized).expect(413);
    });

    it.each(['application/json', 'text/plain'])(
      'does not let a %s body avoid the size limit by omitting its length',
      async (contentType) => {
        const server = app.listen(0);
        try {
          const { port } = server.address() as AddressInfo;
          const body = new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(JSON.stringify({ ...report, padding: 'x'.repeat(9000) }))
              );
              controller.close();
            },
          });
          const response = await fetch(`http://127.0.0.1:${port}/api/vitals`, {
            method: 'POST',
            headers: { 'Content-Type': contentType, 'X-Forwarded-For': clientIp },
            body,
            duplex: 'half',
          } as RequestInit);

          expect(response.status).toBe(411);
          expect(metricsService.getWebVitals()).toEqual({});
        } finally {
          server.closeAllConnections();
          await new Promise((resolve) => server.close(resolve));
        }
      }
    );

    it('does not accept compressed reports', async () => {
      await send('post', '/api/vitals')
        .type('json')
        .set('Content-Encoding', 'gzip')
        .serialize((body) => body as unknown as string)
        .send(gzipSync(JSON.stringify(report)) as unknown as string)
        .expect(415);
    });

    it('limits reports per client', async () => {
      for (let i = 0; i < 120; i++) {
        await send('post', '/api/vitals').send(report).expect(204);
      }
      const limited = await send('post', '/api/vitals').send(report).expect(429);
      expect(limited.body.error.code).toBe('VITALS_LIMIT_EXCEEDED');

      await send('post', '/api/vitals').set('X-Forwarded-For', '10.1.0.2').send(report).expect(204);
    });
  });

  describe('/api/qr', () => {
    const url = 'https://example.com';

    it('generates PNG, SVG and data URL output', async () => {
      const { auth } = await createUser();

      const png = await send('post', '/api/qr/generate', auth).send({ url, size: 200 }).expect(200);
      expect(png.headers['content-type']).toBe('image/png');
      // The width is stored in bytes 16-19 of a PNG file
      expect((png.body as Buffer).readUInt32BE(16)).toBe(200);

      const svg = await send('post', '/api/qr/generate', auth).send({ url, format: 'svg' }).expect(200);
      expect(svg.headers['content-type']).toContain('image/svg+xml');

      const base64 = await send('post', '/api/qr/generate', auth)
        .send({ url, format: 'base64' })
        .expect(200);
      expect(base64.body.data.qrCode).toMatch(/^data:image\/png;base64,/);
    });

    it('rejects invalid URLs and options', async () => {
      const { auth } = await createUser();
      const invalid = [
        {},
        { url: 'javascript:alert(1)' },
        { url: { $ne: null } },
        { url: `${url}/${'a'.repeat(2048)}` },
        { url, size: 63 },
        { url, size: 1025 },
        { url, margin: 11 },
        { url, errorCorrectionLevel: 'X' },
        { url, format: 'gif' },
        { url, format: 'svg', size: 200 },
        // Within the URL limit, but more than level H can hold
        { url: `${url}/${'a'.repeat(1500)}`, errorCorrectionLevel: 'H' },
      ];

      for (const body of invalid) {
        await send('post', '/api/qr/generate', auth).send(body).expect(400);
      }
    });

    it('serves every plan, signed in, and follows the feature switch', async () => {
      const free = await createUser('free');
      const business = await createUser('business');

      await send('post', '/api/qr/generate').send({ url }).expect(401);
      await send('post', '/api/qr/generate', free.auth).send({ url }).expect(200);
      await send('post', '/api/qr/generate', business.auth).send({ url }).expect(200);

      process.env.QR_CODE_ENABLED = 'false';
      await send('post', '/api/qr/generate', business.auth).send({ url }).expect(503);
    });

    it('renders links for their owner only', async () => {
      const owner = await createUser();
      const stranger = await createUser();
      const link = await createLink(owner.id);
      const anonymousLink = await createLink();
      const path = `/api/qr/links/${link._id}`;

      const png = await send('get', `${path}?size=128`, owner.auth).expect(200);
      expect((png.body as Buffer).readUInt32BE(16)).toBe(128);

      await send('get', `${path}?size=1`, owner.auth).expect(400);
      await send('get', '/api/qr/links/not-an-id', owner.auth).expect(400);
      await send('get', path).expect(401);
      await send('get', path, stranger.auth).expect(404);
      await send('get', `/api/qr/links/${anonymousLink._id}`, stranger.auth).expect(404);
    });

    it('limits requests per user', async () => {
      const user = await createUser();
      const neighbour = await createUser();

      for (let i = 0; i < 60; i++) {
        await send('post', '/api/qr/generate', user.auth).send({}).expect(400);
      }
      await send('post', '/api/qr/generate', user.auth).send({}).expect(429);
      await send('post', '/api/qr/generate', neighbour.auth).send({}).expect(400);
    });
  });

  describe('/api/batch', () => {
    const ids = (...links: ILinkDocument[]): string[] => links.map((link) => String(link._id));

    it.each(['status', 'tags', 'delete'])('requires authentication for %s', async (operation) => {
      await send('post', `/api/batch/links/${operation}`).send({}).expect(401);
    });

    it('reports partial failure per link, in request order', async () => {
      const user = await createUser();
      const link = await createLink(user.id, { tags: ['a'] });
      const full = await createLink(user.id, { tags: [...'0123456789'] });
      const linkIds = [...ids(full), String(new Types.ObjectId()), ...ids(link)];

      const res = await send('post', '/api/batch/links/tags', user.auth)
        .send({ linkIds, tags: ['a', 'b'] })
        .expect(200);

      expect(res.body.data).toMatchObject({ total: 3, succeeded: 1, failed: 2 });
      expect(res.body.data.results).toEqual([
        { linkId: linkIds[0], success: false, error: expect.objectContaining({ code: 'ValidationError' }) },
        { linkId: linkIds[1], success: false, error: expect.objectContaining({ code: 'NotFoundError' }) },
        { linkId: linkIds[2], success: true },
      ]);
      expect([...(await Link.findById(link._id))!.tags]).toEqual(['a', 'b']);
      expect((await Link.findById(full._id))!.tags).toHaveLength(10);
    });

    it.each([
      ['status', { isActive: false }],
      ['tags', { tags: ['taken-over'] }],
      ['delete', { hard: true }],
    ])('%s never touches links the caller does not own', async (operation, body) => {
      const user = await createUser();
      const stranger = await createUser();
      const foreign = [await createLink(stranger.id), await createLink()];

      const res = await send('post', `/api/batch/links/${operation}`, user.auth)
        .send({ linkIds: ids(...foreign), ...body })
        .expect(200);

      expect(res.body.data).toMatchObject({ succeeded: 0, failed: 2 });
      for (const { _id } of foreign) {
        const link = await Link.findById(_id);
        expect(link!.isActive).toBe(true);
        expect(link!.tags).toHaveLength(0);
      }
    });

    it('sets the status explicitly and counts a repeated ID once', async () => {
      const user = await createUser();
      const active = await createLink(user.id);
      const inactive = await createLink(user.id, { isActive: false });

      const res = await send('post', '/api/batch/links/status', user.auth)
        .send({ linkIds: [...ids(active, inactive), ...ids(active)], isActive: true })
        .expect(200);

      expect(res.body.data).toMatchObject({ total: 2, succeeded: 2, failed: 0 });
      expect(await Link.countDocuments({ userId: user.id, isActive: true })).toBe(2);
    });

    it('does not activate more links than the plan allows', async () => {
      // The free plan allows 50 active links, so two more fit
      const user = await createUser('free', 'user', { linksCreated: 48 });
      const links: ILinkDocument[] = [];
      for (let i = 0; i < 6; i++) {
        links.push(await createLink(user.id, { isActive: false }));
      }

      const res = await send('post', '/api/batch/links/status', user.auth)
        .send({ linkIds: ids(...links), isActive: true })
        .expect(200);

      expect(res.body.data).toMatchObject({ succeeded: 2, failed: 4 });
      expect(await Link.countDocuments({ userId: user.id, isActive: true })).toBe(2);
    });

    it('deactivates by default and deletes permanently on request', async () => {
      const user = await createUser();
      const link = await createLink(user.id);

      await send('post', '/api/batch/links/delete', user.auth).send({ linkIds: ids(link) }).expect(200);
      expect((await Link.findById(link._id))!.isActive).toBe(false);

      await send('post', '/api/batch/links/delete', user.auth)
        .send({ linkIds: ids(link), hard: true })
        .expect(200);
      expect(await Link.findById(link._id)).toBeNull();
    });

    it('rejects invalid and oversized batches', async () => {
      const user = await createUser();
      const id = String(new Types.ObjectId());

      for (const linkIds of [undefined, [], ['nope'], [{ $ne: null }], Array(101).fill(id)]) {
        await send('post', '/api/batch/links/status', user.auth)
          .send({ linkIds, isActive: true })
          .expect(400);
      }
      await send('post', '/api/batch/links/status', user.auth)
        .send({ linkIds: Array(100).fill(id), isActive: true })
        .expect(200);
    });

    it('limits requests per user', async () => {
      const user = await createUser();
      const neighbour = await createUser();

      for (let i = 0; i < 30; i++) {
        await send('post', '/api/batch/links/status', user.auth).send({}).expect(400);
      }
      await send('post', '/api/batch/links/status', user.auth).send({}).expect(429);
      await send('post', '/api/batch/links/status', neighbour.auth).send({}).expect(400);
    });
  });

  describe('paginateWithCursor on MongoDB', () => {
    const userId = new Types.ObjectId();

    const collect = async (
      query: Record<string, unknown>,
      options: CursorPaginationOptions
    ): Promise<string[]> => {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page: CursorPaginationResult<ILinkDocument> = await paginateWithCursor(Link, query, {
          ...options,
          cursor,
          limit: 2,
        });
        seen.push(...page.data.map((link) => String(link._id)));
        cursor = page.pagination.nextCursor;
      } while (cursor && seen.length < 50);
      return seen;
    };

    const seedLinks = async (): Promise<void> => {
      const sameMoment = new Date('2025-01-01');
      for (let i = 0; i < 11; i++) {
        await createLink(userId, {
          createdAt: i < 6 ? sameMoment : new Date(2025, 2, i),
          clicks: i % 4,
          title: i % 3 === 0 ? undefined : `Title ${i % 2}`,
        });
      }
      await createLink(new Types.ObjectId());
    };

    it.each(
      ['createdAt', 'clicks', 'title', '_id'].flatMap((sortField) =>
        (['asc', 'desc'] as const).map((sortOrder) => ({ sortField, sortOrder }))
      )
    )('visits every document once by $sortField $sortOrder', async ({ sortField, sortOrder }) => {
      await seedLinks();
      const expected = await Link.find({ userId })
        .sort({ [sortField]: sortOrder })
        .sort({ _id: sortOrder })
        .lean();
      expect(expected).toHaveLength(11);

      const expectedIds = expected.map((link) => String(link._id));
      expect(await collect({ userId }, { sortField, sortOrder })).toEqual(expectedIds);

      // getUserLinksCursor() filters with $or when searching
      const search = { userId, $or: [{ slug: /platform/ }, { title: /Title/ }] };
      expect(await collect(search, { sortField, sortOrder })).toEqual(expectedIds);
    });

    it.each([undefined, null, ''])('starts at the first page for cursor %p', async (cursor) => {
      await seedLinks();

      const { data, pagination } = await paginateWithCursor(
        Link,
        { userId },
        { cursor, limit: 5, sortField: 'createdAt' }
      );

      expect(data).toHaveLength(5);
      expect(pagination).toMatchObject({ hasPrev: false, prevCursor: null, hasNext: true });
      expect(pagination.nextCursor).toEqual(expect.any(String));
    });

    it('ignores cursors that are tampered with or belong to another sort', async () => {
      await seedLinks();
      const forge = (content: Record<string, unknown>): string =>
        Buffer.from(JSON.stringify({ id: String(userId), ...content })).toString('base64url');

      for (const cursor of [
        forge({ f: 'clicks', v: { $gt: 0 } }),
        forge({ f: 'clicks', v: 'not a number' }),
        forge({ f: 'createdAt', d: true, v: '2025-01-01' }),
        encodeCursor(new Types.ObjectId()),
      ]) {
        const { data, pagination } = await paginateWithCursor(
          Link,
          { userId },
          { cursor, sortField: 'clicks' }
        );
        expect(data).toHaveLength(11);
        expect(pagination.hasPrev).toBe(false);
      }
    });
  });

  describe('cached copies of links in a batch', () => {
    it.each([
      ['status', { isActive: false }],
      ['delete', { hard: false }],
      ['delete', { hard: true }],
    ])('are gone after POST /links/%s with %j', async (operation, body) => {
      const user = await createUser();
      const links = [await createLink(user.id), await createLink(user.id)];
      const untouched = await createLink(user.id);
      useFakeRedis();
      for (const link of [...links, untouched]) {
        await CacheService.setCachedLink(link.slug, link.toObject() as unknown as Record<string, unknown>);
        await linkService.getLinkById(String(link._id), user.id); // caches the copy by ID
        expect(await CacheService.getCachedLink(link.slug)).toMatchObject({ slug: link.slug });
      }

      const res = await send('post', `/api/batch/links/${operation}`, user.auth)
        .send({ linkIds: links.map((link) => link._id), ...body })
        .expect(200);
      expect(res.body.data.succeeded).toBe(2);

      for (const link of links) {
        expect(await CacheService.getCachedLink(link.slug)).toBeNull();
        const current = linkService.getLinkById(String(link._id), user.id);
        if ('hard' in body && body.hard) await expect(current).rejects.toThrow('not found');
        else expect((await current).isActive).toBe(false);
      }
      expect(await CacheService.getCachedLink(untouched.slug)).not.toBeNull();
    });
  });

  describe('POST /api/batch/links/import', () => {
    const path = '/api/batch/links/import';
    const rows = (count: number, name = 'row') =>
      Array.from({ length: count }, (_, i) => ({ originalUrl: `https://example.com/${name}/${i}` }));

    /** A free user (50 links) with this many links left, and the links to match */
    const createUserWithSlots = async (slots: number): Promise<TestUser> => {
      const used = 50 - slots;
      const user = await createUser('free', 'user', { linksCreated: used });
      await Promise.all(Array.from({ length: used }, () => createLink(user.id)));
      return user;
    };

    const expectFullQuota = async (user: TestUser): Promise<void> => {
      expect(await Link.countDocuments({ userId: user.id, isActive: true })).toBe(50);
      expect((await User.findById(user.id))?.quota.linksCreated).toBe(50);
    };

    it('requires authentication', async () => {
      await send('post', path).send({ links: rows(1) }).expect(401);
    });

    it('creates links for the caller with all fields', async () => {
      const user = await createUser();
      const expiresAt = new Date(Date.now() + 1e8).toISOString();

      const res = await send('post', path, user.auth)
        .send({
          links: [
            {
              originalUrl: 'https://example.com/full',
              customSlug: 'imported-link',
              title: 'Title',
              description: 'Description',
              tags: ['a', 'b'],
              expiresAt,
            },
            // What a spreadsheet with empty cells turns into
            { originalUrl: 'https://example.com/bare', customSlug: '', title: '', tags: null, expiresAt: '' },
          ],
        })
        .expect(200);

      expect(res.body.data).toMatchObject({ total: 2, succeeded: 2, failed: 0 });
      const [full, bare] = res.body.data.results;
      expect(full).toEqual({
        index: 0,
        success: true,
        linkId: expect.any(String),
        slug: 'imported-link',
        shortUrl: expect.stringMatching(/\/imported-link$/),
      });
      const link = await Link.findById(full.linkId).lean();
      expect(link).toMatchObject({ title: 'Title', description: 'Description', tags: ['a', 'b'], isActive: true });
      expect(String(link?.userId)).toBe(user.id);
      expect(link?.expiresAt?.toISOString()).toBe(expiresAt);
      expect(bare.success).toBe(true);
      expect((await User.findById(user.id))?.quota.linksCreated).toBe(2);
    });

    it('does not fetch the imported pages, unlike single creation', async () => {
      const user = await createUser();
      const extract = jest.spyOn(linkService, 'extractMetadata').mockResolvedValue({ ogTitle: 'Fetched' });

      await send('post', path, user.auth).send({ links: rows(3) }).expect(200);
      expect(extract).not.toHaveBeenCalled();

      await linkService.shortenUrl(user.id, { originalUrl: 'https://example.com/single' });
      expect(extract).toHaveBeenCalledTimes(1);
    });

    it('reports bad rows without failing the good ones', async () => {
      const [user, other] = [await createUser(), await createUser()];
      const taken = await createLink(other.id);

      const res = await send('post', path, user.auth)
        .send({
          links: [
            { originalUrl: 'javascript:alert(1)' },
            { originalUrl: 'ftp://example.com/file' },
            { title: 'No URL' },
            'https://example.com/not-an-object',
            { originalUrl: 'https://example.com/a', customSlug: taken.slug },
            { originalUrl: 'https://example.com/b', customSlug: 'Not a slug!' },
            { originalUrl: 'https://example.com/c', expiresAt: '2001-01-01' },
            { originalUrl: 'https://example.com/d', password: 'secret' },
            { originalUrl: 'https://example.com/e' },
          ],
        })
        .expect(200);

      expect(res.body.data).toMatchObject({ total: 9, succeeded: 1, failed: 8 });
      const { results } = res.body.data;
      expect(results.map((result: { index: number }) => result.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
      expect(results[4].error.code).toBe('ConflictError');
      expect(results[7].error).toEqual({
        code: 'ValidationError',
        message: expect.stringContaining('password'),
      });
      expect(results[8].success).toBe(true);
      expect(await Link.countDocuments({ userId: user.id })).toBe(1);
      expect((await User.findById(user.id))?.quota.linksCreated).toBe(1);
    });

    it('reports a link the user already has as a duplicate, without using quota', async () => {
      const user = await createUser('pro', 'user', { linksCreated: 1 });
      const existing = await createLink(user.id, { title: 'Original' });

      const res = await send('post', path, user.auth)
        .send({
          links: [
            { originalUrl: existing.originalUrl },
            { originalUrl: 'https://example.com/twice' },
            { originalUrl: 'https://example.com/twice' },
          ],
        })
        .expect(200);

      const [known, first, second] = res.body.data.results;
      expect(known).toMatchObject({ success: true, duplicate: true, linkId: String(existing._id) });
      expect(first.duplicate).toBeUndefined();
      expect(second).toMatchObject({ success: true, duplicate: true, linkId: first.linkId });
      expect((await Link.findById(existing._id))?.title).toBe('Original');
      expect(await Link.countDocuments({ userId: user.id })).toBe(2);
      expect((await User.findById(user.id))?.quota.linksCreated).toBe(2);
    });

    it('creates the link a row asks for when the link the user has is not it', async () => {
      const user = await createUser('pro', 'user', { linksCreated: 1 });
      const existing = await createLink(user.id, { title: 'Original' });
      const { originalUrl } = existing;

      const res = await send('post', path, user.auth)
        .send({
          links: [
            { originalUrl, customSlug: 'imported-promo' },
            { originalUrl, title: 'Changed' },
            { originalUrl, title: 'Original' },
            { originalUrl, customSlug: 'imported-promo' },
          ],
        })
        .expect(200);

      const [named, retitled, same, namedAgain] = res.body.data.results;
      expect(named).toMatchObject({ success: true, slug: 'imported-promo' });
      expect(retitled.success).toBe(true);
      for (const created of [named, retitled]) {
        expect(created.duplicate).toBeUndefined();
        expect(created.linkId).not.toBe(String(existing._id));
      }
      expect((await Link.findById(retitled.linkId))?.title).toBe('Changed');
      expect(same).toMatchObject({ success: true, duplicate: true, linkId: String(existing._id) });
      expect(namedAgain).toMatchObject({ success: true, duplicate: true, linkId: named.linkId });
      expect((await Link.findById(existing._id))?.title).toBe('Original');
      expect(await Link.countDocuments({ userId: user.id })).toBe(3);
      expect((await User.findById(user.id))?.quota.linksCreated).toBe(3);
    });

    it('creates exactly as many links as the quota allows', async () => {
      const user = await createUserWithSlots(3);
      const checkQuota = jest.spyOn(linkService, 'checkQuota');

      const res = await send('post', path, user.auth).send({ links: rows(20) }).expect(200);

      expect(res.body.data).toMatchObject({ total: 20, succeeded: 3, failed: 17 });
      const { results } = res.body.data;
      expect(results.slice(0, 3).every((result: { success: boolean }) => result.success)).toBe(true);
      for (const result of results.slice(3)) {
        expect(result.error).toEqual({
          code: 'QUOTA_EXCEEDED',
          message: expect.stringContaining('limit of 50 links'),
        });
      }
      // The rows after the first refusal were not attempted
      expect(checkQuota.mock.calls.length).toBeLessThanOrEqual(5);
      await expectFullQuota(user);
    });

    it('does not exceed the quota with simultaneous imports', async () => {
      const user = await createUserWithSlots(5);

      const responses = await Promise.all(
        ['x', 'y', 'z'].map((name) => send('post', path, user.auth).send({ links: rows(5, name) }))
      );

      const succeeded = responses.map((res) => res.body.data.succeeded);
      expect(succeeded.reduce((sum, count) => sum + count, 0)).toBe(5);
      await expectFullQuota(user);
    });

    it('accepts 1 to 100 rows', async () => {
      const user = await createUser();
      // Drawing a QR code takes about 20 ms in Node.js but up to 750 ms inside Jest
      process.env.QR_CODE_ENABLED = 'false';

      await send('post', path, user.auth).send({}).expect(400);
      await send('post', path, user.auth).send({ links: [] }).expect(400);
      await send('post', path, user.auth).send({ links: rows(101) }).expect(400);
      const res = await send('post', path, user.auth).send({ links: rows(100) }).expect(200);
      expect(res.body.data.succeeded).toBe(100);
    });

    it('allows 5 imports a minute per user', async () => {
      const [user, other] = [await createUser(), await createUser()];
      for (let i = 0; i < 5; i++) {
        await send('post', path, user.auth).send({ links: rows(1) }).expect(200);
      }
      const limited = await send('post', path, user.auth).send({ links: rows(1) }).expect(429);
      expect(limited.body.error.code).toBe('IMPORT_LIMIT_EXCEEDED');
      await send('post', path, other.auth).send({ links: rows(1) }).expect(200);
    });
  });

  describe('GET /api/batch/links/export', () => {
    const path = '/api/batch/links/export';
    const HEADER =
      'slug,shortUrl,originalUrl,title,description,tags,clicks,isActive,expiresAt,maxClicks,createdAt,updatedAt';

    it('requires authentication', async () => {
      await send('get', path).expect(401);
    });

    it("exports the caller's links only, newest first", async () => {
      const [user, other] = [await createUser(), await createUser()];
      const older = await createLink(user.id, { createdAt: new Date('2026-01-01') });
      const newer = await createLink(user.id, { createdAt: new Date('2026-02-01') });
      const foreign = await createLink(other.id);
      await createLink();

      const all = await send('get', `${path}?format=json`, user.auth).expect(200);
      expect(all.body.data.map((link: { slug: string }) => link.slug)).toEqual([newer.slug, older.slug]);
      expect(all.body.metadata).toEqual({ totalRecords: 2, recordsInFile: 2, truncated: false });

      const some = await send(
        'get',
        `${path}?format=json&linkIds=${older._id},${foreign._id}`,
        user.auth
      ).expect(200);
      expect(some.body.data.map((link: { slug: string }) => link.slug)).toEqual([older.slug]);
    });

    it('never contains secrets or internal fields', async () => {
      const user = await createUser();
      await createLink(user.id, {
        password: 'secret',
        qrCode: 'data:image/png;base64,internal',
        moderation: { isFlagged: true, flagNote: 'internal' },
        metadata: { ogTitle: 'internal' },
      });

      const csv = await send('get', path, user.auth).expect(200);
      const json = await send('get', `${path}?format=json`, user.auth).expect(200);

      expect(csv.text.split('\r\n')[0]).toBe(HEADER);
      expect(Object.keys(json.body.data[0])).toEqual(HEADER.split(','));
      for (const text of [csv.text, json.text]) {
        expect(text).not.toMatch(/secret|\$2[aby]\$|internal|password|userId/);
        expect(text).not.toContain(user.id);
      }
      await send('get', `${path}?fields=slug,password`, user.auth).expect(400);
    });

    it('neutralises formulas and quotes special characters in CSV', async () => {
      const user = await createUser();
      await createLink(user.id, {
        title: '=1+1',
        description: '-2, "quoted"\nline',
        tags: ['@x', 'y'],
        createdAt: new Date('2026-01-01'),
      });

      const res = await send('get', `${path}?fields=title,description,tags,clicks,createdAt`, user.auth).expect(200);

      expect(res.headers['content-type']).toMatch('text/csv');
      expect(res.headers['content-disposition']).toMatch(/^attachment; filename="links-[\d-]+\.csv"$/);
      expect(res.headers['x-export-truncated']).toBe('false');
      expect(res.text).toBe(
        `title,description,tags,clicks,createdAt\r\n'=1+1,"'-2, ""quoted""\nline","'@x,y",0,2026-01-01T00:00:00.000Z\r\n`
      );
    });

    it('stops at 25,000 links and says so', async () => {
      const user = await createUser('enterprise');
      await Link.collection.insertMany(
        Array.from({ length: 25001 }, (_, i) => ({
          slug: `bulk-${i}`,
          userId: new Types.ObjectId(user.id),
          createdAt: new Date(i),
        }))
      );

      const res = await send('get', `${path}?format=json&fields=slug`, user.auth).expect(200);

      expect(res.body.data).toHaveLength(25000);
      expect(res.body.data[0]).toEqual({ slug: 'bulk-25000' });
      expect(res.body.metadata).toEqual({ totalRecords: 25001, recordsInFile: 25000, truncated: true });
      expect(res.headers['x-export-truncated']).toBe('true');
      expect(res.headers['content-disposition']).toContain('-truncated.json');
    });

    it('rejects invalid parameters', async () => {
      const user = await createUser();
      const id = String(new Types.ObjectId());

      for (const query of [
        'format=xml',
        'linkIds=',
        'linkIds=abc',
        `linkIds=${id},,${id}`,
        `linkIds=${id}&linkIds=${id}`,
        `linkIds=${Array(101).fill(id).join(',')}`,
      ]) {
        await send('get', `${path}?${query}`, user.auth).expect(400);
      }
    });
  });

  describe('cache warming on MongoDB', () => {
    it('loads the most clicked links that can be redirected', async () => {
      (redis.isRedisAvailable as jest.Mock).mockReturnValue(true);
      const cache = jest.spyOn(CacheService, 'setCachedLink').mockResolvedValue(undefined);

      const popular = await createLink(undefined, { clicks: 20 });
      const modest = await createLink(undefined, { clicks: 10, expiresAt: new Date(Date.now() + 1e7) });
      await createLink(undefined, { clicks: 0 });
      await createLink(undefined, { clicks: 30, isActive: false });
      await createLink(undefined, { clicks: 30, password: 'secret' });
      await createLink(undefined, { clicks: 30, expiresAt: new Date(Date.now() - 1000) });
      await createLink(undefined, { clicks: 30, moderation: { isFlagged: true } });

      await warmCacheOnStartup();

      expect(cache.mock.calls.map(([slug]) => slug)).toEqual([popular.slug, modest.slug]);
      expect(cache.mock.calls[0][1]).toMatchObject({
        originalUrl: popular.originalUrl,
        shortUrl: popular.shortUrl,
        isActive: true,
        clicks: 20,
      });
    });

    it('writes the same entry as a redirect does, and none for banned owners', async () => {
      (redis.isRedisAvailable as jest.Mock).mockReturnValue(true);
      const [user, banned] = [await createUser(), await createUser()];
      await User.updateOne({ _id: banned.id }, { isBanned: true });
      const extra = {
        clicks: 5,
        title: 'Title',
        description: 'Description',
        metadata: { ogTitle: 'Preview', ogImage: 'https://example.com/image.png' },
        expiresAt: new Date(Date.now() + 1e7),
        maxClicks: 1000,
      };
      const links = [await createLink(user.id, extra), await createLink(undefined, { clicks: 5 })];
      await createLink(banned.id, extra);

      const warmed = useFakeRedis();
      await warmCacheOnStartup();

      const redirected = useFakeRedis();
      const entries = new Map<string, string>();
      for (const link of links) {
        await send('get', `/${link.slug}`);
        for (const [key, value] of redirected) if (!entries.has(key)) entries.set(key, value);
      }
      expect(entries.size).toBe(2);
      const parse = (store: Map<string, string>) =>
        Object.fromEntries([...store].map(([key, value]) => [key, JSON.parse(value)]));
      expect(parse(warmed)).toEqual(parse(entries));
    });
  });
});
