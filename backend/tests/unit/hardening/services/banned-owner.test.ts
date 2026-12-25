import mongoose from 'mongoose';
import {
  linkPreviewController,
  redirectController,
  serveBotPage,
} from '../../../../src/controllers/redirect.controller';
import { accessShareController } from '../../../../src/controllers/share.controller';
import { getRedisClient } from '../../../../src/config/redis';
import { CacheService } from '../../../../src/services/cache.service';
import * as clickTracking from '../../../../src/middleware/clickTracking.middleware';
import Link from '../../../../src/models/link.model';
import LinkShare from '../../../../src/models/linkShare.model';
import User from '../../../../src/models/user.model';
import { seedUser } from '../../../helpers/db.helper';
import { createFakeRedis, run } from '../helpers';

const EMAIL = 'hardening-banned@example.com';
const PASSWORD = 'CorrectHorse1';
const SLUGS = ['plain', 'secret', 'anonymous'];
let userId: string;

const PATHS = {
  redirect: () => run(redirectController, { params: { slug: 'plain' } }),
  preview: () => run(linkPreviewController, { params: { slug: 'plain' } }),
  password: () => run(redirectController, { params: { slug: 'secret' }, query: { pwd: PASSWORD } }),
  crawler: () => run(serveBotPage, { params: { slug: 'plain' } }),
};

const addLink = (slug: string, fields: Record<string, unknown> = {}) =>
  Link.create({
    slug,
    userId,
    originalUrl: `https://example.com/${slug}`,
    shortUrl: `https://sho.rt/${slug}`,
    ...fields,
  });
const setBanned = (isBanned: boolean) => User.updateOne({ _id: userId }, { isBanned });
const invalidate = () => Promise.all(SLUGS.map((slug) => CacheService.invalidateLinkCache(slug)));

beforeEach(async () => {
  await Promise.all([Link.deleteMany({}), LinkShare.deleteMany({}), User.deleteMany({ email: EMAIL })]);
  userId = String((await seedUser({ email: EMAIL }))._id);
  (getRedisClient as jest.Mock).mockReturnValue(createFakeRedis());
  jest.spyOn(clickTracking, 'trackClick').mockResolvedValue(undefined);
  await addLink('plain');
  await addLink('secret', { password: PASSWORD });
  await addLink('anonymous', { userId: undefined });
});

describe("links of a banned user (item W)", () => {
  it.each(Object.entries(PATHS))('%s answers exactly like a disabled link', async (_name, visit) => {
    await Link.updateMany({}, { isActive: false });
    const disabled = (await visit()).sent;
    expect(disabled.statusCode).toBe(410);
    await Link.updateMany({}, { isActive: true });
    await invalidate();

    await setBanned(true);
    for (const { sent } of [await visit(), await visit()]) {
      expect([sent.statusCode, sent.body]).toEqual([410, disabled.body]);
      expect(sent.redirectedTo).toBeUndefined();
    }

    await setBanned(false);
    await invalidate();
    expect((await visit()).sent.statusCode).toBeLessThan(400);
  });

  it('a ban takes effect on cached links after invalidation', async () => {
    expect((await PATHS.redirect()).sent.redirectedTo).toBeDefined();
    await setBanned(true);
    await invalidate();
    expect((await PATHS.redirect()).sent.statusCode).toBe(410);
  });

  it('an entry that does not say whether the owner is banned is not trusted', async () => {
    await setBanned(true);
    const link = await Link.findOne({ slug: 'plain' }).lean();
    await CacheService.setCachedLink('plain', link as unknown as Record<string, unknown>);
    expect((await PATHS.redirect()).sent.statusCode).toBe(410);
  });

  it('ownerless links are unaffected and need no owner lookup', async () => {
    const commands = jest.spyOn(User, 'exists');
    const { sent } = await run(redirectController, { params: { slug: 'anonymous' } });
    expect(sent.redirectedTo).toBeDefined();
    expect(commands).not.toHaveBeenCalled();
  });

  it('a cache hit makes no database call at all', async () => {
    await PATHS.redirect();
    const started = jest.fn();
    const restore = ['links', 'users', 'domains'].map((name) => {
      const collection: any = mongoose.connection.collection(name);
      return ['find', 'findOne', 'aggregate', 'distinct', 'countDocuments'].map((method) =>
        jest.spyOn(collection, method).mockImplementation(started as any)
      );
    });
    for (const visit of [PATHS.redirect, PATHS.preview, PATHS.crawler]) {
      expect((await visit()).sent.statusCode).toBeLessThan(400);
    }
    expect(started).not.toHaveBeenCalled();
    restore.flat().forEach((spy) => spy.mockRestore());
  });

  it('a share is no way around the ban', async () => {
    const link = await Link.findOne({ slug: 'plain' });
    const shareToken = LinkShare.generateShareToken();
    await LinkShare.create({ linkId: link?._id, ownerId: userId, shareToken, isPublic: true });
    const access = () => run(accessShareController, { params: { token: shareToken } });
    expect((await access()).error).toBeUndefined();
    await setBanned(true);
    expect((await access()).error?.statusCode).toBe(410);
  });
});
