import * as links from '../../../../src/controllers/link.controller';
import { deleteFolderController, moveLinksToFolderController } from '../../../../src/controllers/folder.controller';
import { batchStatusController, batchImportController } from '../../../../src/controllers/batch.controller';
import { getRedisClient } from '../../../../src/config/redis';
import { CacheService } from '../../../../src/services/cache.service';
import { linkService } from '../../../../src/services/link.service';
import Folder from '../../../../src/models/folder.model';
import Link from '../../../../src/models/link.model';
import User from '../../../../src/models/user.model';
import { seedProUser } from '../../../helpers/db.helper';
import { createFakeRedis, run } from '../helpers';

const PREFIX = 'hardening-list-';
let redis: ReturnType<typeof createFakeRedis>;
let userId: string;
let otherId: string;
let linkId: string;

const as = (id: string) => ({ id, email: `${PREFIX}a@example.com`, role: 'user' });
const list = async (query: Record<string, unknown> = {}, id = userId) => {
  const { sent, error } = await run(links.getLinksController, { user: as(id), query });
  expect(error).toBeUndefined();
  return { hit: sent.headers['x-cache'] === 'HIT', items: sent.body.data.data as any[] };
};
const VARIANTS = [
  {},
  { page: '1', limit: '5' },
  { cursor: '' },
  { sortBy: 'clicks', order: 'asc' },
  { search: 'example' },
];

const addLink = (slug: string, owner: string, fields: Record<string, unknown> = {}) =>
  Link.create({
    slug,
    userId: owner,
    originalUrl: `https://example.com/${slug}`,
    shortUrl: `https://sho.rt/${slug}`,
    ...fields,
  });

beforeEach(async () => {
  await Promise.all([Link.deleteMany({}), Folder.deleteMany({}), User.deleteMany({ email: new RegExp(`^${PREFIX}`) })]);
  userId = String((await seedProUser({ email: `${PREFIX}a@example.com` }))._id);
  otherId = String((await seedProUser({ email: `${PREFIX}b@example.com` }))._id);
  linkId = String((await addLink('first', userId, { password: 'CorrectHorse1' }))._id);
  redis = createFakeRedis();
  (getRedisClient as jest.Mock).mockReturnValue(redis);
  jest.spyOn(linkService, 'extractMetadata').mockResolvedValue({});
  // As in production: other instances act on a published message some time later
  (CacheService as any).publisher = { isReady: true, publish: async () => 1 };
});
afterEach(() => {
  (CacheService as any).publisher = null;
});

describe('cached link lists (item Y)', () => {
  const user = () => ({ user: as(userId) });
  const params = () => ({ params: { id: linkId } });

  const CHANGES: Record<string, () => Promise<unknown>> = {
    create: () => run(links.shortenUrlController, { ...user(), body: { originalUrl: 'https://example.com/new' } }),
    update: () => run(links.updateLinkController, { ...user(), ...params(), body: { title: 'New' } }),
    toggle: () => run(links.toggleLinkStatusController, { ...user(), ...params() }),
    delete: () => run(links.deleteLinkController, { ...user(), ...params() }),
    'bulk delete': () => run(links.bulkDeleteController, { ...user(), body: { linkIds: [linkId] } }),
    'batch status': () => run(batchStatusController, { ...user(), body: { linkIds: [linkId], isActive: false } }),
    import: () =>
      run(batchImportController, { ...user(), body: { links: [{ originalUrl: 'https://example.com/imported' }] } }),
    'move to a folder': async () => {
      const folder = await Folder.create({ name: 'F', userId });
      return run(moveLinksToFolderController, {
        ...user(),
        params: { id: String(folder._id) },
        body: { linkIds: [linkId] },
      });
    },
    'expiry sweep': async () => {
      await Link.updateOne({ _id: linkId }, { expiresAt: new Date(Date.now() - 1000) });
      return linkService.releaseExpiredLinks();
    },
    'invalidation by another service': () => CacheService.invalidateUserLinksCache(userId),
  };

  it.each(Object.entries(CHANGES))('%s refreshes every variant of the list, without KEYS', async (_name, change) => {
    for (const query of VARIANTS) await list(query);
    for (const query of VARIANTS) expect((await list(query)).hit).toBe(true);
    const keys = jest.spyOn(redis, 'keys');

    await change();

    for (const query of VARIANTS) expect((await list(query)).hit).toBe(false);
    expect(keys).not.toHaveBeenCalled();
  });

  it('deleting a folder refreshes the list', async () => {
    const folder = await Folder.create({ name: 'F', userId });
    await Link.updateOne({ _id: linkId }, { folderId: folder._id });
    await list();
    await run(deleteFolderController, { ...user(), params: { id: String(folder._id) } });
    expect((await list()).hit).toBe(false);
  });

  it('shows a new link at once', async () => {
    expect((await list()).items).toHaveLength(1);
    await CHANGES.create();
    expect((await list()).items).toHaveLength(2);
  });

  it('a list read before a change and cached after it is never served', async () => {
    const original = linkService.getUserLinks.bind(linkService);
    jest.spyOn(linkService, 'getUserLinks').mockImplementationOnce(async (...args) => {
      const result = await original(...args);
      await CHANGES.create();
      return result;
    });
    expect((await list()).items).toHaveLength(1);
    expect((await list()).items).toHaveLength(2);
  });

  it('is separate for each user, and a change leaves other users alone', async () => {
    await addLink('theirs', otherId);
    await list();
    expect((await list({}, otherId)).items.map(({ slug }) => slug)).toEqual(['theirs']);
    await CHANGES.create();
    const theirs = await list({}, otherId);
    expect(theirs.hit).toBe(true);
    expect(theirs.items.map(({ slug }) => slug)).toEqual(['theirs']);
  });

  it('never stores a password hash', async () => {
    for (const query of VARIANTS) await list(query);
    const stored = [...redis.store.values()].join('\n');
    expect(stored).toContain('"isPasswordProtected":true');
    expect(stored).not.toMatch(/\$2[aby]\$|"password"/);
  });

  it('works without Redis', async () => {
    (getRedisClient as jest.Mock).mockReturnValue(null);
    expect((await list()).items).toHaveLength(1);
    expect((await list()).hit).toBe(false);
  });
});
