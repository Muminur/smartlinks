import express, { Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { AddressInfo } from 'net';
import { Readable, Writable } from 'stream';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import app from '../../src/app';
import * as redis from '../../src/config/redis';
import { conditionalRateLimit } from '../../src/middleware/smartRateLimiter';
import Analytics from '../../src/models/analytics.model';
import Link from '../../src/models/link.model';
import User from '../../src/models/user.model';
import { authService } from '../../src/services/auth.service';
import { streamCSVExport } from '../../src/utils/exportUtils';
import { clearDatabase } from '../helpers/db.helper';

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY_MS);

let sequence = 0;
let clientIp: string;

interface Account {
  id: Types.ObjectId;
  auth: string;
  linkId: Types.ObjectId;
  slug: string;
}

/** A user with one link */
const createAccount = async (): Promise<Account> => {
  const n = ++sequence;
  const email = `link-analytics-${n}@example.com`;
  const password = 'Test123456';
  const user = await User.create({ name: 'Test User', email, password });
  const { tokens } = await authService.login({ email, password });
  const slug = `link-analytics-${n}`;
  const link = await Link.create({
    slug,
    originalUrl: `https://example.com/${slug}`,
    shortUrl: `http://localhost:5000/${slug}`,
    userId: user._id,
  });
  return {
    id: user._id as Types.ObjectId,
    auth: `Bearer ${tokens.accessToken}`,
    linkId: link._id as Types.ObjectId,
    slug,
  };
};

const record = (account: Account, clicks: Array<Record<string, unknown>>) =>
  Analytics.collection.insertMany(
    clicks.map((click) => ({
      linkId: account.linkId,
      userId: account.id,
      timestamp: daysAgo(1),
      ...click,
    }))
  );

const get = (path: string, auth?: string, query: Record<string, string> = {}): request.Test => {
  const req = request(app).get(`/api/analytics/${path}`).query(query).set('X-Forwarded-For', clientIp);
  return auth ? req.set('Authorization', auth) : req;
};

describe('Per-link analytics', () => {
  beforeEach(async () => {
    sequence += 1;
    clientIp = `10.2.${Math.floor(sequence / 250)}.${(sequence % 250) + 1}`;
    (redis.getRedisClient as jest.Mock).mockReturnValue(null);
    (redis.isRedisAvailable as jest.Mock).mockReturnValue(false);
    await clearDatabase();
  });

  afterAll(clearDatabase);

  describe('CSV export', () => {
    it('neutralises formulas, quotes line breaks and keeps 0 coordinates', async () => {
      const account = await createAccount();
      await record(account, [
        {
          location: { country: 'Nowhere', latitude: 0, longitude: 0 },
          referrer: { url: '=HYPERLINK("http://evil.example")', domain: '@evil', type: 'direct' },
          utm: { source: 'a\nb', medium: '+1', campaign: '-1', term: 'x', content: 'y' },
        },
      ]);

      const res = await get(`link/${account.linkId}/export/csv`, account.auth).expect(200);

      expect(res.text).toContain(',0,0,');
      expect(res.text).toContain(`"'=HYPERLINK(""http://evil.example"")"`);
      expect(res.text).toContain(`,'@evil,`);
      expect(res.text).toContain(`,"a\nb",'+1,'-1,x,y`);
      expect(res.headers['content-disposition']).toMatch(
        new RegExp(`^attachment; filename="analytics-${account.slug}-\\d{4}-\\d\\d-\\d\\d\\.csv"$`)
      );
      expect(res.headers).toMatchObject({
        'x-total-count': '1',
        'x-export-limit': '50000',
        'x-export-truncated': 'false',
      });
      // Along with the headers that the CORS middleware exposes on every response
      expect(res.headers['access-control-expose-headers'].split(/, ?/)).toEqual(
        expect.arrayContaining([
          'Retry-After',
          'Content-Disposition',
          'X-Total-Count',
          'X-Export-Limit',
          'X-Export-Truncated',
        ])
      );
    });

    it('writes the same rows as the account-level export', async () => {
      const account = await createAccount();
      await record(account, [
        { location: { country: '=x', latitude: 0, longitude: -1.5 }, utm: { source: 'a\r\nb,"c"' } },
        { timestamp: daysAgo(2), os: { name: '\ttab' } },
      ]);
      const withoutSlug = (text: string) => text.split(account.slug).join('');

      const perLink = await get(`link/${account.linkId}/export/csv`, account.auth).expect(200);
      const all = await get('user/export/csv', account.auth).expect(200);

      expect(perLink.text).toBe(withoutSlug(all.text));
    });

    it('stops at 50,000 clicks and says so', async () => {
      const account = await createAccount();
      await record(account, Array.from({ length: 50001 }, () => ({})));

      const res = await get(`link/${account.linkId}/export/csv`, account.auth).expect(200);

      expect(res.headers).toMatchObject({ 'x-total-count': '50001', 'x-export-truncated': 'true' });
      expect(res.text.trim().split(/\r?\n/)).toHaveLength(50001); // with the header
    });

    /** Replace the database cursor by rows that fail after a while */
    const failAfter = (rows: number) => {
      const close = jest.fn();
      jest.spyOn(mongoose.Query.prototype, 'cursor').mockImplementation((() => {
        const source = Readable.from(
          (async function* () {
            for (let i = 0; i < rows; i++) {
              yield { linkId: 'x', timestamp: new Date(), utm: { source: 'u'.repeat(500) } };
            }
            throw new Error('connection lost');
          })()
        );
        return Object.assign(source, { close });
      }) as never);
      return close;
    };

    /** How a download over a real connection ends */
    const download = async (account: Account): Promise<string> => {
      const server = app.listen(0);
      try {
        const { port } = server.address() as AddressInfo;
        const res = await fetch(
          `http://127.0.0.1:${port}/api/analytics/link/${account.linkId}/export/csv`,
          { headers: { Authorization: account.auth }, signal: AbortSignal.timeout(4000) }
        );
        if (!res.ok) return `status ${res.status}`;
        await res.text();
        return 'completed';
      } catch (error) {
        return (error as Error).name === 'TimeoutError' ? 'hung' : 'broken off';
      } finally {
        server.closeAllConnections();
        server.close();
      }
    };

    it('breaks the connection when it fails midway', async () => {
      const account = await createAccount();
      const close = failAfter(2000);
      expect(await download(account)).toBe('broken off');
      expect(close).toHaveBeenCalled();
    });

    it('answers 500 when it fails before the first row', async () => {
      const account = await createAccount();
      failAfter(0);
      expect(await download(account)).toBe('status 500');
    });

    it('waits for slow clients instead of buffering the file', async () => {
      const account = await createAccount();
      await record(account, Array.from({ length: 6000 }, () => ({ utm: { source: 'u'.repeat(200) } })));
      let buffered = 0;
      let written = 0;
      const slow = Object.assign(
        new Writable({
          write(chunk: Buffer, _encoding, done) {
            written += chunk.length;
            buffered = Math.max(buffered, slow.writableLength);
            setTimeout(done, 1);
          },
        }),
        { setHeader: jest.fn() }
      );
      const finished = new Promise((resolve) => {
        slow.on('finish', resolve);
        setTimeout(resolve, 5000).unref();
      });

      await streamCSVExport(
        Analytics.find({ linkId: account.linkId }),
        slow as unknown as Response,
        'x.csv'
      );
      await finished;

      expect(buffered).toBeLessThan(500_000);
      expect(written).toBeGreaterThan(1_500_000);
    });
  });

  describe('date ranges', () => {
    const PATHS: Array<[string, number]> = [
      ['', 730],
      ['/summary', 730],
      ['/geographic', 730],
      ['/devices', 730],
      ['/referrers', 730],
      ['/export/json', 730],
      ['/timeline', 365],
      ['/timeline?period=hour', 7],
      ['/timeline?period=week', 730],
      ['/timeline?period=month', 1825],
      ['/timeline?period=year', 3650],
    ];

    it.each(PATHS)('are limited on /link/:id%s with only a start date', async (path, maxDays) => {
      const account = await createAccount();
      const from = (days: number) =>
        get(`link/${account.linkId}${path}`, account.auth, { startDate: daysAgo(days).toISOString() });

      await from(maxDays - 1).expect(200);
      const res = await from(maxDays + 1).expect(400);
      expect(res.body.error.message).toMatch(/^Date range .*cannot exceed/);

      const future = await from(-1).expect(400);
      expect(future.body.error.message).toBe('Start date must be before end date');
    });

    it.each<Record<string, string>>([{}, { endDate: new Date().toISOString() }])(
      'start 30 days before the end by default: %j',
      async (query) => {
        const account = await createAccount();
        await record(account, [1, 29, 32, 400].map((days) => ({ timestamp: daysAgo(days) })));

        const res = await get(`link/${account.linkId}/devices`, account.auth, query).expect(200);

        expect(res.body.data.totalClicks).toBe(2);
        const { startDate, endDate } = res.body.data.dateRange;
        expect(Date.parse(endDate) - Date.parse(startDate)).toBe(30 * DAY_MS);
      }
    );

    it('start 7 days before the end by default on an hourly timeline', async () => {
      const account = await createAccount();
      const res = await get(`link/${account.linkId}/timeline?period=hour`, account.auth).expect(200);
      const { startDate, endDate } = res.body.data.dateRange;
      expect(Date.parse(endDate) - Date.parse(startDate)).toBe(7 * DAY_MS);
    });

    it('are limited on /compare too', async () => {
      const account = await createAccount();
      const compare = (query: Record<string, string>) =>
        get('compare', account.auth, { linkIds: String(account.linkId), ...query });

      await compare({}).expect(200);
      await compare({ startDate: daysAgo(729).toISOString() }).expect(200);
      await compare({ startDate: daysAgo(731).toISOString() }).expect(400);
      await compare({ startDate: '2020-01-01', endDate: '2026-01-01' }).expect(400);
      await compare({ startDate: '2026-02-01', endDate: '2026-01-01' }).expect(400);
    });
  });

  describe('rate limits', () => {
    const expectLimited = (res: request.Response): void => {
      expect(res.status).toBe(429);
      expect(res.body).toEqual({
        success: false,
        error: { code: 'ANALYTICS_LIMIT_EXCEEDED', message: expect.stringContaining('Too many') },
      });
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(60);
    };

    it('allow 120 requests a minute per user, whatever address or headers they send', async () => {
      const [user, other] = [await createAccount(), await createAccount()];
      const paths = [`link/${user.linkId}/performance`, 'user/devices', 'trending', 'alerts'];
      const send = (i: number, account = user) =>
        get(paths[i % paths.length], account.auth)
          .set('X-Forwarded-For', `10.3.0.${(i % 250) + 1}`)
          .set('X-User-Id', String(i));

      for (let i = 0; i < 120; i++) await send(i).expect(200);

      for (let i = 120; i < 124; i++) expectLimited(await send(i));
      // Another user at the same address has their own allowance
      await get('user/devices', other.auth).set('X-Forwarded-For', '10.3.0.1').expect(200);
    });

    it('allow 10 exports a minute per user over all export routes', async () => {
      const user = await createAccount();
      const paths = [
        `link/${user.linkId}/export/csv`,
        `link/${user.linkId}/export/json`,
        'user/export/csv',
        'user/export/json',
      ];

      for (let i = 0; i < 10; i++) await get(paths[i % 4], user.auth).expect(200);

      for (const path of paths) expectLimited(await get(path, user.auth));
      await get(`link/${user.linkId}/devices`, user.auth).expect(200);
    });

    it('run after authentication', async () => {
      const res = await get('trending').expect(401);
      expect(res.headers['ratelimit-limit']).not.toBe('120');
    });

    it('count anonymous callers per address where a route admits them', async () => {
      const limiter = (max: number, keyGenerator?: (req: Request) => string) =>
        rateLimit({ max, standardHeaders: true, legacyHeaders: false, ...(keyGenerator && { keyGenerator }) });
      const server = express();
      server.set('trust proxy', 1);
      server.use((req, _res, next) => {
        const id = req.get('Test-User');
        if (id) (req as unknown as { user: { id: string } }).user = { id };
        next();
      });
      server.use(
        conditionalRateLimit(
          limiter(2),
          limiter(3, (req) => (req as unknown as { user: { id: string } }).user.id)
        )
      );
      server.get('/', (_req, res) => void res.json({}));
      const send = (ip: string, user?: string) => {
        const req = request(server).get('/').set('X-Forwarded-For', ip);
        return user ? req.set('Test-User', user) : req;
      };

      await send('1.1.1.1').expect(200);
      await send('1.1.1.1').expect(200);
      const limited = await send('1.1.1.1').expect(429);
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
      await send('2.2.2.2').expect(200);

      for (let i = 0; i < 3; i++) await send('1.1.1.1', 'a').expect(200);
      await send('3.3.3.3', 'a').expect(429);
      await send('1.1.1.1', 'b').expect(200);
    });
  });
});
