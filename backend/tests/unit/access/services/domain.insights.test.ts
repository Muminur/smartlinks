import nodeDns from 'dns';
import http from 'http';
import net, { AddressInfo } from 'net';
import axios, { AxiosRequestConfig } from 'axios';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { Types } from 'mongoose';
import { config } from '../../../../src/config/env';
import Analytics from '../../../../src/models/analytics.model';
import Domain, { IDomain, IDomainDocument, VERIFICATION_META_NAME } from '../../../../src/models/domain.model';
import User, { IUserDocument } from '../../../../src/models/user.model';
import { errorHandler } from '../../../../src/middleware/errorMiddleware';
import domainRoutes from '../../../../src/routes/domain.routes';
import { domainService } from '../../../../src/services/domain.service';
import { hashIp } from '../../../../src/utils/analytics.utils';
import { clearDatabase, seedLink, seedUser } from '../../../helpers/db.helper';

const HOST = 'shop.example.com';
const TOKEN = 'tinyurl-verify=real';
const TAG = `<meta name="${VERIFICATION_META_NAME}" content="${TOKEN}">`;

const id = (doc: { _id?: unknown }) => String(doc._id);

const DAY_MS = 24 * 60 * 60 * 1000;
/** The start, in UTC, of the day that many days before today */
const daysAgo = (days: number): Date => new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS - days * DAY_MS);
/** Four days in a row, recent enough to be in the history of every plan */
const [D1, D2, D3, D4] = [10, 9, 8, 7].map((days) => daysAgo(days).toISOString().slice(0, 10));

/** Stubs the resolver used for outbound connections; without addresses, lookups fail. */
const resolveTo = (...addresses: string[]) =>
  jest.spyOn(nodeDns, 'lookup').mockImplementation(((_host: string, options: any, callback: any) => {
    const all = addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    const done = typeof options === 'function' ? options : callback;
    setImmediate(() => {
      if (all.length === 0) done(new Error('getaddrinfo ENOTFOUND'));
      else if (options.all) done(null, all);
      else done(null, all[0].address, all[0].family);
    });
  }) as never);

describe('custom domain insights and meta tag verification', () => {
  let alice: IUserDocument;
  let bob: IUserDocument;

  const seedDomain = (owner: IUserDocument, overrides: Partial<IDomain> = {}): Promise<IDomainDocument> =>
    Domain.create({
      domain: HOST,
      userId: owner._id,
      verificationToken: TOKEN,
      isVerified: true,
      isActive: true,
      ...overrides,
    });

  const app = express().use(express.json()).use(domainRoutes).use(errorHandler);
  const auth = (user: IUserDocument) =>
    `Bearer ${jwt.sign({ id: id(user), email: user.email, role: user.role }, config.JWT_SECRET, { expiresIn: '15m' })}`;

  beforeEach(async () => {
    await clearDatabase();
    [alice, bob] = await Promise.all([
      seedUser({ plan: { type: 'business' } }),
      seedUser({ plan: { type: 'business' } }),
    ]);
    resolveTo('127.0.0.1'); // supertest and the local web server listen there
  });

  describe('analytics', () => {
    let domain: IDomainDocument;
    let first: { _id: unknown };
    let second: { _id: unknown };

    const click = (
      link: { _id: unknown },
      owner: IUserDocument,
      at: string,
      visitor: string,
      referrer?: string,
      country?: string
    ) =>
      Analytics.create({
        linkId: link._id,
        userId: owner._id,
        ip: hashIp(visitor),
        timestamp: new Date(at),
        device: { type: 'desktop' },
        referrer: referrer ? { domain: referrer, url: `https://${referrer}/post?x=1`, type: 'social' } : undefined,
        location: country ? { country, countryCode: country.slice(0, 2).toUpperCase() } : undefined,
      });

    beforeEach(async () => {
      domain = await seedDomain(alice);
      first = await seedLink(alice._id as Types.ObjectId, { slug: 'first', domain: HOST });
      second = await seedLink(alice._id as Types.ObjectId, { slug: 'second', domain: HOST });
      const elsewhere = await seedLink(alice._id as Types.ObjectId, { slug: 'elsewhere' });
      const theirs = await seedLink(bob._id as Types.ObjectId, { slug: 'theirs', domain: HOST });

      await click(first, alice, `${D1}T10:00:00Z`, '8.8.8.8', 'news.example.org', 'Germany');
      await click(first, alice, `${D1}T23:30:00Z`, '8.8.4.4', 'news.example.org', 'Germany');
      await click(first, alice, `${D2}T08:00:00Z`, '8.8.8.8', 'social.example.net', 'France');
      await click(second, alice, `${D3}T08:00:00Z`, '1.1.1.1', undefined, undefined);
      // Neither on the domain, nor the owner's
      await click(elsewhere, alice, `${D2}T08:00:00Z`, '9.9.9.9', 'other.example.org', 'Spain');
      await click(theirs, bob, `${D2}T08:00:00Z`, '9.9.9.9', 'other.example.org', 'Spain');
    });

    it('report totals, top links and the trend by day', async () => {
      const result = await domainService.getDomainAnalytics(id(domain), id(alice));
      expect(result.totalClicks).toBe(4);
      expect(result.uniqueVisitors).toBe(3);
      expect(result.topLinks).toEqual([
        { linkId: first._id, clicks: 3, slug: 'first' },
        { linkId: second._id, clicks: 1, slug: 'second' },
      ]);
      expect(result.clickTrend).toEqual([
        { date: D1, count: 2 },
        { date: D2, count: 1 },
        { date: D3, count: 1 },
      ]);
    });

    it('report where the visitors came from', async () => {
      const { referrers, countries } = await domainService.getDomainAnalytics(id(domain), id(alice));
      expect(referrers).toEqual([
        { source: 'news.example.org', count: 2 },
        { source: 'Direct', count: 1 },
        { source: 'social.example.net', count: 1 },
      ]);
      expect(countries).toEqual([
        { country: 'Germany', count: 2 },
        { country: 'Unknown', count: 1 },
        { country: 'France', count: 1 },
      ]);
    });

    it('name at most ten sources of each kind', async () => {
      for (let i = 0; i < 12; i++) {
        await click(second, alice, `${D4}T08:00:00Z`, '7.7.7.7', `site${i}.example.org`, `Country ${i}`);
      }
      const { referrers, countries } = await domainService.getDomainAnalytics(id(domain), id(alice));
      expect(referrers).toHaveLength(10);
      expect(countries).toHaveLength(10);
      expect(referrers[0]).toEqual({ source: 'news.example.org', count: 2 });
    });

    it('cover the requested period only', async () => {
      const result = await domainService.getDomainAnalytics(
        id(domain),
        id(alice),
        new Date(`${D2}T00:00:00Z`),
        new Date(`${D2}T23:59:59Z`)
      );
      expect(result).toMatchObject({
        totalClicks: 1,
        uniqueVisitors: 1,
        referrers: [{ source: 'social.example.net', count: 1 }],
        countries: [{ country: 'France', count: 1 }],
      });
    });

    it('are empty, not missing, for a domain without links or clicks', async () => {
      const empty = await seedDomain(bob, { domain: 'empty.example.com', verificationToken: 'e' });
      expect(await domainService.getDomainAnalytics(id(empty), id(bob))).toEqual({
        totalClicks: 0,
        uniqueVisitors: 0,
        topLinks: [],
        clickTrend: [],
        referrers: [],
        countries: [],
        retention: { days: 365, earliestDate: daysAgo(365), limited: true },
      });
      await Analytics.deleteMany({});
      expect(await domainService.getDomainAnalytics(id(domain), id(alice))).toMatchObject({
        totalClicks: 0,
        referrers: [],
        countries: [],
      });
    });

    it('are for the owner only', async () => {
      await expect(domainService.getDomainAnalytics(id(domain), id(bob))).rejects.toMatchObject({ statusCode: 403 });
      await expect(domainService.getDomainClickExport(id(domain), id(bob))).rejects.toMatchObject({ statusCode: 403 });
    });

    it('refuse dates that are none over HTTP', async () => {
      const get = (query: string) => request(app).get(`/${id(domain)}/analytics${query}`).set('Authorization', auth(alice));
      expect((await get('?startDate=yesterday')).status).toBe(400);
      expect((await get(`?startDate=${D1}&startDate=${D2}`)).status).toBe(400);
      expect((await get(`?startDate=${D3}&endDate=${D1}`)).status).toBe(400);
      const ok = await get(`?startDate=${D2}T00:00:00Z&endDate=${D2}T23:59:59Z`);
      expect(ok.status).toBe(200);
      expect(ok.body.data.totalClicks).toBe(1);
    });

    describe('go back as far as the plan of the owner', () => {
      type Tier = 'free' | 'pro' | 'business' | 'enterprise';
      const RETENTION_HEADER = 'x-analytics-retention';

      const setPlan = (tier: Tier, endDate: Date = daysAgo(-30), autoRenew = false) =>
        User.updateOne(
          { _id: alice._id },
          { plan: { type: tier, startDate: daysAgo(500), endDate: tier === 'free' ? null : endDate, autoRenew } }
        );
      const analytics = (startDate?: Date, endDate?: Date) =>
        domainService.getDomainAnalytics(id(domain), id(alice), startDate, endDate);
      const exported = async (range: { startDate?: Date; endDate?: Date } = {}) => {
        const { rows, ...rest } = await domainService.getDomainClickExport(id(domain), id(alice), range);
        const referrers = [];
        for await (const row of rows) referrers.push(row.referrerDomain);
        return { ...rest, referrers };
      };
      const get = (path: string) =>
        request(app).get(`/${id(domain)}/analytics${path}`).set('Authorization', auth(alice));

      beforeEach(async () => {
        // Next to the four clicks of the last days
        await click(second, alice, daysAgo(40).toISOString(), '2.2.2.1', 'month.example.org', 'Italy');
        await click(second, alice, daysAgo(100).toISOString(), '2.2.2.2', 'quarter.example.org', 'Italy');
        await click(second, alice, daysAgo(400).toISOString(), '2.2.2.3', 'year.example.org', 'Italy');
      });

      it.each([
        ['free', 30, 4],
        ['pro', 90, 5],
        ['business', 365, 6],
        ['enterprise', 730, 7],
      ] as Array<[Tier, number, number]>)(
        'on the %s plan: %i days, which hold %i of the clicks',
        async (tier, days, clicks) => {
          await setPlan(tier);
          const retention = { days, earliestDate: daysAgo(days), limited: true };

          const result = await analytics();
          expect(result.totalClicks).toBe(clicks);
          expect(result.uniqueVisitors).toBe(clicks - 1);
          expect(result.clickTrend.reduce((sum, day) => sum + day.count, 0)).toBe(clicks);
          expect(result.referrers.reduce((sum, source) => sum + source.count, 0)).toBe(clicks);
          expect(result.countries.reduce((sum, country) => sum + country.count, 0)).toBe(clicks);
          expect(result.retention).toEqual(retention);

          const file = await exported();
          expect(file.total).toBe(clicks);
          expect(file.referrers).toHaveLength(clicks);
          expect(file.retention).toEqual(retention);
          expect(file.range).toEqual({ startDate: retention.earliestDate, endDate: undefined });
        }
      );

      it('keep a start that the plan includes, and say that nothing was cut', async () => {
        await setPlan('pro');
        const startDate = daysAgo(60);
        const retention = { days: 90, earliestDate: daysAgo(90), limited: false };

        expect(await analytics(startDate)).toMatchObject({ totalClicks: 5, retention });
        expect(await analytics(daysAgo(90))).toMatchObject({ totalClicks: 5, retention });
        expect(await analytics(daysAgo(20))).toMatchObject({ totalClicks: 4, retention });
        expect(await exported({ startDate })).toMatchObject({
          total: 5,
          retention,
          range: { startDate, endDate: undefined },
        });
      });

      it('move an earlier start to the first day of the plan, and say so', async () => {
        await setPlan('pro');
        const retention = { days: 90, earliestDate: daysAgo(90), limited: true };
        const endDate = daysAgo(20);

        const result = await analytics(daysAgo(200), endDate);
        expect(result).toMatchObject({ totalClicks: 1, retention });
        expect(result.referrers).toEqual([{ source: 'month.example.org', count: 1 }]);
        expect(await exported({ startDate: daysAgo(200), endDate })).toMatchObject({
          total: 1,
          referrers: ['month.example.org'],
          retention,
          range: { startDate: retention.earliestDate, endDate },
        });
      });

      it('are empty for a period that ended before the first day of the plan', async () => {
        await setPlan('pro');
        const range = { startDate: daysAgo(450), endDate: daysAgo(95) };
        const retention = { days: 90, earliestDate: daysAgo(90), limited: true };

        expect(await analytics(range.startDate, range.endDate)).toEqual({
          totalClicks: 0,
          uniqueVisitors: 0,
          topLinks: [],
          clickTrend: [],
          referrers: [],
          countries: [],
          retention,
        });
        expect(await exported(range)).toMatchObject({ total: 0, referrers: [], retention });
      });

      it('count the first moment of the plan, not the millisecond before it', async () => {
        await setPlan('free');
        await Analytics.deleteMany({});
        const earliest = daysAgo(30);
        await click(first, alice, earliest.toISOString(), '3.3.3.1', 'edge.example.org');
        await click(first, alice, new Date(earliest.getTime() - 1).toISOString(), '3.3.3.2', 'before.example.org');

        expect((await analytics()).referrers).toEqual([{ source: 'edge.example.org', count: 1 }]);
        expect((await exported()).referrers).toEqual(['edge.example.org']);
      });

      it('use the plan in force: a paid plan that has ended counts as the free plan', async () => {
        await setPlan('business', daysAgo(5));
        expect(await analytics()).toMatchObject({ totalClicks: 4, retention: { days: 30 } });

        // Older clicks are kept, and a larger plan shows them again
        await setPlan('enterprise');
        expect(await analytics()).toMatchObject({ totalClicks: 7, retention: { days: 730 } });
      });

      it('say it next to the data and in a header, as the other analytics answers do', async () => {
        await setPlan('pro');
        const res = await get('');
        const retention = { days: 90, earliestDate: daysAgo(90).toISOString(), limited: true };

        expect(res.status).toBe(200);
        expect(res.body.retention).toEqual(retention);
        expect(JSON.parse(res.headers[RETENTION_HEADER])).toEqual(retention);
        expect(res.body.data.totalClicks).toBe(5);
        expect(res.body.data.retention).toBeUndefined();
        expect(String(res.headers['access-control-expose-headers']).toLowerCase()).toContain(RETENTION_HEADER);

        const within = await get(`?startDate=${D1}T00:00:00Z`);
        expect(within.body.retention).toEqual({ ...retention, limited: false });
        expect(within.body.data.totalClicks).toBe(4);
      });

      it('say it in a header of a download, which holds no older click', async () => {
        await setPlan('pro');
        const retention = { days: 90, earliestDate: daysAgo(90).toISOString(), limited: true };

        const csv = await get('/export/csv');
        expect(csv.status).toBe(200);
        expect(JSON.parse(csv.headers[RETENTION_HEADER])).toEqual(retention);
        expect(csv.headers['x-total-count']).toBe('5');
        expect(csv.text).toContain('month.example.org');
        expect(csv.text).not.toMatch(/quarter\.example\.org|year\.example\.org/);
        const exposed = String(csv.headers['access-control-expose-headers']).toLowerCase();
        expect(exposed).toContain(RETENTION_HEADER);
        expect(exposed).toContain('x-total-count');

        const json = await get(`/export/json?startDate=${daysAgo(200).toISOString()}`);
        const file = JSON.parse(json.text);
        expect(JSON.parse(json.headers[RETENTION_HEADER])).toEqual(retention);
        expect(file.metadata).toMatchObject({
          totalRecords: 5,
          dateRange: { startDate: retention.earliestDate, endDate: null },
        });
        expect(json.text).not.toMatch(/quarter\.example\.org|year\.example\.org/);

        const within = await get(`/export/csv?startDate=${D1}T00:00:00Z`);
        expect(JSON.parse(within.headers[RETENTION_HEADER])).toEqual({ ...retention, limited: false });
        expect(within.headers['x-total-count']).toBe('4');
      });

      it('do not say it when the request is refused', async () => {
        const refused = await request(app).get(`/${id(domain)}/analytics`).set('Authorization', auth(bob));
        expect(refused.status).toBe(403);
        expect(refused.body.retention).toBeUndefined();
        expect(refused.headers[RETENTION_HEADER]).toBeUndefined();
      });
    });

    describe('export', () => {
      const download = (format: string, query = '', as = alice) =>
        request(app).get(`/${id(domain)}/analytics/export/${format}${query}`).set('Authorization', auth(as));

      it('downloads the clicks as CSV, newest first, without visitor addresses', async () => {
        const res = await download('csv');
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toMatch(/text\/csv/);
        expect(res.headers['content-disposition']).toMatch(
          /^attachment; filename="analytics-shop\.example\.com-\d{4}-\d{2}-\d{2}\.csv"$/
        );
        expect(res.headers['x-total-count']).toBe('4');
        expect(res.headers['x-export-truncated']).toBe('false');

        const lines = res.text.trim().split('\r\n');
        expect(lines[0]).toMatch(/^Timestamp,Link ID,Slug,Country,/);
        expect(lines.slice(1).map((line) => line.split(',').slice(0, 4))).toEqual([
          [`${D3}T08:00:00.000Z`, id(second), 'second', ''],
          [`${D2}T08:00:00.000Z`, id(first), 'first', 'France'],
          [`${D1}T23:30:00.000Z`, id(first), 'first', 'Germany'],
          [`${D1}T10:00:00.000Z`, id(first), 'first', 'Germany'],
        ]);
        expect(res.text).not.toMatch(/theirs|elsewhere|other\.example\.org/);
        for (const visitor of ['8.8.8.8', '8.8.4.4', '1.1.1.1']) {
          expect(res.text).not.toContain(visitor);
          expect(res.text).not.toContain(hashIp(visitor));
        }
      });

      it('downloads the clicks as JSON, with the period and the counts', async () => {
        const res = await download('json', `?startDate=${D1}T00:00:00Z&endDate=${D1}T23:59:59Z`);
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toMatch(/application\/json/);
        expect(res.headers['content-disposition']).toMatch(/analytics-shop\.example\.com-.*\.json/);
        const file = JSON.parse(res.text);
        expect(file.data.map((row: { slug: string; referrerDomain: string }) => [row.slug, row.referrerDomain])).toEqual([
          ['first', 'news.example.org'],
          ['first', 'news.example.org'],
        ]);
        expect(file.metadata).toMatchObject({
          domain: HOST,
          totalRecords: 2,
          recordsInFile: 2,
          truncated: false,
          dateRange: { startDate: `${D1}T00:00:00.000Z`, endDate: `${D1}T23:59:59.000Z` },
        });
        expect(JSON.stringify(file)).not.toMatch(/"ip"/);
      });

      it('says when the file holds only the newest clicks', async () => {
        const { total, rows } = await domainService.getDomainClickExport(id(domain), id(alice), {}, 2);
        const slugs = [];
        for await (const row of rows) slugs.push(row.slug);
        expect(total).toBe(4);
        expect(slugs).toEqual(['second', 'first']);
      });

      it('is a file with only the header for a domain without clicks', async () => {
        await Analytics.deleteMany({});
        const res = await download('csv');
        expect(res.status).toBe(200);
        expect(res.headers['x-total-count']).toBe('0');
        expect(res.text.trim().split('\r\n')).toHaveLength(1);
      });

      it('is for the signed-in owner, in a known format and a real period', async () => {
        expect((await download('csv', '', bob)).status).toBe(403);
        expect((await request(app).get(`/${id(domain)}/analytics/export/csv`)).status).toBe(401);
        expect((await download('xml')).status).toBe(404);
        expect((await download('csv', '?endDate=soon')).status).toBe(400);
        const unknown = await request(app)
          .get(`/${String(new Types.ObjectId())}/analytics/export/csv`)
          .set('Authorization', auth(alice));
        expect(unknown.status).toBe(404);
      });
    });
  });

  describe('verification by meta tag', () => {
    let server: http.Server;
    let respond: (req: http.IncomingMessage, res: http.ServerResponse) => void;
    let domain: IDomainDocument;
    let requested: string[];
    const realGet = axios.get.bind(axios);

    const page = (head: string, body = '') => `<!doctype html><html><head><title>Shop</title>${head}</head><body>${body}</body></html>`;
    const html = (content: string) => (_req: http.IncomingMessage, res: http.ServerResponse) =>
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(content);

    const verify = () =>
      domainService.verifyDomain(id(domain), id(alice)).then(
        () => 'verified',
        (error) => {
          expect(error.statusCode).toBe(400);
          expect((error as Error).message).not.toMatch(/ECONN|ENOTFOUND|127\.0\.0\.1|non-public|canceled/);
          return (error as Error).message;
        }
      );

    /**
     * The real client, limits and redirect rules. Only the connections differ: whatever
     * the host, they end at a local server, and HTTPS is spoken as plain HTTP.
     * `httpsWorks` decides whether the first attempt, over HTTPS, gets an answer.
     */
    const useLocalServer = (httpsWorks = true) => {
      const { port } = server.address() as AddressInfo;
      const toLocalServer = new (class extends http.Agent {
        createConnection() {
          return net.connect({ port, host: '127.0.0.1' });
        }
      })();
      jest.spyOn(axios, 'get').mockImplementation(((url: string, options: AxiosRequestConfig) => {
        requested.push(url);
        if (url.startsWith('https:') && !httpsWorks) {
          return Promise.reject(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
        }
        return realGet(url.replace(/^https:/, 'http:'), { ...options, httpAgent: toLocalServer });
      }) as never);
    };

    beforeEach(async () => {
      requested = [];
      domain = await seedDomain(alice, { isVerified: false, isActive: false, verificationMethod: 'meta' });
      server = http.createServer((req, res) => respond(req, res));
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    });
    afterEach(() => {
      server.closeAllConnections();
      server.close();
    });

    it('can be chosen when adding a domain, which then shows the tag to place', async () => {
      const added = await domainService.addDomain(id(bob), { domain: 'meta.example.com', verificationMethod: 'meta' });
      expect(added.verificationMethod).toBe('meta');
      expect(added.toJSON().verificationMetaTag).toBe(
        `<meta name="${VERIFICATION_META_NAME}" content="${added.verificationToken}">`
      );
      await expect(
        domainService.addDomain(id(bob), { domain: 'other.example.com', verificationMethod: 'carrier-pigeon' as never })
      ).rejects.toMatchObject({ statusCode: 400, message: 'Verification method must be one of: dns, http, meta' });
    });

    it('verifies and activates a domain whose home page carries the tag in its head', async () => {
      respond = html(page(TAG));
      useLocalServer();
      expect(await verify()).toBe('verified');
      expect(await Domain.findById(domain._id)).toMatchObject({ isVerified: true, isActive: true });
      expect(requested).toEqual([`https://${HOST}/`]);
    });

    it.each([
      ['other attribute order and case', `<META CONTENT=" ${TOKEN} " NAME="Domain-Verification" />`],
      ['other tags around it', `<meta charset="utf-8"><meta name="description" content="x">${TAG}<link rel="x">`],
    ])('accepts %s', async (_label, head) => {
      respond = html(page(head));
      useLocalServer();
      expect(await verify()).toBe('verified');
    });

    it.each<[string, string]>([
      ['no tag', page('<meta name="description" content="hello">')],
      ['the token of another claim', page(`<meta name="${VERIFICATION_META_NAME}" content="tinyurl-verify=other">`)],
      ['the tag in the body, where visitors can put text', page('', `<div>${TAG}</div>`)],
      ['the tag in a comment', page(`<!-- ${TAG} -->`)],
      ['the tag as text in a script', page(`<script>var x = '${TAG}';</script>`)],
      ['the token under another name', page(`<meta name="description" content="${TOKEN}">`)],
    ])('does not verify a page with %s', async (_label, content) => {
      respond = html(content);
      useLocalServer();
      const message = await verify();
      expect(message).toMatch(/does not have the tag/i);
      expect(message).toContain(TAG);
      expect((await Domain.findById(domain._id))?.isVerified).toBe(false);
    });

    it('falls back to plain HTTP when nothing answers over HTTPS', async () => {
      respond = html(page(TAG));
      useLocalServer(false);
      expect(await verify()).toBe('verified');
      expect(requested).toEqual([`https://${HOST}/`, `http://${HOST}/`]);
    });

    it('follows a redirect within the domain', async () => {
      respond = (req, res) =>
        req.url === '/'
          ? res.writeHead(302, { location: '/en/' }).end()
          : html(page(TAG))(req, res);
      useLocalServer();
      expect(await verify()).toBe('verified');
    });

    it('does not follow a redirect to another host', async () => {
      let reached = false;
      respond = (req, res) => {
        if (req.url === '/') {
          res.writeHead(302, { location: 'http://attacker.example.net/copy' }).end();
        } else {
          reached = true;
          html(page(TAG))(req, res);
        }
      };
      useLocalServer();
      expect(await verify()).toMatch(/redirects to another host/i);
      expect(reached).toBe(false);
      expect((await Domain.findById(domain._id))?.isVerified).toBe(false);
    });

    it.each<[string, (req: http.IncomingMessage, res: http.ServerResponse) => void, RegExp]>([
      ['an error page', (_req, res) => res.writeHead(503).end(page(TAG)), /status 200/i],
      ['a missing page', (_req, res) => res.writeHead(404).end(), /status 200/i],
      ['a document that is not HTML', (_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(`{"x":"${TAG}"}`), /not an HTML page/i],
      ['a page beyond the size limit', html(page(TAG, 'x'.repeat(1024 * 1024 + 1))), /larger than 1 MB/i],
      ['endless redirects', (_req, res) => res.writeHead(302, { location: '/again' }).end(), /redirects too many times/i],
    ])('explains %s', async (_label, handler, expected) => {
      respond = handler;
      useLocalServer();
      const message = await verify();
      expect(message).toMatch(expected);
      expect((await Domain.findById(domain._id))?.isVerified).toBe(false);
    });

    it('answers alike for blocked, unresolvable and refused hosts', async () => {
      const messages = [await verify()]; // Resolves to 127.0.0.1: blocked by the real guard
      resolveTo();
      messages.push(await verify());
      jest.spyOn(axios, 'get').mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
      messages.push(await verify());
      expect(new Set(messages).size).toBe(1);
      expect(messages[0]).toMatch(/could not be reached from the public internet/i);
    });

    it('goes through the outbound request guard with a size and a time limit', async () => {
      const get = jest.spyOn(axios, 'get').mockResolvedValue({ status: 200, headers: {}, data: page(TAG) });
      expect(await verify()).toBe('verified');

      const [url, requestConfig] = get.mock.calls[0] as [string, AxiosRequestConfig];
      expect(url).toBe(`https://${HOST}/`);
      expect(requestConfig).toMatchObject({ proxy: false, maxContentLength: 1024 * 1024 });
      expect(requestConfig.maxRedirects).toBeLessThanOrEqual(3);
      expect(requestConfig.signal).toBeInstanceOf(AbortSignal);
      expect(requestConfig.httpAgent).toBeInstanceOf(http.Agent);
      // The real client refuses where the name leads to: loopback, private and link-local
      for (const address of ['127.0.0.1', '10.0.0.5', '169.254.169.254', '::1']) {
        resolveTo(address);
        const fresh = { ...requestConfig, signal: undefined };
        await expect(realGet(`http://${HOST}/`, fresh)).rejects.toThrow(/non-public address/);
      }
      // And every hop of a redirect, before it is followed
      const hop = requestConfig.beforeRedirect as unknown as (options: { href: string }) => void;
      expect(() => hop({ href: 'http://169.254.169.254/latest/meta-data' })).toThrow(/non-public address/);
      expect(() => hop({ href: `https://${HOST}/en/` })).not.toThrow();
    });

    it('does not fetch anything for a stored internal hostname', async () => {
      await Domain.collection.updateOne({ _id: domain._id as Types.ObjectId }, { $set: { domain: 'db.corp.internal' } });
      const get = jest.spyOn(axios, 'get').mockResolvedValue({ status: 200, headers: {}, data: page(TAG) });
      expect(await verify()).toMatch(/valid public domain/i);
      expect(get).not.toHaveBeenCalled();
    });
  });
});
