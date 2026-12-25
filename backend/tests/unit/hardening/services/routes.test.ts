import express, { Router } from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import redirectRoutes from '../../../../src/routes/redirect.routes';
import domainRoutes from '../../../../src/routes/domain.routes';
import websocketRoutes from '../../../../src/routes/websocket.routes';
import { errorHandler } from '../../../../src/middleware/errorMiddleware';
import { authService } from '../../../../src/services/auth.service';
import { domainService } from '../../../../src/services/domain.service';
import { websocketService } from '../../../../src/services/websocket.service';
import Domain from '../../../../src/models/domain.model';
import Link from '../../../../src/models/link.model';

const alice = String(new mongoose.Types.ObjectId());
const bob = String(new mongoose.Types.ObjectId());
const admin = String(new mongoose.Types.ObjectId());

const mount = (path: string, router: Router) => {
  const app = express();
  app.use(path, router);
  app.use(errorHandler);
  return app;
};

/** The bearer token is simply the user id; only the token/user lookup is stubbed. */
const get = (app: express.Express, path: string, as?: string) => {
  const req = request(app).get(path);
  return as ? req.set('Authorization', `Bearer ${as}`) : req;
};

beforeEach(() => {
  jest.spyOn(authService, 'verifyAccessToken').mockImplementation((token) => ({ id: token }) as any);
  jest.spyOn(authService, 'getUserById').mockImplementation(
    async (id) => ({ id, email: `${id}@example.com`, role: id === admin ? 'admin' : 'user' }) as any
  );
});

describe('GET /api/redirect/stats (bug 6)', () => {
  const app = mount('/', redirectRoutes);

  it('rejects anonymous callers', async () => {
    expect((await get(app, '/api/redirect/stats')).status).toBe(401);
  });

  it('rejects non-admin users', async () => {
    expect((await get(app, '/api/redirect/stats', alice)).status).toBe(403);
  });

  it('serves admins', async () => {
    const res = await get(app, '/api/redirect/stats', admin);
    expect(res.status).toBe(200);
    expect(res.body.data.cache).toBeDefined();
  });
});

describe('domain routes (bug 7)', () => {
  const app = mount('/', domainRoutes);

  beforeEach(async () => {
    await Domain.deleteMany({});
    const sslCertificate = { issuer: 'CA', expiresAt: new Date(Date.now() + 86400000), autoRenew: true };
    for (const [domain, userId] of [
      ['alice.example.com', alice],
      ['bob.example.com', bob],
    ]) {
      await Domain.create({
        domain,
        userId,
        verificationToken: `token-${domain}`,
        sslEnabled: true,
        sslCertificate,
      });
    }
  });

  it('/expiring returns only the caller\'s domains', async () => {
    const res = await get(app, '/expiring', alice);
    expect(res.status).toBe(200);
    expect(res.body.data.domains.map((d: any) => d.domain)).toEqual(['alice.example.com']);
    expect(res.body.data.count).toBe(1);
  });

  it('/expiring returns every domain to an admin', async () => {
    const res = await get(app, '/expiring', admin);
    expect(res.body.data.count).toBe(2);
  });

  it('/expiring requires authentication', async () => {
    expect((await get(app, '/expiring')).status).toBe(401);
  });

  it.each(['status', 'analytics', 'expiration'])(
    '/check/%s reaches the availability check, not /:id',
    async (name) => {
      const check = jest
        .spyOn(domainService, 'checkDomainAvailability')
        .mockResolvedValue({ available: false, message: 'Invalid domain' } as any);
      const res = await get(app, `/check/${name}`);
      expect(res.status).toBe(200);
      expect(check).toHaveBeenCalledWith(name);
    }
  );

  it('/:id still works', async () => {
    const domain = await Domain.findOne({ domain: 'alice.example.com' });
    const res = await get(app, `/${domain?._id}`, alice);
    expect(res.status).toBe(200);
    expect(res.body.data.domain.domain).toBe('alice.example.com');
  });
});

describe('GET /link/:linkId/subscribers (bug 10)', () => {
  const app = mount('/', websocketRoutes);
  let owned: string;
  let anonymous: string;

  beforeEach(async () => {
    await Link.deleteMany({});
    const base = { originalUrl: 'https://example.com', shortUrl: 'https://short.test/x' };
    owned = String((await Link.create({ ...base, slug: 'owned', userId: alice }))._id);
    anonymous = String((await Link.create({ ...base, slug: 'anon' }))._id);
    jest.spyOn(websocketService, 'getLinkSubscriberCount').mockReturnValue(3);
  });

  it.each([
    ['the owner', alice],
    ['an admin', admin],
  ])('serves %s', async (_who, as) => {
    const res = await get(app, `/link/${owned}/subscribers`, as);
    expect(res.status).toBe(200);
    expect(res.body.data.subscriberCount).toBe(3);
  });

  it('rejects another user', async () => {
    expect((await get(app, `/link/${owned}/subscribers`, bob)).status).toBe(403);
  });

  it('rejects a non-admin for a link without an owner', async () => {
    expect((await get(app, `/link/${anonymous}/subscribers`, bob)).status).toBe(403);
  });

  it('answers 404 for an unknown link and 400 for a malformed id', async () => {
    const unknown = String(new mongoose.Types.ObjectId());
    expect((await get(app, `/link/${unknown}/subscribers`, bob)).status).toBe(404);
    expect((await get(app, '/link/not-an-id/subscribers', bob)).status).toBe(400);
  });
});
