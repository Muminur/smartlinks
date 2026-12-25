import mongoose from 'mongoose';
import {
  redirectController,
  linkPreviewController,
  serveBotPage,
} from '../../../../src/controllers/redirect.controller';
import { getRedisClient } from '../../../../src/config/redis';
import Link from '../../../../src/models/link.model';
import { CacheService } from '../../../../src/services/cache.service';
import { logger } from '../../../../src/utils/logger';
import * as clickTracking from '../../../../src/middleware/clickTracking.middleware';
import { createFakeRedis, run } from '../helpers';

const DESTINATION = 'https://secret.example.com/destination';
const PASSWORD = 'CorrectHorse1';
const userId = new mongoose.Types.ObjectId();

const createLink = (overrides: Record<string, unknown> = {}) =>
  Link.create({
    slug: 'my-link',
    originalUrl: DESTINATION,
    shortUrl: 'https://short.test/my-link',
    userId,
    title: 'A title',
    ...overrides,
  });

const visit = (query: Record<string, unknown> = {}, slug = 'my-link') =>
  run(redirectController, { params: { slug }, query });
const preview = () => run(linkPreviewController, { params: { slug: 'my-link' } });
const crawl = () => run(serveBotPage, { params: { slug: 'my-link' } });

describe('redirect controller hardening', () => {
  let redis: ReturnType<typeof createFakeRedis>;
  let trackClick: jest.SpyInstance;

  beforeEach(async () => {
    await Link.deleteMany({});
    redis = createFakeRedis();
    (getRedisClient as jest.Mock).mockReturnValue(redis);
    trackClick = jest.spyOn(clickTracking, 'trackClick').mockResolvedValue(undefined);
  });

  describe('bug 1: password protection and the shared cache', () => {
    it('still asks for the password on a cache hit', async () => {
      await createLink({ password: PASSWORD });

      const miss = await visit();
      expect(redis.store.has('link:slug:v2:my-link')).toBe(true);
      const hit = await visit();

      for (const { sent } of [miss, hit]) {
        expect(sent.redirectedTo).toBeUndefined();
        expect(sent.body.requiresPassword).toBe(true);
      }
    });

    it('checks the password on a cache hit', async () => {
      await createLink({ password: PASSWORD });
      await visit();

      expect((await visit({ pwd: 'wrong' })).sent.statusCode).toBe(401);
      expect((await visit({ pwd: PASSWORD })).sent.redirectedTo).toBe(DESTINATION);
    });

    it('does not redirect when a cached protected link no longer exists', async () => {
      await createLink({ password: PASSWORD });
      await visit();
      await Link.deleteMany({});

      const { sent } = await visit({ pwd: 'anything' });

      expect(sent.redirectedTo).toBeUndefined();
      expect(sent.statusCode).toBe(404);
    });

    it('is not unprotected by a preview that fills the cache first', async () => {
      await createLink({ password: PASSWORD });
      await preview();

      const { sent } = await visit();

      expect(sent.redirectedTo).toBeUndefined();
      expect(sent.body.requiresPassword).toBe(true);
    });

    it('never caches the hash', async () => {
      await createLink({ password: PASSWORD });
      await preview();
      await visit();

      const cached = redis.store.get('link:slug:v2:my-link') as string;
      expect(JSON.parse(cached).hasPassword).toBe(true);
      expect(cached).not.toContain('$2');
    });

    it.each(['cache miss', 'cache hit'])('preview hides a protected destination (%s)', async (mode) => {
      await createLink({
        password: PASSWORD,
        metadata: { ogTitle: 'Scraped', ogImage: 'https://secret.example.com/i.png' },
      });
      if (mode === 'cache hit') await visit();

      const { sent } = await preview();

      expect(sent.body.data.requiresPassword).toBe(true);
      expect(JSON.stringify(sent.body)).not.toContain('secret.example.com');
      expect(JSON.stringify(sent.body)).not.toContain('$2');
    });

    it('preview still shows the destination of an unprotected link', async () => {
      await createLink();
      const { sent } = await preview();
      expect(sent.body.data.originalUrl).toBe(DESTINATION);
      expect(sent.body.data.requiresPassword).toBe(false);
    });

    it('a preview does not strip maxClicks from the entry the redirect uses', async () => {
      await createLink({ maxClicks: 5, clicks: 5 });
      await preview();
      expect((await visit()).sent.body.error.code).toBe('MAX_CLICKS_REACHED');
    });

    it.each(['cache miss', 'cache hit after redirect', 'cache hit after preview'])(
      'tracks the click with link and owner ids (%s)',
      async (mode) => {
        const link = await createLink();
        if (mode === 'cache hit after redirect') await visit();
        if (mode === 'cache hit after preview') await preview();
        await new Promise((resolve) => setImmediate(resolve));
        trackClick.mockClear();

        await visit();
        await new Promise((resolve) => setImmediate(resolve));

        expect(trackClick).toHaveBeenCalledWith(
          expect.anything(),
          String(link._id),
          String(userId),
          'my-link'
        );
      }
    );
  });

  describe('bug 2: crawler page applies the redirect checks', () => {
    it.each([
      ['inactive', { isActive: false }],
      ['expired', { expiresAt: new Date(Date.now() - 60000) }],
      ['over its click limit', { maxClicks: 1, clicks: 1 }],
    ])('refuses a link that is %s', async (_name, overrides) => {
      await createLink(overrides);
      const { sent } = await crawl();
      expect(sent.statusCode).toBe(410);
      expect(sent.body).not.toContain('secret.example.com');
    });

    it.each(['cache miss', 'cache hit'])('hides a protected destination (%s)', async (mode) => {
      await createLink({
        title: undefined,
        password: PASSWORD,
        metadata: { ogImage: 'https://secret.example.com/i.png' },
      });
      if (mode === 'cache hit') await visit();

      const { sent } = await crawl();

      expect(sent.statusCode).toBe(200);
      expect(sent.body).not.toContain('secret.example.com');
      expect(sent.body).not.toMatch(/http-equiv="refresh"/i);
    });

    it('still serves the destination of an accessible link', async () => {
      await createLink();
      const { sent } = await crawl();
      expect(sent.statusCode).toBe(200);
      expect(sent.body).toContain(`content="1;url=${DESTINATION}"`);
      expect(sent.body).toContain(`<a href="${DESTINATION}">`);
    });
  });

  describe('bug 3: crawler page escaping', () => {
    const payload = `"><script>alert('x')</script>&`;

    it('escapes every interpolated field', async () => {
      await createLink({
        title: payload,
        description: payload,
        originalUrl: `https://example.com/?q=${payload}`,
        shortUrl: `https://short.test/${payload}`,
        metadata: {
          ogTitle: payload,
          ogDescription: payload,
          ogImage: `https://example.com/${payload}`,
        },
      });

      const { sent } = await crawl();

      expect(sent.body).not.toContain('<script');
      expect(sent.body).not.toContain('">&lt;');
      expect(sent.body).toContain('&quot;&gt;&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;&amp;');
    });

    it('escapes the fallback fields when there is no Open Graph data', async () => {
      await createLink({ title: payload, description: payload });
      expect((await crawl()).sent.body).not.toContain('<script');
    });

    it.each(['javascript:alert(1)', 'data:text/html,hi'])('never links to %s', async (url) => {
      await createLink({ originalUrl: url, metadata: { ogImage: url } });
      const { sent } = await crawl();
      expect(sent.body).not.toMatch(/http-equiv="refresh"/i);
      expect(sent.body).not.toContain('<a href');
      expect(sent.body).not.toContain('og:image');
    });
  });

  describe('bug 4: pwd handling', () => {
    it.each([[['a', 'b']], [[PASSWORD, PASSWORD]], [{ a: PASSWORD }]])(
      'treats non-string pwd %j as a wrong password without comparing it',
      async (pwd) => {
        await createLink({ password: PASSWORD });
        const compare = jest.spyOn(Link.prototype, 'comparePassword');

        const { sent } = await visit({ pwd });

        expect(sent.statusCode).toBe(401);
        expect(compare).not.toHaveBeenCalled();
      }
    );

    it('never logs the password', async () => {
      await createLink({ password: PASSWORD });
      await visit({ pwd: PASSWORD });
      await visit({ pwd: 'WrongSecret9' });
      const logged = JSON.stringify(
        (['debug', 'info', 'warn', 'error'] as const).map(
          (level) => (logger[level] as unknown as jest.Mock).mock.calls
        )
      );
      expect(logged).not.toContain(PASSWORD);
      expect(logged).not.toContain('WrongSecret9');
    });
  });

  describe('bug 16: flagged links are blocked on every path', () => {
    const moderation = { isFlagged: true, flagReason: 'phishing' };
    const flag = async () => {
      await Link.updateOne({ slug: 'my-link' }, { 'moderation.isFlagged': true });
      await CacheService.invalidateLinkCache('my-link');
    };

    it.each([
      ['redirect', visit],
      ['preview', preview],
      ['crawler page', crawl],
    ])('%s: cold, and after flagging a cached link', async (_name, open) => {
      await createLink({ moderation });
      const cold = await open();

      await Link.deleteMany({});
      redis.store.clear();
      await createLink();
      await visit();
      await flag();
      const flagged = await open();

      for (const { sent } of [cold, flagged]) {
        expect(sent.statusCode).toBe(410);
        expect(sent.redirectedTo).toBeUndefined();
        expect(JSON.stringify(sent.body)).not.toContain('secret.example.com');
      }
    });

    it.each([
      ['redirect', visit],
      ['preview', preview],
      ['crawler page', crawl],
    ])('%s: enforced from the cache entry, without a database query', async (_name, open) => {
      await createLink({ moderation });
      await visit();
      expect(JSON.parse(redis.store.get('link:slug:v2:my-link') as string).isFlagged).toBe(true);
      const queries = [jest.spyOn(Link, 'exists'), jest.spyOn(Link, 'findOne')];

      const { sent } = await open();

      expect(sent.statusCode).toBe(410);
      queries.forEach((query) => expect(query).not.toHaveBeenCalled());
    });

    it('a cached redirect needs no database query', async () => {
      await createLink();
      await visit();
      const queries = [jest.spyOn(Link, 'exists'), jest.spyOn(Link, 'findOne')];
      expect((await visit()).sent.redirectedTo).toBe(DESTINATION);
      queries.forEach((query) => expect(query).not.toHaveBeenCalled());
    });

    it('does not reveal the reason and blocks before asking for a password', async () => {
      await createLink({ moderation, password: PASSWORD });
      const { sent } = await visit({ pwd: PASSWORD });
      expect(sent.body.error.code).toBe('LINK_FLAGGED');
      expect(JSON.stringify(sent.body)).not.toContain('phishing');
    });

    it('redirects again after unflagging', async () => {
      await createLink({ moderation });
      await visit();
      await Link.updateOne({ slug: 'my-link' }, { 'moderation.isFlagged': false });
      await CacheService.invalidateLinkCache('my-link');
      expect((await visit()).sent.redirectedTo).toBe(DESTINATION);
    });
  });

  describe('item C: entries written by older code', () => {
    it('are ignored: they may claim a protected link has no password', async () => {
      await createLink({ password: PASSWORD });
      redis.store.set(
        'link:slug:my-link',
        JSON.stringify({ slug: 'my-link', originalUrl: DESTINATION, isActive: true, hasPassword: false })
      );
      for (const { sent } of [await visit(), await preview(), await crawl()]) {
        expect(sent.redirectedTo).toBeUndefined();
        expect(JSON.stringify(sent.body)).not.toContain('secret.example.com');
      }
    });
  });

  describe('item D: preview applies the redirect checks', () => {
    it.each([
      ['inactive', { isActive: false }, 'LINK_INACTIVE'],
      ['expired', { expiresAt: new Date(Date.now() - 60000) }, 'LINK_EXPIRED'],
      ['over its click limit', { maxClicks: 1, clicks: 1 }, 'MAX_CLICKS_REACHED'],
    ])('refuses a link that is %s, cold and cached', async (_name, overrides, code) => {
      await createLink(overrides);
      for (const { sent } of [await preview(), await preview()]) {
        expect(sent.statusCode).toBe(410);
        expect(sent.body.error.code).toBe(code);
        expect(JSON.stringify(sent.body)).not.toContain('secret.example.com');
      }
    });
  });
});

describe('Redis writes of a redirect (item Z)', () => {
  it('does not write the unique visitor set that nothing reads', async () => {
    await Link.deleteMany({});
    await createLink();
    const redis = createFakeRedis();
    const added = jest.spyOn(redis, 'sAdd');
    (getRedisClient as jest.Mock).mockReturnValue(redis);
    const track = jest.spyOn(clickTracking, 'trackClick').mockResolvedValue(undefined);

    expect((await visit()).sent.redirectedTo).toBe(DESTINATION);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(track).toHaveBeenCalledTimes(1);
    expect(added).not.toHaveBeenCalled();
  });
});
