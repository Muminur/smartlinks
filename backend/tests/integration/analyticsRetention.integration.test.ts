import request from 'supertest';
import { Types } from 'mongoose';
import app from '../../src/app';
import * as redis from '../../src/config/redis';
import Analytics from '../../src/models/analytics.model';
import Link, { ILinkDocument } from '../../src/models/link.model';
import User from '../../src/models/user.model';
import { getRetentionWindow } from '../../src/services/analytics.service';
import { authService } from '../../src/services/auth.service';
import { clearDatabase } from '../helpers/db.helper';
import { createFakeRedis } from '../unit/hardening/helpers';

const DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_HEADER = 'x-analytics-retention';

type Tier = 'free' | 'pro' | 'business' | 'enterprise';

/** Days of history per plan, and how many of the four clicks below fall into them */
const PLANS: Array<[tier: Tier, days: number, visible: number]> = [
  ['free', 30, 1],
  ['pro', 90, 2],
  ['business', 365, 3],
  ['enterprise', 730, 4],
];
const CLICK_AGES_IN_DAYS = [5, 45, 100, 400];

let sequence = 0;
let clientIp: string;

interface TestUser {
  id: Types.ObjectId;
  auth: string;
}

const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY_MS);

/** The first moment of history that a plan with `days` of it includes */
const earliestFor = (days: number): string =>
  new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS - days * DAY_MS).toISOString();

const setPlan = (id: Types.ObjectId, tier: Tier, endDate: Date | null = daysAgo(-30)) =>
  User.updateOne(
    { _id: id },
    { plan: { type: tier, startDate: daysAgo(10), endDate: tier === 'free' ? null : endDate, autoRenew: false } }
  );

const createUser = async (tier: Tier = 'free'): Promise<TestUser> => {
  const email = `retention-${++sequence}@example.com`;
  const password = 'Test123456';
  const user = await User.create({ name: 'Test User', email, password });
  await setPlan(user._id as Types.ObjectId, tier);
  const { tokens } = await authService.login({ email, password });
  return { id: user._id as Types.ObjectId, auth: `Bearer ${tokens.accessToken}` };
};

const createLink = (userId: Types.ObjectId): Promise<ILinkDocument> => {
  const slug = `retention-${++sequence}`;
  return Link.create({
    slug,
    originalUrl: `https://example.com/${slug}`,
    shortUrl: `http://localhost:5000/${slug}`,
    userId,
  } as Partial<ILinkDocument>) as Promise<ILinkDocument>;
};

const click = (link: ILinkDocument, userId: Types.ObjectId, timestamp: Date, country = 'Germany') => ({
  linkId: link._id,
  userId,
  timestamp,
  // Stored IPs are hashes; every click is another visitor
  ip: timestamp.getTime().toString(16).padStart(16, '0'),
  location: { country, countryCode: country.slice(0, 2).toUpperCase(), region: 'Region', city: 'City' },
  device: { type: 'mobile', brand: 'Apple', model: 'iPhone' },
  os: { name: 'iOS', version: '18' },
  browser: { name: 'Safari', version: '18' },
  referrer: { url: 'https://google.com/', domain: 'google.com', type: 'search' },
  utm: { source: 'news', medium: 'email', campaign: 'launch' },
});

/** A user with one link that was clicked 5, 45, 100 and 400 days ago */
const createHistory = async (tier: Tier = 'free') => {
  const user = await createUser(tier);
  const link = await createLink(user.id);
  await Analytics.insertMany(CLICK_AGES_IN_DAYS.map((age) => click(link, user.id, daysAgo(age))));
  return { user, link, linkId: String(link._id) };
};

const call = (user: TestUser, path: string, body?: object) => {
  const target = body ? request(app).post(path).send(body) : request(app).get(path);
  return target.set('Authorization', user.auth).set('X-Forwarded-For', clientIp);
};

const wide = () =>
  `startDate=${daysAgo(500).toISOString()}&endDate=${new Date(Date.now() + 60_000).toISOString()}`;

type Reply = request.Response;
const total = (res: Reply): number => res.body.data.totalClicks;
const timelineTotal = (res: Reply): number =>
  (res.body.data.timeline as Array<{ clicks: number }>).reduce((sum, bucket) => sum + bucket.clicks, 0);
const csvRows = (res: Reply): number => res.text.trim().split('\n').length - 1;
const jsonRows = (res: Reply): number => JSON.parse(res.text).data.length;

interface Endpoint {
  name: string;
  path: (linkId: string) => string;
  body?: (linkId: string) => object;
  clicks: (res: Reply) => number;
  /** The start of the range in the answer, where the answer has one */
  start?: (res: Reply) => string | null;
  isDownload?: boolean;
}

const dataStart = (res: Reply): string | null => res.body.data.dateRange.startDate;

/** Every analytics query a user can make, asked for 500 days of history */
const RANGED: Endpoint[] = [
  { name: 'link events', path: (id) => `/link/${id}?${wide()}`, clicks: (res) => res.body.data.total },
  { name: 'link summary', path: (id) => `/link/${id}/summary?${wide()}`, clicks: total, start: dataStart },
  { name: 'link geographic', path: (id) => `/link/${id}/geographic?${wide()}`, clicks: total, start: dataStart },
  { name: 'link devices', path: (id) => `/link/${id}/devices?${wide()}`, clicks: total, start: dataStart },
  { name: 'link referrers', path: (id) => `/link/${id}/referrers?${wide()}`, clicks: total, start: dataStart },
  {
    name: 'link timeline',
    path: (id) => `/link/${id}/timeline?period=week&${wide()}`,
    clicks: timelineTotal,
    start: dataStart,
  },
  { name: 'link export csv', path: (id) => `/link/${id}/export/csv?${wide()}`, clicks: csvRows, isDownload: true },
  {
    name: 'link export json',
    path: (id) => `/link/${id}/export/json?${wide()}`,
    clicks: jsonRows,
    start: (res) => JSON.parse(res.text).metadata.dateRange.startDate,
    isDownload: true,
  },
  { name: 'account timeline', path: () => `/user/timeline?period=week&${wide()}`, clicks: timelineTotal, start: dataStart },
  { name: 'account referrers', path: () => `/user/referrers?${wide()}`, clicks: total, start: dataStart },
  { name: 'account devices', path: () => `/user/devices?${wide()}`, clicks: total, start: dataStart },
  { name: 'account geographic', path: () => `/user/geographic?${wide()}`, clicks: total, start: dataStart },
  { name: 'account performance', path: () => `/user/performance?${wide()}`, clicks: total, start: dataStart },
  { name: 'account export csv', path: () => `/user/export/csv?${wide()}`, clicks: csvRows, isDownload: true },
  {
    name: 'account export json',
    path: () => `/user/export/json?${wide()}`,
    clicks: jsonRows,
    start: (res) => JSON.parse(res.text).metadata.dateRange.startDate,
    isDownload: true,
  },
  {
    name: 'comparison',
    path: (id) => `/compare?linkIds=${id}&${wide()}`,
    clicks: (res) => res.body.data.comparison[0]?.clicks ?? 0,
    start: dataStart,
  },
  {
    name: 'custom report',
    path: () => '/custom-report',
    body: (id) => ({ linkIds: [id], startDate: daysAgo(500).toISOString(), endDate: new Date().toISOString() }),
    clicks: (res) => res.body.data.links[0].totalClicks,
    start: (res) => res.body.data.config.startDate,
  },
];

/** The queries that take no range: they cover all the history that the plan includes */
const ALL_TIME: Endpoint[] = [
  { name: 'account overview', path: () => '/user', clicks: total },
  { name: 'link performance', path: (id) => `/link/${id}/performance`, clicks: total },
  {
    name: 'comparison without dates',
    path: (id) => `/compare?linkIds=${id}`,
    clicks: (res) => res.body.data.comparison[0]?.clicks ?? 0,
    start: dataStart,
  },
  {
    name: 'custom report without dates',
    path: () => '/custom-report',
    body: (id) => ({ linkIds: [id] }),
    clicks: (res) => res.body.data.links[0].totalClicks,
    start: (res) => res.body.data.config.startDate,
  },
];

const ask = (user: TestUser, endpoint: Endpoint, linkId: string) =>
  call(user, `/api/analytics${endpoint.path(linkId)}`, endpoint.body?.(linkId)).expect(200);

/** What the answer says about the history of the plan, wherever this kind of answer says it */
const retentionOf = (res: Reply, endpoint: Endpoint) => {
  const header = JSON.parse(res.headers[RETENTION_HEADER]);
  if (!endpoint.isDownload) {
    expect(res.body.retention).toEqual(header);
  }
  return header;
};

describe('analytics history by plan', () => {
  beforeEach(async () => {
    sequence += 1;
    clientIp = `10.6.${Math.floor(sequence / 250)}.${(sequence % 250) + 1}`;
    (redis.getRedisClient as jest.Mock).mockReturnValue(null);
    await clearDatabase();
  });
  afterAll(clearDatabase);

  describe.each(PLANS)('on the %s plan (%i days)', (tier, days, visible) => {
    it('shows only the clicks of the plan in every query with a range, and says where the range was cut', async () => {
      const { user, linkId } = await createHistory(tier);
      // 500 days are more than every plan but the largest includes
      const limited = days < 500;

      for (const endpoint of RANGED) {
        const res = await ask(user, endpoint, linkId);

        expect([endpoint.name, endpoint.clicks(res)]).toEqual([endpoint.name, visible]);
        expect([endpoint.name, retentionOf(res, endpoint)]).toEqual([
          endpoint.name,
          { days, earliestDate: earliestFor(days), limited },
        ]);
        if (endpoint.start && limited) {
          expect([endpoint.name, endpoint.start(res)]).toEqual([endpoint.name, earliestFor(days)]);
        }
      }
    });

    it('shows only the clicks of the plan in the queries without a range, which are always cut', async () => {
      const { user, linkId } = await createHistory(tier);

      for (const endpoint of ALL_TIME) {
        const res = await ask(user, endpoint, linkId);

        expect([endpoint.name, endpoint.clicks(res)]).toEqual([endpoint.name, visible]);
        expect([endpoint.name, retentionOf(res, endpoint)]).toEqual([
          endpoint.name,
          { days, earliestDate: earliestFor(days), limited: true },
        ]);
        if (endpoint.start) {
          expect([endpoint.name, endpoint.start(res)]).toEqual([endpoint.name, earliestFor(days)]);
        }
      }
    });
  });

  it('does not call a range cut that lies within the plan, given or by default', async () => {
    const { user, linkId } = await createHistory('free');
    const recent = `startDate=${daysAgo(30).toISOString()}`;
    const within = { days: 30, earliestDate: earliestFor(30), limited: false };

    for (const path of [
      `/link/${linkId}/summary`,
      `/link/${linkId}/summary?${recent}`,
      `/link/${linkId}/timeline`,
      '/user/geographic',
      `/user/geographic?${recent}`,
      '/user/timeline',
      `/compare?linkIds=${linkId}&${recent}`,
    ]) {
      const res = await call(user, `/api/analytics${path}`).expect(200);
      expect([path, res.body.retention]).toEqual([path, within]);
    }
    const download = await call(user, `/api/analytics/user/export/csv?${recent}`).expect(200);
    expect(JSON.parse(download.headers[RETENTION_HEADER])).toEqual(within);
    expect(csvRows(download)).toBe(1);
  });

  it('answers a range that lies before the plan with nothing, not with an error', async () => {
    const { user, linkId } = await createHistory('free');
    const old = `startDate=${daysAgo(200).toISOString()}&endDate=${daysAgo(90).toISOString()}`;

    for (const endpoint of RANGED.filter(({ body }) => !body)) {
      const path = endpoint.path(linkId).replace(wide(), old);
      const res = await call(user, `/api/analytics${path}`).expect(200);

      expect([endpoint.name, endpoint.clicks(res)]).toEqual([endpoint.name, 0]);
      expect([endpoint.name, retentionOf(res, endpoint).limited]).toEqual([endpoint.name, true]);
    }
  });

  it('still refuses a range that is longer than any plan allows, and says nothing about the plan then', async () => {
    const { user, linkId } = await createHistory('free');
    const tooLong = `startDate=${daysAgo(800).toISOString()}`;

    for (const path of [`/link/${linkId}/summary?${tooLong}`, `/user/geographic?${tooLong}`]) {
      const res = await call(user, `/api/analytics${path}`).expect(400);
      expect(res.body.retention).toBeUndefined();
    }
  });

  it('shows the older history again after an upgrade, because nothing was deleted', async () => {
    const { user, linkId } = await createHistory('free');
    const overview = () => call(user, '/api/analytics/user').expect(200);
    const summary = () => call(user, `/api/analytics/link/${linkId}/summary?${wide()}`).expect(200);
    expect([total(await overview()), total(await summary())]).toEqual([1, 1]);

    await setPlan(user.id, 'business');

    expect([total(await overview()), total(await summary())]).toEqual([3, 3]);
    expect(await Analytics.countDocuments()).toBe(CLICK_AGES_IN_DAYS.length);
  });

  it('follows the plan at once when answers are cached', async () => {
    (redis.getRedisClient as jest.Mock).mockReturnValue(createFakeRedis());
    const { user, linkId } = await createHistory('free');
    const paths = [
      '/user',
      `/link/${linkId}/performance`,
      `/link/${linkId}/summary?${wide()}`,
      `/compare?linkIds=${linkId}`,
      '/trending?period=month',
      '/alerts',
    ];
    const answers = async () => {
      const bodies = [];
      for (const path of paths) bodies.push((await call(user, `/api/analytics${path}`).expect(200)).body);
      return bodies;
    };
    const asFree = await answers();
    expect(asFree.map(({ retention }) => retention.days)).toEqual(paths.map(() => 30));
    expect(asFree.slice(0, 3).map(({ data }) => data.totalClicks)).toEqual([1, 1, 1]);

    await setPlan(user.id, 'pro');

    const asPro = await answers();
    expect(asPro.map(({ retention }) => retention.days)).toEqual(paths.map(() => 90));
    expect(asPro.slice(0, 3).map(({ data }) => data.totalClicks)).toEqual([2, 2, 2]);
    expect(asPro[3].data.comparison[0].clicks).toBe(2);
    expect(asPro[4].data[0].previousClicks).toBe(1);
  });

  it('treats a paid plan that has ended as the free plan', async () => {
    const { user } = await createHistory('free');
    await setPlan(user.id, 'business', daysAgo(1));

    const res = await call(user, '/api/analytics/user').expect(200);

    expect(total(res)).toBe(1);
    expect(res.body.retention).toEqual({ days: 30, earliestDate: earliestFor(30), limited: true });
  });

  it('lets other clients read the retention of a download', async () => {
    const { user, linkId } = await createHistory('free');

    for (const path of [`/link/${linkId}/export/csv`, '/user/export/json', '/user']) {
      const res = await call(user, `/api/analytics${path}`)
        .set('Origin', 'http://localhost:3000')
        .expect(200);
      const exposed = String(res.headers['access-control-expose-headers']).toLowerCase();

      expect([path, exposed.split(/,\s*/)]).toEqual([path, expect.arrayContaining([RETENTION_HEADER])]);
      expect(exposed).toContain('retry-after');
    }
  });

  describe('trends', () => {
    const trending = async (user: TestUser, period: string) =>
      (await call(user, `/api/analytics/trending?period=${period}`).expect(200)).body;

    it('compare with an earlier period only as far as the plan reaches', async () => {
      const free = await createHistory('free');
      const pro = await createHistory('pro');

      // The month before the last one lies beyond the 30 days of the free plan
      const cut = await trending(free.user, 'month');
      expect(cut.data).toEqual([expect.objectContaining({ currentClicks: 1, previousClicks: 0 })]);
      expect(cut.retention).toEqual({ days: 30, earliestDate: earliestFor(30), limited: true });

      const whole = await trending(pro.user, 'month');
      expect(whole.data).toEqual([expect.objectContaining({ currentClicks: 1, previousClicks: 1 })]);
      expect(whole.retention).toEqual({ days: 90, earliestDate: earliestFor(90), limited: false });
    });

    it('are not cut for the periods that the plan covers', async () => {
      const { user } = await createHistory('free');

      for (const period of ['day', 'week']) {
        expect((await trending(user, period)).retention.limited).toBe(false);
      }
    });
  });

  describe('alerts', () => {
    it('know the countries of a link only as far as the plan reaches', async () => {
      const alertsFor = async (tier: Tier) => {
        const { user, link } = await createHistory(tier);
        await Analytics.insertMany([
          click(link, user.id, daysAgo(45.5), 'Italy'),
          click(link, user.id, new Date(Date.now() - 60 * 60 * 1000), 'Italy'),
        ]);
        return (await call(user, '/api/analytics/alerts').expect(200)).body;
      };

      const free = await alertsFor('free');
      expect(free.data).toEqual([expect.objectContaining({ type: 'new_countries' })]);
      expect(free.retention).toEqual({ days: 30, earliestDate: earliestFor(30), limited: true });

      const pro = await alertsFor('pro');
      expect(pro.data).toEqual([]);
      expect(pro.retention.days).toBe(90);
    });
  });

  describe('the first moment of the history', () => {
    it.each([
      ['2026-06-15T00:00:00.000Z', '2026-05-16T00:00:00.000Z'],
      ['2026-06-15T23:59:59.999Z', '2026-05-16T00:00:00.000Z'],
      ['2026-03-01T12:00:00.000Z', '2026-01-30T00:00:00.000Z'],
    ])('at %s is the start of the day 30 days before, in UTC: %s', async (now, earliest) => {
      const user = await createUser('free');

      expect(await getRetentionWindow(String(user.id), new Date(now))).toEqual({
        days: 30,
        earliestDate: new Date(earliest),
      });
    });

    it('is that of the free plan for a user who is not found', async () => {
      const window = await getRetentionWindow(String(new Types.ObjectId()));

      expect(window).toEqual({ days: 30, earliestDate: new Date(earliestFor(30)) });
    });

    it('belongs to the history, the millisecond before it does not', async () => {
      const user = await createUser('free');
      const link = await createLink(user.id);
      const earliest = new Date(earliestFor(30));
      await Analytics.insertMany([
        click(link, user.id, earliest),
        click(link, user.id, new Date(earliest.getTime() - 1)),
      ]);

      for (const path of ['/user', `/user/geographic?${wide()}`, `/link/${link._id}/summary?${wide()}`]) {
        const res = await call(user, `/api/analytics${path}`).expect(200);
        expect([path, total(res)]).toEqual([path, 1]);
      }
    });
  });

  it('answers the account-wide geographic view with countries, regions and cities of all links', async () => {
    const user = await createUser('free');
    const [first, second] = [await createLink(user.id), await createLink(user.id)];
    const berlin = { country: 'Germany', countryCode: 'DE', region: 'Berlin', city: 'Berlin', latitude: 52.5, longitude: 13.4 };
    const brest = { country: 'France', countryCode: 'FR', region: 'Brittany', city: 'Brest', latitude: 48.4, longitude: -4.5 };
    await Analytics.insertMany([
      { ...click(first, user.id, daysAgo(2)), location: berlin },
      { ...click(second, user.id, daysAgo(3)), location: berlin },
      { ...click(second, user.id, daysAgo(4)), location: brest },
      // Not in the 30 days of the plan
      { ...click(first, user.id, daysAgo(45)), location: brest },
      // A click whose place is not known counts, but has no row
      { ...click(first, user.id, daysAgo(5)), location: {} },
    ]);
    const endDate = new Date().toISOString();

    const res = await call(
      user,
      `/api/analytics/user/geographic?startDate=${daysAgo(60).toISOString()}&endDate=${endDate}`
    ).expect(200);

    expect(res.body).toEqual({
      success: true,
      data: {
        totalClicks: 4,
        clicksByCountry: [
          {
            country: 'Germany',
            countryCode: 'DE',
            coordinates: { latitude: 52.5, longitude: 13.4 },
            clicks: 2,
            percentage: 50,
          },
          {
            country: 'France',
            countryCode: 'FR',
            coordinates: { latitude: 48.4, longitude: -4.5 },
            clicks: 1,
            percentage: 25,
          },
        ],
        clicksByRegion: [
          { country: 'Germany', region: 'Berlin', clicks: 2, percentage: 50 },
          { country: 'France', region: 'Brittany', clicks: 1, percentage: 25 },
        ],
        clicksByCity: [
          { country: 'Germany', region: 'Berlin', city: 'Berlin', clicks: 2, percentage: 50 },
          { country: 'France', region: 'Brittany', city: 'Brest', clicks: 1, percentage: 25 },
        ],
        dateRange: { startDate: earliestFor(30), endDate },
      },
      retention: { days: 30, earliestDate: earliestFor(30), limited: true },
    });
  });

  it('does not add the field to answers outside analytics', async () => {
    const { user } = await createHistory('free');

    const res = await call(user, '/api/links').expect(200);

    expect(res.body.retention).toBeUndefined();
    expect(res.headers[RETENTION_HEADER]).toBeUndefined();
  });
});
