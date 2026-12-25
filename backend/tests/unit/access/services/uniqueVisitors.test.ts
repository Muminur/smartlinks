import { Types } from 'mongoose';
import * as redis from '../../../../src/config/redis';
import { trackClick } from '../../../../src/middleware/clickTracking.middleware';
import Analytics from '../../../../src/models/analytics.model';
import Link from '../../../../src/models/link.model';
import { getUserPerformance } from '../../../../src/services/userAnalytics.service';
import * as analytics from '../../../../src/services/analytics.service';
import { websocketService } from '../../../../src/services/websocket.service';
import { hashIp } from '../../../../src/utils/analytics.utils';
import { clearDatabase, seedLink } from '../../../helpers/db.helper';
import { createFakeRedis, createReq } from '../../hardening/helpers';

const DAY = 24 * 60 * 60 * 1000;
const owner = new Types.ObjectId();
const user = String(owner);

/** The shared fake plus real sets. Analytics results are never served from cache. */
const createSetRedis = () => {
  const sets = new Map<string, Set<string>>();
  return {
    ...createFakeRedis(),
    sets,
    get: async () => null,
    exists: async (key: string) => Number(sets.has(key)),
    sCard: async (key: string) => sets.get(key)?.size ?? 0,
    sAdd: async (key: string, members: string | string[]) => {
      const set = sets.get(key) ?? new Set<string>();
      const before = set.size;
      [members].flat().forEach((member) => set.add(member));
      sets.set(key, set);
      return set.size - before;
    },
  };
};

describe.each([['without Redis'], ['with Redis']])('unique visitors %s', (mode) => {
  let fake: ReturnType<typeof createSetRedis>;
  let link: { _id: unknown; slug: string };
  let other: { _id: unknown; slug: string };
  const id = (doc: { _id: unknown }) => String(doc._id);

  /** A click through the real tracker, waiting for its background work */
  const click = async (target: { _id: unknown; slug: string }, ip: string) => {
    await trackClick(createReq({ ip, socket: { remoteAddress: ip } }), id(target), user, target.slug);
    await new Promise((resolve) => setTimeout(resolve, 50));
  };
  const pastClick = (target: { _id: unknown }, ip: string, timestamp: Date) =>
    Analytics.create({ linkId: target._id, userId: owner, ip: hashIp(ip), timestamp, device: { type: 'desktop' } });

  beforeEach(async () => {
    await clearDatabase();
    fake = createSetRedis();
    jest.mocked(redis.getRedisClient).mockReturnValue(mode === 'with Redis' ? (fake as never) : null);
    jest.spyOn(websocketService, 'emitClickEvent').mockReturnValue(undefined);
    [link, other] = [await seedLink(owner), await seedLink(owner)];
  });

  const summary = async (...range: Date[]) =>
    (await analytics.getAnalyticsSummary(id(link), user, ...range)).uniqueVisitors;
  const performance = async () =>
    (await analytics.getPerformanceMetrics(id(link), user)) as { uniqueVisitors: number; engagementRate: number };

  it('counts each visitor once at all four call sites', async () => {
    for (const ip of ['8.8.8.8', '8.8.8.8', '8.8.4.4', '1.1.1.1']) await click(link, ip);
    await click(other, '8.8.8.8');

    expect(await summary()).toBe(3);
    expect(await performance()).toMatchObject({ uniqueVisitors: 3, engagementRate: 75 });
    const { comparison } = await analytics.compareLinks([id(link), id(other)], user);
    expect(Object.fromEntries(comparison.map((row: any) => [row.slug, row.uniqueVisitors]))).toEqual({
      [link.slug]: 3,
      [other.slug]: 1,
    });
    // One person visiting two links is one visitor
    expect((await analytics.getUserAnalytics(user)).uniqueVisitors).toBe(3);
  });

  it('counts a visitor of several days once overall, and once in each day', async () => {
    await pastClick(link, '8.8.8.8', new Date(Date.now() - 3 * DAY));
    await pastClick(link, '9.9.9.9', new Date(Date.now() - 3 * DAY));
    await click(link, '8.8.8.8');

    expect(await summary()).toBe(2);
    const days = await analytics.getTimelineStats(id(link), user, 'day');
    expect(days.map(({ clicks, uniqueVisitors }) => [clicks, uniqueVisitors])).toEqual([[2, 2], [1, 1]]);
  });

  it('agrees between summary, timeline and comparison for the same range', async () => {
    const start = new Date(Date.UTC(2026, 4, 1));
    const end = new Date(Date.UTC(2026, 4, 31));
    for (const [ip, day] of [['8.8.8.8', 2], ['8.8.8.8', 9], ['1.1.1.1', 9]] as const) {
      await pastClick(link, ip, new Date(Date.UTC(2026, 4, day)));
    }
    await pastClick(link, '9.9.9.9', new Date(Date.UTC(2026, 6, 1)));

    expect(await summary(start, end)).toBe(2);
    const [month] = await analytics.getTimelineStats(id(link), user, 'month', start, end);
    expect(month).toEqual({ period: '2026-05', clicks: 3, uniqueVisitors: 2 });
    const { comparison } = await analytics.compareLinks([id(link)], user, start, end);
    expect((comparison[0] as any).uniqueVisitors).toBe(2);
  });

  if (mode === 'with Redis') {
    it('uses the set the tracker wrote', async () => {
      await click(link, '8.8.8.8');
      const aggregate = jest.spyOn(Analytics, 'aggregate');
      expect(await summary()).toBe(1);
      expect(JSON.stringify(aggregate.mock.calls)).not.toContain('"$ip"');
    });

    it('falls back to the records when the set expired or Redis fails', async () => {
      await click(link, '8.8.8.8');
      fake.sets.clear();
      expect(await summary()).toBe(1);
      fake.sCard = async () => {
        throw new Error('connection lost');
      };
      expect(await summary()).toBe(1);
    });

    it('rebuilds a set lost during the day instead of counting from zero', async () => {
      await click(link, '8.8.8.8');
      await click(link, '1.1.1.1');
      fake.sets.clear();
      await click(link, '9.9.9.9');
      expect(await summary()).toBe(3);
    });
  }

  it('account totals cover only links the user still owns, like the performance endpoint', async () => {
    const newOwner = new Types.ObjectId();
    await click(link, '8.8.8.8');
    await click(link, '1.1.1.1');
    await click(other, '8.8.8.8');
    await Link.updateOne({ _id: link._id }, { userId: newOwner, title: 'Private to the new owner' });
    await Analytics.create({ linkId: link._id, userId: newOwner, ip: hashIp('9.9.9.9'), device: { type: 'mobile' } });

    const range = { startDate: new Date(0), endDate: new Date() };
    const [previous, current] = await Promise.all(
      [user, String(newOwner)].map(async (account) => {
        const totals = await analytics.getUserAnalytics(account);
        const { totalClicks, uniqueVisitors } = await getUserPerformance(account, range);
        expect(totals).toMatchObject({ totalClicks, uniqueVisitors });
        return totals;
      })
    );
    expect(previous).toMatchObject({
      totalClicks: 1,
      uniqueVisitors: 1,
      totalLinks: 1,
      topLinks: [{ slug: other.slug, clicks: 1 }],
      deviceStats: [{ deviceType: 'desktop', clicks: 1, percentage: 100 }],
    });
    expect(previous.topLinks).toHaveLength(1);
    expect(JSON.stringify(previous)).not.toContain('Private to the new owner');
    expect(current).toMatchObject({
      totalClicks: 1,
      uniqueVisitors: 1,
      totalLinks: 1,
      topLinks: [{ slug: link.slug, clicks: 1 }],
    });
  });

  it('reads the records through an index', async () => {
    await Analytics.init();
    await pastClick(link, '8.8.8.8', new Date(Date.now() - DAY));
    const aggregate = jest.spyOn(Analytics, 'aggregate');
    await summary(new Date(Date.now() - 2 * DAY), new Date());
    const call = aggregate.mock.calls.find(([pipeline]) => JSON.stringify(pipeline).includes('"$ip"'));
    expect(call as unknown[]).toEqual([expect.anything(), { maxTimeMS: expect.any(Number) }]);
    const plan = JSON.stringify(await Analytics.aggregate(call![0]!).explain());
    expect(plan).toContain('linkId_1_timestamp_-1');
    expect(plan).not.toContain('COLLSCAN');
  });
});
