import { linkService } from '../../../../src/services/link.service';
import { redirectController } from '../../../../src/controllers/redirect.controller';
import Link from '../../../../src/models/link.model';
import User from '../../../../src/models/user.model';
import { seedUser } from '../../../helpers/db.helper';
import { run } from '../helpers';

const EMAIL = 'hardening-expiry@example.com';
const PAST = new Date(Date.now() - 60_000);
const FUTURE = new Date(Date.now() + 86_400_000);
let userId: string;

const count = async () => (await User.findById(userId))?.quota.linksCreated;
const setCount = (value: number) => User.updateOne({ _id: userId }, { 'quota.linksCreated': value });
const addLink = async (slug: string, fields: Record<string, unknown> = {}) =>
  String(
    (
      await Link.create({
        slug,
        userId,
        originalUrl: `https://example.com/${slug}`,
        shortUrl: `https://sho.rt/${slug}`,
        ...fields,
      })
    )._id
  );
const visit = async (slug: string) => (await run(redirectController, { params: { slug } })).sent;

beforeEach(async () => {
  await Promise.all([Link.deleteMany({}), User.deleteMany({ email: EMAIL })]);
  userId = String((await seedUser({ email: EMAIL }))._id);
  jest.spyOn(linkService, 'extractMetadata').mockResolvedValue({});
});

describe('expired links are kept and release their slot (item Q)', () => {
  it('no index deletes links, and the sweep has its own index', async () => {
    const indexes = Link.schema.indexes();
    expect(indexes.filter(([, options]) => options?.expireAfterSeconds !== undefined)).toEqual([]);
    expect(indexes.map(([keys]) => JSON.stringify(keys))).toContain('{"isActive":1,"expiresAt":1}');
  });

  it('releases each expired link once, however many sweeps run at the same time', async () => {
    await addLink('expired-1', { expiresAt: PAST });
    await addLink('expired-2', { expiresAt: PAST });
    await addLink('expired-off', { expiresAt: PAST, isActive: false });
    await addLink('later', { expiresAt: FUTURE });
    await addLink('never');
    await addLink('anonymous', { expiresAt: PAST, userId: undefined });
    await setCount(4);

    const released = await Promise.all([1, 2, 3].map(() => linkService.releaseExpiredLinks()));
    expect(released.reduce((sum, n) => sum + n)).toBe(3);
    expect(await linkService.releaseExpiredLinks()).toBe(0);
    expect(await count()).toBe(2);
    expect(await Link.countDocuments()).toBe(6);
  });

  it('keeps answering 410 LINK_EXPIRED after the sweep', async () => {
    await addLink('expired-1', { expiresAt: PAST });
    await linkService.releaseExpiredLinks();
    const sent = await visit('expired-1');
    expect([sent.statusCode, sent.body.error.code]).toEqual([410, 'LINK_EXPIRED']);
  });

  it('keeps the slug taken', async () => {
    await addLink('expired-1', { expiresAt: PAST });
    await linkService.releaseExpiredLinks();
    await expect(
      linkService.shortenUrl(userId, { originalUrl: 'https://example.com/new', customSlug: 'expired-1' })
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('deleting a swept link does not release its slot again', async () => {
    const id = await addLink('expired-1', { expiresAt: PAST });
    await setCount(3);
    await linkService.releaseExpiredLinks();
    await linkService.deleteLink(id, userId, true);
    expect(await count()).toBe(2);
  });

  it('extending a swept link brings it back and takes a slot', async () => {
    const id = await addLink('expired-1', { expiresAt: PAST });
    await setCount(1);
    await linkService.releaseExpiredLinks();
    const link = await linkService.updateLink(id, userId, { expiresAt: FUTURE });
    expect(link.isActive).toBe(true);
    expect((await visit('expired-1')).redirectedTo).toBeDefined();
    expect(await count()).toBe(1);
  });

  it('extending needs a free slot, and changes nothing without one', async () => {
    const id = await addLink('expired-1', { expiresAt: PAST });
    await linkService.releaseExpiredLinks();
    await setCount(50);
    await expect(linkService.updateLink(id, userId, { expiresAt: FUTURE })).rejects.toMatchObject({ statusCode: 403 });
    expect((await Link.findById(id))?.expiresAt).toEqual(PAST);
    expect(await count()).toBe(50);
  });

  it('extending does not reactivate a link its owner switched off', async () => {
    const before = await addLink('off-before', { expiresAt: PAST, isActive: false });
    const after = await addLink('off-after', { expiresAt: PAST });
    await linkService.releaseExpiredLinks();
    await linkService.updateLink(after, userId, { isActive: false });
    for (const id of [before, after]) {
      expect((await linkService.updateLink(id, userId, { expiresAt: FUTURE })).isActive).toBe(false);
    }
  });

  it('a user at the limit can create again as soon as a link has expired', async () => {
    await addLink('expired-1', { expiresAt: PAST });
    await setCount(50);
    await linkService.shortenUrl(userId, { originalUrl: 'https://example.com/new' });
    expect(await count()).toBe(50);
  });
});

describe('short URL of a link without a domain (item V)', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it.each([undefined, '', 'short.link'])('uses SHORT_DOMAIN for domain %p', async (domain) => {
    process.env.SHORT_DOMAIN = 'sho.rt';
    process.env.NODE_ENV = 'production';
    const { link } = await linkService.shortenUrl(userId, { originalUrl: 'https://example.com/v', domain });
    expect(link.shortUrl).toMatch(/^https:\/\/sho\.rt\//);
  });
});
