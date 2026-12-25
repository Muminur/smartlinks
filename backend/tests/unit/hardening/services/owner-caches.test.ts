import { domainService } from '../../../../src/services/domain.service';
import { linkService } from '../../../../src/services/link.service';
import * as analytics from '../../../../src/services/analytics.service';
import { getRedisClient } from '../../../../src/config/redis';
import Domain from '../../../../src/models/domain.model';
import Link from '../../../../src/models/link.model';
import User from '../../../../src/models/user.model';
import { seedUser } from '../../../helpers/db.helper';
import { createFakeRedis } from '../helpers';

const PREFIX = 'hardening-caches-';
const HOST = 'go.moved.com';
let redis: ReturnType<typeof createFakeRedis>;
let from: string;
let to: string;
let domainId: string;
let linkIds: string[];

const seed = async (name: string) => {
  const id = String((await seedUser({ email: `${PREFIX}${name}@example.com` }))._id);
  await User.updateOne({ _id: id }, { 'plan.type': 'business' });
  return id;
};

beforeEach(async () => {
  await Promise.all([
    Link.deleteMany({}),
    Domain.deleteMany({}),
    User.deleteMany({ email: new RegExp(`^${PREFIX}`) }),
  ]);
  from = await seed('from');
  to = await seed('to');
  domainId = String((await Domain.create({ domain: HOST, userId: from, isVerified: true, isActive: true }))._id);
  const created = await Link.insertMany(
    [0, 1].map((i) => ({
      slug: `moved-${i}`,
      userId: from,
      domain: HOST,
      originalUrl: `https://example.com/${i}`,
      shortUrl: `https://${HOST}/moved-${i}`,
      clicks: 5,
    }))
  );
  linkIds = created.map((link) => String(link._id));
  // Stays with its owner
  await Link.create({ slug: 'stays', userId: from, originalUrl: 'https://example.com', shortUrl: 'https://sho.rt/stays' });
  redis = createFakeRedis();
  (getRedisClient as jest.Mock).mockReturnValue(redis);
});

const transfer = () => domainService.transferDomain(domainId, from, to);

describe('caches that name the owner of a link (item AA)', () => {
  it('a moved link belongs to the new owner at once, for every link', async () => {
    for (const id of linkIds) await linkService.getLinkById(id, from);
    await transfer();
    for (const id of linkIds) {
      await expect(linkService.getLinkById(id, from)).rejects.toMatchObject({ statusCode: 403 });
      await expect(linkService.getLinkById(id, to)).resolves.toMatchObject({ slug: expect.any(String) });
    }
  });

  it('writes never trust a cached owner', async () => {
    const [id] = linkIds;
    await linkService.getLinkById(id, from);
    await Link.updateOne({ _id: id }, { userId: to }); // The cache still names the old owner
    for (const write of [
      () => linkService.updateLink(id, from, { title: 'x' }),
      () => linkService.toggleLinkStatus(id, from),
      () => linkService.deleteLink(id, from, true),
    ]) {
      await expect(write()).rejects.toMatchObject({ statusCode: 403 });
    }
    await expect(linkService.bulkDeleteLinks([id], from, true)).rejects.toMatchObject({ statusCode: 404 });
    await expect(linkService.updateLink(id, to, { title: 'x' })).resolves.toMatchObject({ title: 'x' });
  });

  it('dashboard totals of both users follow a transfer at once, without KEYS', async () => {
    const totals = async (userId: string) => (await analytics.getUserAnalytics(userId)).totalLinks;
    expect([await totals(from), await totals(to)]).toEqual([3, 0]);
    const keys = jest.spyOn(redis, 'keys');
    await transfer();
    expect([await totals(from), await totals(to)]).toEqual([1, 2]);
    expect(keys).not.toHaveBeenCalled();
  });

  const REPORTS: Record<string, () => Promise<unknown>> = {
    user: () => analytics.getUserAnalytics(from),
    'custom-report': () => analytics.generateCustomReport(from, { linkIds: [linkIds[0]] } as any),
    trending: () => analytics.getTrendingLinks(from),
    alerts: () => analytics.getAnalyticsAlerts(from),
  };
  const CHANGES: Record<string, () => Promise<unknown>> = {
    transfer,
    'deleting a link': () => linkService.deleteLink(linkIds[1], from, true),
    'deleting links in bulk': () => linkService.bulkDeleteLinks([linkIds[1]], from),
  };

  it.each(
    Object.keys(CHANGES).flatMap((change) => Object.keys(REPORTS).map((report) => [change, report]))
  )('%s drops the cached "%s" analytics', async (change, report) => {
    const setEx = jest.spyOn(redis, 'setEx');
    const cachedReports = () => setEx.mock.calls.filter(([key]) => key.includes(`${report}:${from}`)).length;
    await REPORTS[report]();
    await REPORTS[report]();
    expect(cachedReports()).toBe(1); // The second call was a hit

    await CHANGES[change]();
    await REPORTS[report]().catch(() => undefined); // The moved link may no longer be readable
    if (!(change === 'transfer' && report === 'custom-report')) {
      expect(cachedReports()).toBe(2);
    }
  });
});
