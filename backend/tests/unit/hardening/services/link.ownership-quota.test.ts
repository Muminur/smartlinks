import mongoose from 'mongoose';
import { linkService } from '../../../../src/services/link.service';
import { CacheService } from '../../../../src/services/cache.service';
import { getRedisClient } from '../../../../src/config/redis';
import Link from '../../../../src/models/link.model';
import User from '../../../../src/models/user.model';
import { seedUser } from '../../../helpers/db.helper';
import { createFakeRedis } from '../helpers';

const EMAIL = 'hardening-quota@example.com';
let userId: string;

const createLink = (overrides: Record<string, unknown> = {}) =>
  Link.create({
    slug: `l-${new mongoose.Types.ObjectId()}`,
    originalUrl: 'https://example.com',
    shortUrl: 'https://short.test/x',
    userId,
    ...overrides,
  }).then((link) => String(link._id));

const count = async () => (await User.findById(userId))?.quota.linksCreated;
const setCount = (value: number) => User.updateOne({ _id: userId }, { 'quota.linksCreated': value });

beforeEach(async () => {
  await Link.deleteMany({});
  await User.deleteMany({ email: EMAIL });
  userId = String((await seedUser({ email: EMAIL }))._id);
  jest.spyOn(linkService, 'extractMetadata').mockResolvedValue({});
});

describe('links without an owner belong to nobody (bug 13)', () => {
  const operations: Array<[string, (id: string) => Promise<unknown>]> = [
    ['getLinkById', (id) => linkService.getLinkById(id, userId)],
    ['updateLink', (id) => linkService.updateLink(id, userId, { title: 'mine' })],
    ['deleteLink', (id) => linkService.deleteLink(id, userId, true)],
    ['toggleLinkStatus', (id) => linkService.toggleLinkStatus(id, userId)],
    ['getLinkAnalyticsSummary', (id) => linkService.getLinkAnalyticsSummary(id, userId)],
  ];

  it.each(operations)('%s refuses an anonymous link', async (_name, operation) => {
    const id = await createLink({ userId: undefined });
    await expect(operation(id)).rejects.toMatchObject({ statusCode: 403 });
    expect(await Link.findById(id)).toMatchObject({ isActive: true });
  });

  it('getLinkById refuses an anonymous link served from the cache', async () => {
    const redis = createFakeRedis();
    (getRedisClient as jest.Mock).mockReturnValue(redis);
    const id = await createLink({ userId: undefined });
    redis.store.set(`link:${id}`, JSON.stringify({ _id: id, slug: 'x' }));
    await expect(linkService.getLinkById(id, userId)).rejects.toMatchObject({ statusCode: 403 });
  });

  it.each(operations)('%s still works for the owner', async (_name, operation) => {
    await expect(operation(await createLink())).resolves.not.toThrow();
  });
});

describe('the link counter equals the number of active links (bug 14)', () => {
  it('soft delete, reactivate, hard delete', async () => {
    await setCount(5);
    const id = await createLink();

    await linkService.deleteLink(id, userId);
    expect(await count()).toBe(4);
    await linkService.toggleLinkStatus(id, userId);
    expect(await count()).toBe(5);
    await linkService.deleteLink(id, userId, true);
    expect(await count()).toBe(4);
  });

  it('soft delete followed by hard delete counts once', async () => {
    await setCount(5);
    const id = await createLink();
    await linkService.deleteLink(id, userId);
    await linkService.deleteLink(id, userId);
    await linkService.deleteLink(id, userId, true);
    expect(await count()).toBe(4);
  });

  it('toggle and update move the counter only when the status changes', async () => {
    await setCount(5);
    const id = await createLink();
    await linkService.toggleLinkStatus(id, userId);
    expect(await count()).toBe(4);
    await linkService.updateLink(id, userId, { isActive: false });
    expect(await count()).toBe(4);
    await linkService.updateLink(id, userId, { isActive: true });
    expect(await count()).toBe(5);
    await linkService.updateLink(id, userId, { isActive: true, title: 'x' });
    expect(await count()).toBe(5);
    expect(await Link.findById(id)).toMatchObject({ isActive: true, title: 'x' });
  });

  it.each([false, true])('bulk delete counts only active links (hard: %s)', async (hard) => {
    await setCount(5);
    const ids = [await createLink(), await createLink(), await createLink({ isActive: false })];
    await linkService.bulkDeleteLinks(ids, userId, hard);
    expect(await count()).toBe(3);
    if (hard) expect(await Link.countDocuments({ _id: { $in: ids } })).toBe(0);
  });

  it('never goes below zero', async () => {
    await setCount(0);
    await linkService.deleteLink(await createLink(), userId);
    expect(await count()).toBe(0);
    await linkService.bulkDeleteLinks([await createLink(), await createLink()], userId, true);
    expect(await count()).toBe(0);
  });

  it('concurrent deletes of one link count once', async () => {
    await setCount(5);
    const id = await createLink();
    await Promise.all([1, 2, 3].map(() => linkService.deleteLink(id, userId)));
    expect(await count()).toBe(4);
  });

  it('concurrent creations are all counted', async () => {
    await setCount(0);
    await Promise.all(
      [1, 2, 3, 4].map((n) =>
        linkService.shortenUrl(userId, { originalUrl: `https://example.com/${n}`, customSlug: `conc-${n}` })
      )
    );
    expect(await count()).toBe(4);
  });

  it('refuses to reactivate a link when the plan limit is reached', async () => {
    const id = await createLink({ isActive: false });
    await setCount(50); // free plan limit
    await expect(linkService.toggleLinkStatus(id, userId)).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      linkService.updateLink(id, userId, { isActive: true, title: 'x' })
    ).rejects.toMatchObject({ statusCode: 403 });
    const link = await Link.findById(id);
    expect(link?.isActive).toBe(false);
    expect(link?.title).toBeUndefined();
    expect(await count()).toBe(50);
  });
});

describe('hot links (bug 15)', () => {
  const scores = Array.from({ length: 15 }, (_, i) => ({ value: `slug-${i + 1}`, score: i + 1 }));

  /** ZRANGE by index: with REV the set is reversed first, then min/max index into it. */
  const zRangeWithScores = async (_key: string, min: number, max: number, options?: { REV?: boolean }) => {
    const ordered = options?.REV ? [...scores].reverse() : scores;
    const at = (index: number) => (index < 0 ? ordered.length + index : index);
    return ordered.slice(Math.max(at(min), 0), at(max) + 1);
  };

  beforeEach(() => {
    (getRedisClient as jest.Mock).mockReturnValue({
      ...createFakeRedis(),
      zRangeWithScores,
      zCard: async () => scores.length,
      info: async () => 'used_memory:1',
    });
  });

  it('getHotLinks returns the highest scores first', async () => {
    const hot = await CacheService.getHotLinks(3);
    expect(hot.map((link) => link.slug)).toEqual(['slug-15', 'slug-14', 'slug-13']);
  });

  it('getHotLinksAnalytics returns the top ten, highest first', async () => {
    const { topLinks } = await CacheService.getHotLinksAnalytics();
    expect(topLinks.map((link) => link.score)).toEqual([15, 14, 13, 12, 11, 10, 9, 8, 7, 6]);
  });
});
