import mongoose from 'mongoose';
import { linkService } from '../../../../src/services/link.service';
import { CacheService } from '../../../../src/services/cache.service';
import { redirectController } from '../../../../src/controllers/redirect.controller';
import {
  deleteLinkController,
  bulkDeleteController,
  updateLinkController,
} from '../../../../src/controllers/link.controller';
import { getRedisClient } from '../../../../src/config/redis';
import Link from '../../../../src/models/link.model';
import * as clickTracking from '../../../../src/middleware/clickTracking.middleware';
import { seedProUser } from '../../../helpers/db.helper';
import { createFakeRedis, run } from '../helpers';

const KEY = 'link:slug:v2:cached-link';
const owner = new mongoose.Types.ObjectId();
const user = { id: String(owner), email: 'o@example.com', role: 'user' };

const visit = (slug = 'cached-link') => run(redirectController, { params: { slug } });

describe('redirect cache consistency (bug 5)', () => {
  let redis: ReturnType<typeof createFakeRedis>;
  let id: string;

  beforeEach(async () => {
    await Link.deleteMany({});
    redis = createFakeRedis();
    (getRedisClient as jest.Mock).mockReturnValue(redis);
    jest.spyOn(clickTracking, 'trackClick').mockResolvedValue(undefined);
    const link = await Link.create({
      slug: 'cached-link',
      originalUrl: 'https://example.com/old',
      shortUrl: 'https://short.test/cached-link',
      userId: owner,
    });
    id = String(link._id);
    expect((await visit()).sent.redirectedTo).toBe('https://example.com/old');
    expect(redis.store.has(KEY)).toBe(true);
  });

  it('update', async () => {
    await linkService.updateLink(id, user.id, { isActive: false });
    expect((await visit()).sent.statusCode).toBe(410);
  });

  it('toggle', async () => {
    await linkService.toggleLinkStatus(id, user.id);
    expect((await visit()).sent.statusCode).toBe(410);
  });

  it.each([
    [false, 410],
    [true, 404],
  ])('delete (hard: %s)', async (hard, status) => {
    await linkService.deleteLink(id, user.id, hard);
    expect((await visit()).sent.statusCode).toBe(status);
  });

  it.each([
    [false, 410],
    [true, 404],
  ])('bulk delete (hard: %s)', async (hard, status) => {
    await linkService.bulkDeleteLinks([id], user.id, hard);
    expect((await visit()).sent.statusCode).toBe(status);
  });

  it('delete through the controller', async () => {
    const { sent } = await run(deleteLinkController, { params: { id }, user });
    expect(sent.statusCode).toBe(200);
    expect((await visit()).sent.statusCode).toBe(410);
  });

  it('bulk delete through the controller', async () => {
    const { sent } = await run(bulkDeleteController, { body: { linkIds: [id] }, user });
    expect(sent.statusCode).toBe(200);
    expect((await visit()).sent.statusCode).toBe(410);
  });

  it('drops both the old and the new slug when the slug changes', async () => {
    redis.store.set('link:slug:v2:renamed-link', '{}');
    const save = Link.prototype.save;
    jest.spyOn(Link.prototype, 'save').mockImplementation(function (this: any) {
      this.slug = 'renamed-link';
      return save.call(this);
    });

    await linkService.updateLink(id, user.id, { title: 'x' });

    expect(redis.store.has(KEY)).toBe(false);
    expect(redis.store.has('link:slug:v2:renamed-link')).toBe(false);
  });

  it('drops entries created by a visit in a different letter case', async () => {
    redis.store.clear();
    expect((await visit('Cached-Link')).sent.redirectedTo).toBe('https://example.com/old');

    await linkService.deleteLink(id, user.id);

    expect((await visit('Cached-Link')).sent.statusCode).toBe(410);
  });

  it('pub/sub invalidation uses the same normalised key', async () => {
    await CacheService.invalidateLinkCacheWithPubSub('CACHED-LINK', user.id);
    expect(redis.store.has(KEY)).toBe(false);
  });

  it('getLinkBySlug caches an entry the redirect can track clicks with', async () => {
    redis.store.clear();
    await linkService.getLinkBySlug('cached-link');
    expect(JSON.parse(redis.store.get(KEY) as string)).toMatchObject({
      _id: id,
      userId: user.id,
      slug: 'cached-link',
      hasPassword: false,
    });
  });

  it('shortenUrl caches an entry the redirect can track clicks with', async () => {
    jest.spyOn(linkService, 'extractMetadata').mockResolvedValue({});
    const link = await linkService.shortenUrl(null, {
      originalUrl: 'https://example.com/new',
      customSlug: 'brand-new',
    });
    expect(JSON.parse(redis.store.get('link:slug:v2:brand-new') as string)).toMatchObject({
      _id: String(link._id),
      slug: 'brand-new',
      originalUrl: 'https://example.com/new',
    });
  });
});

describe('caching a newly created protected link (bug 1)', () => {
  it('asks for the password on the first, cached, visit', async () => {
    const redis = createFakeRedis();
    (getRedisClient as jest.Mock).mockReturnValue(redis);
    jest.spyOn(linkService, 'extractMetadata').mockResolvedValue({});
    const pro = await seedProUser({ email: 'hardening-pro@example.com' });

    await linkService.shortenUrl(String(pro._id), {
      originalUrl: 'https://example.com/hidden',
      customSlug: 'fresh-protected',
      password: 'CorrectHorse1',
    });

    expect(redis.store.get('link:slug:v2:fresh-protected')).not.toContain('$2');
    const { sent } = await visit('fresh-protected');
    expect(sent.redirectedTo).toBeUndefined();
    expect(sent.body.requiresPassword).toBe(true);
    await pro.deleteOne();
  });
});

describe('destination scheme enforcement', () => {
  it.each(['javascript:alert(1)', 'data:text/html,x', 'ftp://example.com/x', 'intent://x'])(
    'shortenUrl rejects %s',
    async (originalUrl) => {
      jest.spyOn(linkService, 'extractMetadata').mockResolvedValue({});
      await expect(linkService.shortenUrl(null, { originalUrl })).rejects.toMatchObject({
        statusCode: 400,
      });
    }
  );

  it('update refuses to change originalUrl', async () => {
    const { error } = await run(updateLinkController, {
      params: { id: String(new mongoose.Types.ObjectId()) },
      body: { originalUrl: 'javascript:alert(1)' },
      user,
    });
    expect(error.statusCode).toBe(400);
  });
});

describe('second delete after an invalidation (item T)', () => {
  const stale = { slug: 'raced', originalUrl: 'https://old.example.com', isActive: true };
  const KEY = 'link:slug:v2:raced';
  let redis: ReturnType<typeof createFakeRedis>;

  beforeEach(() => {
    jest.useFakeTimers();
    redis = createFakeRedis();
    (getRedisClient as jest.Mock).mockReturnValue(redis);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    ['invalidateLinkCache', () => CacheService.invalidateLinkCache('Raced')],
    ['invalidateLinkCacheWithPubSub', () => CacheService.invalidateLinkCacheWithPubSub('raced', 'user')],
  ])('%s removes an entry written just after it', async (_name, invalidate) => {
    await CacheService.setCachedLink('raced', stale);
    await invalidate();
    expect(redis.store.has(KEY)).toBe(false);

    await CacheService.setCachedLink('raced', stale); // by a request that read the old link
    await jest.advanceTimersByTimeAsync(1000);
    expect(redis.store.has(KEY)).toBe(true);
    await jest.advanceTimersByTimeAsync(1000);
    expect(redis.store.has(KEY)).toBe(false);

    await CacheService.setCachedLink('raced', stale);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(redis.store.has(KEY)).toBe(true);
  });

  it('does not keep the process alive', async () => {
    const unref = jest.fn();
    jest.spyOn(global, 'setTimeout').mockReturnValue({ unref } as any);
    await CacheService.invalidateLinkCache('raced');
    expect(unref).toHaveBeenCalledTimes(1);
  });

  it('does nothing without Redis, then or later', async () => {
    (getRedisClient as jest.Mock).mockReturnValue(null);
    await CacheService.invalidateLinkCache('raced');
    expect(jest.getTimerCount()).toBe(0);

    (getRedisClient as jest.Mock).mockReturnValue(redis);
    await CacheService.invalidateLinkCache('raced');
    (getRedisClient as jest.Mock).mockReturnValue(null);
    await expect(jest.advanceTimersByTimeAsync(2000)).resolves.not.toThrow();
  });
});
