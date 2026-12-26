import request from 'supertest';
import { Types } from 'mongoose';
import app from '../../src/app';
import * as redis from '../../src/config/redis';
import Analytics from '../../src/models/analytics.model';
import Link, { ILinkDocument } from '../../src/models/link.model';
import User from '../../src/models/user.model';
import { authService } from '../../src/services/auth.service';
import { clearDatabase } from '../helpers/db.helper';
import { createFakeRedis } from '../unit/hardening/helpers';

const DAY_MS = 24 * 60 * 60 * 1000;

let sequence = 0;
let clientIp: string;

/** A cache whose entries expire as in Redis, on a clock that the test moves */
const connectCache = () => {
  const fake = createFakeRedis();
  const expiry = new Map<string, number>();
  const lifetimes: Array<{ key: string; seconds: number }> = [];
  let elapsedMs = 0;
  const client = {
    ...fake,
    setEx: async (key: string, seconds: number, value: string) => {
      lifetimes.push({ key, seconds });
      expiry.set(key, elapsedMs + seconds * 1000);
      return fake.setEx(key, seconds, value);
    },
    get: async (key: string) => {
      if ((expiry.get(key) ?? Infinity) <= elapsedMs) fake.store.delete(key);
      return fake.get(key);
    },
  };
  (redis.getRedisClient as jest.Mock).mockReturnValue(client);
  return {
    /** How long every analytics answer was cached for, in seconds */
    analyticsLifetimes: () => lifetimes.filter(({ key }) => key.startsWith('analytics:') && !key.includes(':v:')),
    wait: (seconds: number) => {
      elapsedMs += seconds * 1000;
    },
  };
};

const createOwner = async () => {
  const email = `freshness-${++sequence}@example.com`;
  const password = 'Test123456';
  const user = await User.create({ name: 'Test User', email, password });
  const { tokens } = await authService.login({ email, password });
  const id = user._id as Types.ObjectId;
  const slug = `freshness-${sequence}`;
  const link = (await Link.create({
    slug,
    originalUrl: `https://example.com/${slug}`,
    shortUrl: `http://localhost:5000/${slug}`,
    userId: id,
  } as Partial<ILinkDocument>)) as ILinkDocument;
  return { id, auth: `Bearer ${tokens.accessToken}`, link, linkId: String(link._id) };
};

type Owner = Awaited<ReturnType<typeof createOwner>>;

const recordClick = (owner: Owner, minutesAgo: number) =>
  Analytics.create({
    linkId: owner.link._id,
    userId: owner.id,
    timestamp: new Date(Date.now() - minutesAgo * 60_000),
    ip: (Date.now() + sequence++).toString(16).padStart(16, '0'),
    location: { country: 'Germany', countryCode: 'DE', region: 'Berlin', city: 'Berlin' },
    device: { type: 'mobile', brand: 'Apple', model: 'iPhone' },
    os: { name: 'iOS', version: '18' },
    browser: { name: 'Safari', version: '18' },
    referrer: { url: 'https://google.com/', domain: 'google.com', type: 'search' },
  });

const call = (owner: Owner, path: string, body?: object) => {
  const target = body
    ? request(app).post(`/api/analytics${path}`).send(body)
    : request(app).get(`/api/analytics${path}`);
  return target.set('Authorization', owner.auth).set('X-Forwarded-For', clientIp).expect(200);
};

describe('freshness of cached analytics', () => {
  // A fixed range, so that a repeated request asks for the same cached answer
  const startDate = new Date(Date.now() - 3 * DAY_MS).toISOString();
  const range = `startDate=${startDate}&endDate=${new Date(Date.now() + DAY_MS).toISOString()}`;

  interface CachedQuery {
    name: string;
    path: (linkId: string) => string;
    body?: (linkId: string) => object;
    /** The number of clicks in the answer */
    clicks: (data: any) => number;
  }
  const totalClicks = (data: any): number => data.totalClicks;

  /** Every analytics query whose answer is cached */
  const cached: CachedQuery[] = [
    { name: 'link summary', path: (id) => `/link/${id}/summary?${range}`, clicks: totalClicks },
    { name: 'link geographic', path: (id) => `/link/${id}/geographic?${range}`, clicks: totalClicks },
    { name: 'link devices', path: (id) => `/link/${id}/devices?${range}`, clicks: totalClicks },
    { name: 'link referrers', path: (id) => `/link/${id}/referrers?${range}`, clicks: totalClicks },
    ...['hour', 'day', 'week', 'month', 'year'].map(
      (period): CachedQuery => ({
        name: `link timeline by ${period}`,
        path: (id) => `/link/${id}/timeline?period=${period}&${range}`,
        clicks: (data) =>
          data.timeline.reduce((sum: number, bucket: { clicks: number }) => sum + bucket.clicks, 0),
      })
    ),
    { name: 'link performance', path: (id) => `/link/${id}/performance`, clicks: totalClicks },
    { name: 'account overview', path: () => '/user', clicks: totalClicks },
    {
      name: 'comparison',
      path: (id) => `/compare?linkIds=${id}&${range}`,
      clicks: (data) => data.comparison[0].clicks,
    },
    { name: 'trends', path: () => '/trending?period=week', clicks: (data) => data[0].currentClicks },
    {
      name: 'custom report',
      path: () => '/custom-report',
      body: (id) => ({ linkIds: [id], startDate }),
      clicks: (data) => data.links[0].totalClicks,
    },
  ];

  beforeEach(async () => {
    sequence += 1;
    clientIp = `10.5.${Math.floor(sequence / 250)}.${(sequence % 250) + 1}`;
    await clearDatabase();
  });
  afterAll(clearDatabase);

  it('keeps no analytics answer for longer than a minute', async () => {
    const owner = await createOwner();
    await recordClick(owner, 5);
    const cache = connectCache();

    for (const { path, body } of cached) await call(owner, path(owner.linkId), body?.(owner.linkId));
    await call(owner, '/alerts');

    const lifetimes = cache.analyticsLifetimes();
    expect(lifetimes.length).toBeGreaterThanOrEqual(cached.length + 1);
    expect(lifetimes.filter(({ seconds }) => seconds > 60 || seconds <= 0)).toEqual([]);
  });

  it.each(cached)('shows a new click in the $name after a minute at the latest', async ({ path, clicks, body }) => {
    const owner = await createOwner();
    await recordClick(owner, 5);
    const cache = connectCache();
    const read = async () => clicks((await call(owner, path(owner.linkId), body?.(owner.linkId))).body.data);
    expect(await read()).toBe(1);

    await recordClick(owner, 0);
    cache.wait(59);
    // Still the answer from the cache: that it is used at all is what makes this test mean something
    expect(await read()).toBe(1);

    cache.wait(2);
    expect(await read()).toBe(2);
  });

  it('shows a new click at once in the account figures that are not cached', async () => {
    const owner = await createOwner();
    await recordClick(owner, 5);
    connectCache();
    const read = async (path: string) => (await call(owner, `/user/${path}?${range}`)).body.data.totalClicks;
    const paths = ['geographic', 'devices', 'referrers', 'performance'];
    for (const path of paths) expect([path, await read(path)]).toEqual([path, 1]);

    await recordClick(owner, 0);

    for (const path of paths) expect([path, await read(path)]).toEqual([path, 2]);
  });
});
