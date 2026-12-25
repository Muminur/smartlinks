import express from 'express';
import request from 'supertest';
import linkRoutes from '../../../../src/routes/link.routes';
import { errorHandler } from '../../../../src/middleware/errorMiddleware';
import { authService } from '../../../../src/services/auth.service';
import { linkService } from '../../../../src/services/link.service';
import Link from '../../../../src/models/link.model';
import User from '../../../../src/models/user.model';
import { seedUser } from '../../../helpers/db.helper';

const EMAIL = 'hardening-cursor@example.com';
const FREE_LIMIT = 50;
let userId: string;

const count = async () => (await User.findById(userId))?.quota.linksCreated;
const activeLinks = () => Link.countDocuments({ userId, isActive: true });

/** Create real links and set the counter to the number of active ones. */
const fill = async (active: number, inactive = 0) => {
  const docs = Array.from({ length: active + inactive }, (_, i) => ({
    slug: `fill-${i}`,
    originalUrl: `https://example.com/fill/${i}`,
    shortUrl: `https://short.test/fill-${i}`,
    userId,
    isActive: i < active,
  }));
  const created = await Link.insertMany(docs);
  await User.updateOne({ _id: userId }, { 'quota.linksCreated': active });
  return created.slice(active).map((link) => String(link._id));
};

const succeeded = (results: PromiseSettledResult<unknown>[]) =>
  results.filter((result) => result.status === 'fulfilled').length;

const refusals = (results: PromiseSettledResult<unknown>[]) =>
  results.flatMap((result) => (result.status === 'rejected' ? [result.reason.statusCode] : []));

beforeEach(async () => {
  await Link.deleteMany({});
  await User.deleteMany({ email: EMAIL });
  userId = String((await seedUser({ email: EMAIL }))._id);
  jest.spyOn(linkService, 'extractMetadata').mockResolvedValue({});
});

describe('cursor pagination over HTTP (item J)', () => {
  it('walks every page exactly once, starting from an empty cursor', async () => {
    jest.spyOn(authService, 'verifyAccessToken').mockReturnValue({ id: userId } as any);
    const app = express().use('/api/links', linkRoutes).use(errorHandler);
    await fill(7);

    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null = '';
    while (cursor !== null && sizes.length < 10) {
      const res: request.Response = await request(app)
        .get('/api/links')
        .query({ cursor, limit: 3 })
        .set('Authorization', 'Bearer token');
      expect(res.status).toBe(200);
      seen.push(...res.body.data.data.map((link: { slug: string }) => link.slug));
      sizes.push(res.body.data.data.length);
      cursor = res.body.data.pagination.nextCursor;
    }

    expect(sizes).toEqual([3, 3, 1]);
    expect(new Set(seen).size).toBe(7);
  });

  it('without a cursor parameter the page-based format is unchanged', async () => {
    jest.spyOn(authService, 'verifyAccessToken').mockReturnValue({ id: userId } as any);
    const app = express().use('/api/links', linkRoutes).use(errorHandler);
    await fill(1);
    const res = await request(app).get('/api/links').set('Authorization', 'Bearer token');
    expect(res.body.data.pagination).toMatchObject({ currentPage: 1, totalItems: 1 });
  });
});

describe('plan limit under concurrency (item K)', () => {
  const create = (n: number) =>
    linkService.shortenUrl(userId, { originalUrl: `https://example.com/new/${n}`, customSlug: `new-${n}` });

  it('two slots left, six simultaneous creations: two succeed', async () => {
    await fill(FREE_LIMIT - 2);
    const results = await Promise.allSettled([1, 2, 3, 4, 5, 6].map(create));
    expect(succeeded(results)).toBe(2);
    expect(refusals(results)).toEqual([403, 403, 403, 403]);
    expect(await activeLinks()).toBe(FREE_LIMIT);
    expect(await count()).toBe(FREE_LIMIT);
  });

  it.each([
    ['toggle', (id: string) => linkService.toggleLinkStatus(id, userId)],
    ['update', (id: string) => linkService.updateLink(id, userId, { isActive: true })],
  ])('two slots left, six simultaneous activations by %s: two succeed', async (_name, activate) => {
    const inactive = await fill(FREE_LIMIT - 2, 6);
    const results = await Promise.allSettled(inactive.map(activate));
    expect(succeeded(results)).toBe(2);
    expect(await activeLinks()).toBe(FREE_LIMIT);
    expect(await count()).toBe(FREE_LIMIT);
  });

  it('creations and activations share the same slots', async () => {
    const inactive = await fill(FREE_LIMIT - 2, 3);
    const results = await Promise.allSettled([
      ...[1, 2, 3].map(create),
      ...inactive.map((id) => linkService.toggleLinkStatus(id, userId)),
    ]);
    expect(succeeded(results)).toBe(2);
    expect(await activeLinks()).toBe(FREE_LIMIT);
    expect(await count()).toBe(FREE_LIMIT);
  });

  it('activating one link several times at once takes one slot', async () => {
    const [id] = await fill(5, 1);
    await Promise.allSettled(
      [1, 2, 3].map(() => linkService.updateLink(id, userId, { isActive: true }))
    );
    expect(await count()).toBe(await activeLinks());
  });

  it('releases the slot when the link cannot be written', async () => {
    const [id] = await fill(5, 1);
    jest.spyOn(Link.prototype, 'save').mockRejectedValue(new Error('write failed'));
    await expect(create(1)).rejects.toThrow('write failed');
    await expect(linkService.updateLink(id, userId, { isActive: true })).rejects.toThrow('write failed');
    jest.spyOn(Link, 'updateOne').mockRejectedValue(new Error('update failed'));
    await expect(linkService.toggleLinkStatus(id, userId)).rejects.toThrow('update failed');
    expect(await count()).toBe(5);
  });

  it('enterprise has no limit', async () => {
    await User.updateOne({ _id: userId }, { 'plan.type': 'enterprise', 'quota.linksCreated': 1000000 });
    await create(1);
    expect(await count()).toBe(1000001);
  });
});

describe('link indexes (item L)', () => {
  it('serves "most clicked active links" from one compound index', () => {
    const keys = Link.schema.indexes().map(([fields]) => JSON.stringify(fields));
    expect(keys).toContain(JSON.stringify({ isActive: 1, clicks: -1 }));
    expect(keys).not.toContain(JSON.stringify({ isActive: 1 }));
  });

  it('is the index MongoDB picks for the cache-warming query', async () => {
    await Link.init();
    await fill(5);
    const plan: any = await Link.find({ isActive: true, clicks: { $gte: 0 } }).sort({ clicks: -1 }).explain();
    expect(JSON.stringify(plan.queryPlanner.winningPlan)).toContain('isActive_1_clicks_-1');
  });

});
