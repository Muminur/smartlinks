import request from 'supertest';
import { Types } from 'mongoose';
import app from '../../src/app';
import * as redis from '../../src/config/redis';
import Analytics from '../../src/models/analytics.model';
import Link, { ILinkDocument } from '../../src/models/link.model';
import User from '../../src/models/user.model';
import { authService } from '../../src/services/auth.service';
import { getUserClickExport } from '../../src/services/userAnalytics.service';
import { toCsvChunks, toCsvLine, toJsonChunks } from '../../src/utils/exportUtils';
import { clearDatabase } from '../helpers/db.helper';

const DAY_MS = 24 * 60 * 60 * 1000;
const STATS = ['timeline', 'referrers', 'devices', 'geographic', 'performance'];
const EXPORTS = ['export/csv', 'export/json'];
const ENDPOINTS = [...STATS, ...EXPORTS];

let sequence = 0;
let clientIp: string;

interface TestUser {
  id: Types.ObjectId;
  auth: string;
}

const createUser = async (): Promise<TestUser> => {
  const email = `user-analytics-${++sequence}@example.com`;
  const password = 'Test123456';
  // The ranges of these tests go back further than the free plan does. What a plan
  // hides is tested in analyticsRetention.integration.test.ts.
  const plan = { type: 'enterprise', endDate: new Date(Date.now() + 365 * DAY_MS) };
  const user = await User.create({ name: 'Test User', email, password, plan });
  const { tokens } = await authService.login({ email, password });
  return { id: user._id as Types.ObjectId, auth: `Bearer ${tokens.accessToken}` };
};

const createLink = (userId?: Types.ObjectId): Promise<ILinkDocument> => {
  const slug = `user-analytics-${++sequence}`;
  return Link.create({
    slug,
    originalUrl: `https://example.com/${slug}`,
    shortUrl: `http://localhost:5000/${slug}`,
    userId,
  } as Partial<ILinkDocument>) as Promise<ILinkDocument>;
};

const click = (
  link: ILinkDocument,
  userId: Types.ObjectId,
  timestamp: Date | string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> => ({
  linkId: link._id,
  userId,
  timestamp: new Date(timestamp),
  ip: 'aaaaaaaaaaaaaaaa',
  location: {
    country: 'Germany',
    countryCode: 'DE',
    region: 'Berlin',
    city: 'Berlin',
    latitude: 52.5,
    longitude: 13.4,
  },
  device: { type: 'mobile', brand: 'Apple', model: 'iPhone' },
  os: { name: 'iOS', version: '18' },
  browser: { name: 'Safari', version: '18' },
  referrer: { url: 'https://google.com/', domain: 'google.com', type: 'search' },
  utm: { source: 'news', medium: 'email', campaign: 'launch' },
  ...extra,
});

const record = (clicks: Array<Record<string, unknown>>) =>
  Analytics.collection.insertMany(clicks);

const get = (path: string, auth?: string, query: Record<string, string> = {}): request.Test => {
  const req = request(app)
    .get(`/api/analytics/user/${path}`)
    .query(query)
    .set('X-Forwarded-For', clientIp);
  return auth ? req.set('Authorization', auth) : req;
};

/** The number of clicks an endpoint's response is based on */
const countClicks = (path: string, res: request.Response): number => {
  if (path === 'export/csv') return res.text.trim().split('\r\n').length - 1;
  if (path === 'export/json') return res.body.data.length;
  if (path === 'timeline') {
    return res.body.data.timeline.reduce(
      (sum: number, bucket: { clicks: number }) => sum + bucket.clicks,
      0
    );
  }
  return res.body.data.totalClicks;
};

const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY_MS);

describe('Account-level analytics', () => {
  beforeEach(async () => {
    // A fresh IP and fresh users keep one test's requests from counting
    // against another's rate limits
    sequence += 1;
    clientIp = `10.1.${Math.floor(sequence / 250)}.${(sequence % 250) + 1}`;
    (redis.getRedisClient as jest.Mock).mockReturnValue(null);
    (redis.isRedisAvailable as jest.Mock).mockReturnValue(false);
    await clearDatabase();
  });

  afterAll(clearDatabase);

  describe.each(ENDPOINTS)('GET /user/%s', (path) => {
    it('requires authentication', async () => {
      await get(path).expect(401);
    });

    it('covers all links of the caller and nobody else', async () => {
      const [user, other] = [await createUser(), await createUser()];
      const links = [await createLink(user.id), await createLink(user.id)];
      const foreign = await createLink(other.id);
      await record([
        click(links[0], user.id, daysAgo(1)),
        click(links[1], user.id, daysAgo(2)),
        click(foreign, other.id, daysAgo(1)),
      ]);

      expect(countClicks(path, await get(path, user.auth).expect(200))).toBe(2);
      expect(countClicks(path, await get(path, other.auth).expect(200))).toBe(1);
    });

    it('ignores links that were transferred, deleted or have no owner', async () => {
      const [user, other] = [await createUser(), await createUser()];
      const kept = await createLink(user.id);
      const transferred = await createLink(user.id);
      const deleted = await createLink(user.id);
      const ownerless = await createLink();
      await record([
        click(kept, user.id, daysAgo(1)),
        click(transferred, user.id, daysAgo(1)),
        click(deleted, user.id, daysAgo(1)),
        click(ownerless, user.id, daysAgo(1)),
      ]);
      await Link.updateOne({ _id: transferred._id }, { userId: other.id });
      await Link.deleteOne({ _id: deleted._id });

      expect(countClicks(path, await get(path, user.auth).expect(200))).toBe(1);
      // The new owner does not get to see the previous owner's clicks either
      expect(countClicks(path, await get(path, other.auth).expect(200))).toBe(0);
    });

    it('defaults to the last 30 days and honours the given range', async () => {
      const user = await createUser();
      const link = await createLink(user.id);
      await record([1, 29, 31, 60].map((days) => click(link, user.id, daysAgo(days))));

      expect(countClicks(path, await get(path, user.auth).expect(200))).toBe(2);
      const range = { startDate: daysAgo(61).toISOString(), endDate: daysAgo(30).toISOString() };
      expect(countClicks(path, await get(path, user.auth, range).expect(200))).toBe(2);
    });

    it('refuses invalid and overlong ranges', async () => {
      const user = await createUser();
      const maxDays = path === 'timeline' ? 365 : 730;
      const start = (days: number): Record<string, string> => ({
        startDate: daysAgo(days).toISOString(),
        endDate: new Date().toISOString(),
      });

      await get(path, user.auth, start(maxDays - 1)).expect(200);
      const tooLong = await get(path, user.auth, start(maxDays + 1)).expect(400);
      expect(tooLong.body.error.message).toContain(`${maxDays} days`);
      // Leaving out the end does not lift the limit
      await get(path, user.auth, { startDate: '2001-01-01' }).expect(400);

      await get(path, user.auth, { startDate: 'yesterday' }).expect(400);
      await get(path, user.auth, { startDate: '2026-02-02', endDate: '2026-02-01' }).expect(400);
      await get(`${path}?startDate=2026-11-01&startDate=2026-12-01`, user.auth).expect(400);
    });

    it('never returns IP addresses, hashed or not', async () => {
      const user = await createUser();
      await record([click(await createLink(user.id), user.id, daysAgo(1), { ip: '203.0.113.9' })]);

      const res = await get(path, user.auth).expect(200);
      expect(res.text).not.toContain('203.0.113.9');
      expect(res.text).not.toMatch(/"ip"/);
    });
  });

  it('keeps GET /user working', async () => {
    const user = await createUser();
    await request(app)
      .get('/api/analytics/user')
      .set('X-Forwarded-For', clientIp)
      .set('Authorization', user.auth)
      .expect(200);
  });

  describe('timeline', () => {
    it('fills empty buckets', async () => {
      const user = await createUser();
      const link = await createLink(user.id);
      await record([
        click(link, user.id, '2026-03-01T23:59:59Z'),
        click(link, user.id, '2026-03-04T00:00:00Z'),
        click(link, user.id, '2026-03-04T05:00:00Z', { ip: 'bbbbbbbbbbbbbbbb' }),
        click(link, user.id, '2026-03-04T06:00:00Z'),
      ]);

      const day = await get('timeline', user.auth, {
        startDate: '2026-03-01T12:00:00Z',
        endDate: '2026-03-05T00:00:00Z',
      }).expect(200);
      expect(day.body.data).toEqual({
        period: 'day',
        timeline: [
          { period: '2026-03-01', clicks: 1, uniqueVisitors: 1 },
          { period: '2026-03-02', clicks: 0, uniqueVisitors: 0 },
          { period: '2026-03-03', clicks: 0, uniqueVisitors: 0 },
          { period: '2026-03-04', clicks: 3, uniqueVisitors: 2 },
          { period: '2026-03-05', clicks: 0, uniqueVisitors: 0 },
        ],
        dateRange: { startDate: '2026-03-01T12:00:00.000Z', endDate: '2026-03-05T00:00:00.000Z' },
      });

      const hour = await get('timeline', user.auth, {
        period: 'hour',
        startDate: '2026-03-01T22:30:00Z',
        endDate: '2026-03-02T00:00:00Z',
      }).expect(200);
      expect(hour.body.data.timeline).toEqual([
        { period: '2026-03-01 22:00', clicks: 0, uniqueVisitors: 0 },
        { period: '2026-03-01 23:00', clicks: 1, uniqueVisitors: 1 },
        { period: '2026-03-02 00:00', clicks: 0, uniqueVisitors: 0 },
      ]);
    });

    it.each([
      ['hour', 6],
      ['day', 364],
      ['week', 720],
      ['month', 720],
    ])('labels %s buckets like the per-link timeline', async (period, days) => {
      const user = await createUser();
      const link = await createLink(user.id);
      const step = period === 'hour' ? DAY_MS / 24 : DAY_MS;
      const now = Date.now();
      const count = (days * DAY_MS) / step;
      await record(
        Array.from({ length: count }, (_, i) => click(link, user.id, new Date(now - i * step)))
      );
      const query = {
        period,
        startDate: new Date(now - (count - 1) * step).toISOString(),
        endDate: new Date(now).toISOString(),
      };

      const res = await get('timeline', user.auth, query).expect(200);
      const perLink = await request(app)
        .get(`/api/analytics/link/${link._id}/timeline`)
        .query(query)
        .set('X-Forwarded-For', clientIp)
        .set('Authorization', user.auth)
        .expect(200);

      // Every bucket has a click, so there are no gaps for the two to differ in
      expect(res.body.data.timeline).toEqual(perLink.body.data.timeline);
      expect(countClicks('timeline', res)).toBe(count);
    });

    it('defaults to a week by the hour and applies the limit of each period', async () => {
      const user = await createUser();

      const res = await get('timeline', user.auth, { period: 'hour' }).expect(200);
      expect(res.body.data.timeline).toHaveLength(7 * 24 + 1);

      for (const [period, maxDays] of [['hour', 7], ['day', 365], ['week', 730], ['month', 1825]]) {
        const query = (days: number) => ({
          period: String(period),
          startDate: daysAgo(days).toISOString(),
          endDate: new Date().toISOString(),
        });
        await get('timeline', user.auth, query(Number(maxDays) - 1)).expect(200);
        await get('timeline', user.auth, query(Number(maxDays) + 1)).expect(400);
      }
      await get('timeline', user.auth, { period: 'minute' }).expect(400);
    });
  });

  it.each(['referrers', 'devices', 'geographic', 'performance'])(
    'returns the same %s as the per-link endpoint',
    async (path) => {
      const user = await createUser();
      const link = await createLink(user.id);
      const desktop = {
        ip: 'bbbbbbbbbbbbbbbb',
        location: { country: 'France', countryCode: 'FR', region: 'Brittany', city: 'Brest', latitude: 48.4, longitude: -4.5 },
        device: { type: 'desktop', brand: 'Dell', model: 'XPS' },
        os: { name: 'Windows', version: '11' },
        browser: { name: 'Firefox', version: '140' },
        referrer: { url: 'https://t.co/x', domain: 't.co', type: 'social' },
        utm: { source: 'ads', medium: 'cpc', campaign: 'spring' },
      };
      // Wednesday 14:00 twice, Thursday 09:00 once
      await record([
        click(link, user.id, '2026-04-01T14:00:00Z'),
        click(link, user.id, '2026-04-01T14:30:00Z'),
        click(link, user.id, '2026-04-02T09:00:00Z', desktop),
      ]);
      const query = { startDate: '2026-04-01T00:00:00.000Z', endDate: '2026-04-03T00:00:00.000Z' };

      const { data } = (await get(path, user.auth, query).expect(200)).body;
      const perLink = await request(app)
        .get(`/api/analytics/link/${link._id}/${path}`)
        .query(path === 'performance' ? {} : query)
        .set('X-Forwarded-For', clientIp)
        .set('Authorization', user.auth)
        .expect(200);

      expect(data.totalClicks).toBe(3);
      if (path === 'performance') {
        // The per-link endpoint covers all time and has no range to report
        expect(data).toEqual({ ...perLink.body.data, dateRange: query });
        expect(data).toMatchObject({ uniqueVisitors: 2, engagementRate: 66.67 });
        expect(data.peakHour).toBe(14);
      } else {
        expect(data).toEqual(perLink.body.data);
      }
    }
  );

  it.each(STATS)('answers with zeroes for %s without any clicks', async (path) => {
    const user = await createUser();
    const res = await get(path, user.auth).expect(200);
    expect(countClicks(path, res)).toBe(0);
    if (path === 'performance') {
      expect(res.body.data).toMatchObject({ uniqueVisitors: 0, engagementRate: 0, peakHour: null });
    }
  });

  describe('exports', () => {
    it('neutralises spreadsheet formulas in CSV', async () => {
      const user = await createUser();
      const link = await createLink(user.id);
      await record([
        click(link, user.id, daysAgo(1), {
          location: { country: 'Brazil', latitude: 0, longitude: -46.6 },
          referrer: { url: '=HYPERLINK("http://evil.example","x")', domain: '@evil', type: '-1+1' },
          utm: { source: '+1', medium: '\tx', campaign: '\r=1', term: 'a\nb', content: 'ok, "fine"' },
        }),
      ]);

      const res = await get('export/csv', user.auth).expect(200);
      expect(res.headers['content-type']).toMatch('text/csv');
      expect(res.headers['content-disposition']).toMatch(
        /^attachment; filename="analytics-all-links-\d{4}-\d\d-\d\d\.csv"$/
      );
      expect(res.text).toMatch(/^Timestamp,Link ID,Slug,/);
      expect(res.text).toContain(`,${link.slug},Brazil,`);
      for (const cell of [
        `"'=HYPERLINK(""http://evil.example"",""x"")"`,
        `,'@evil,`,
        `,'-1+1,`,
        `,'+1,`,
        `,'\tx,`,
        `,"'\r=1",`,
        `,"a\nb",`,
        `,"ok, ""fine"""\r\n`,
      ]) {
        expect(res.text).toContain(cell);
      }
      // Real numbers stay numbers
      expect(res.text).toContain(',-46.6,');
    });

    it('says when a file is complete', async () => {
      const user = await createUser();
      await record([click(await createLink(user.id), user.id, daysAgo(1))]);

      const res = await get('export/json', user.auth).expect(200);
      expect(res.headers).toMatchObject({
        'x-total-count': '1',
        'x-export-limit': '50000',
        'x-export-truncated': 'false',
      });
      expect(res.headers['access-control-expose-headers']).toContain('X-Export-Truncated');
      expect(res.body.metadata).toMatchObject({ totalRecords: 1, recordsInFile: 1, truncated: false });
    });

    it('stops at the limit, newest clicks first, and says so', async () => {
      const user = await createUser();
      const link = await createLink(user.id);
      await record([3, 1, 2].map((days) => click(link, user.id, daysAgo(days))));
      const range = { startDate: daysAgo(10), endDate: new Date() };

      const { total, rows } = await getUserClickExport(String(user.id), range, 2);
      let text = '';
      for await (const chunk of toJsonChunks(rows, total)) text += chunk;

      const file = JSON.parse(text);
      expect(file.metadata).toEqual({ totalRecords: 3, recordsInFile: 2, truncated: true });
      const times = file.data.map((row: { timestamp: string }) => Date.parse(row.timestamp));
      expect(times[0]).toBeGreaterThan(times[1]);
      expect(times[1]).toBeGreaterThan(daysAgo(2.5).getTime());
    });

    it('flags a truncated download over HTTP', async () => {
      const user = await createUser();
      const link = await createLink(user.id);
      await record(
        Array.from({ length: 50001 }, () => ({
          linkId: link._id,
          userId: user.id,
          timestamp: daysAgo(1),
        }))
      );

      const res = await get('export/csv', user.auth).expect(200);
      expect(res.headers).toMatchObject({ 'x-total-count': '50001', 'x-export-truncated': 'true' });
      expect(res.headers['content-disposition']).toContain('-truncated.csv');
      expect(countClicks('export/csv', res)).toBe(50000);
    });

    it('formats rows in chunks without losing any', async () => {
      async function* rows() {
        for (let n = 0; n < 1001; n++) yield { n };
      }
      const chunks: string[] = [];
      for await (const chunk of toCsvChunks(rows(), [['N', 'n']])) chunks.push(chunk);

      expect(chunks).toHaveLength(3);
      expect(chunks.join('').trim().split('\r\n')).toHaveLength(1002);
      expect(toCsvLine([null, undefined, false, -1, '-1'])).toBe(",,false,-1,'-1\r\n");
    });

    it('limits exports per user', async () => {
      const [user, other] = [await createUser(), await createUser()];
      for (let i = 0; i < 10; i++) {
        await get(EXPORTS[i % 2], user.auth).expect(200);
      }
      const limited = await get('export/csv', user.auth).expect(429);
      expect(limited.body.error.code).toBe('ANALYTICS_LIMIT_EXCEEDED');
      await get('export/csv', other.auth).expect(200);
    });
  });
});
