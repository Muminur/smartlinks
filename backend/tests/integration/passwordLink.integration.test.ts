import crypto from 'crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import app from '../../src/app';
import * as redis from '../../src/config/redis';
import Analytics from '../../src/models/analytics.model';
import Domain from '../../src/models/domain.model';
import Link from '../../src/models/link.model';
import User from '../../src/models/user.model';
import { invalidateDomainHostCache } from '../../src/services/domainHost.service';
import { logger } from '../../src/utils/logger';
import { clearDatabase, seedUser } from '../helpers/db.helper';
import { createFakeRedis } from '../unit/hardening/helpers';

const PASSWORD = 'CorrectHorse1';
const DESTINATION = 'https://secret.example.com/destination?a=1';
const HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0 Safari/537.36';
const CUSTOM_DOMAIN = 'go.customer.com';

let sequence = 0;
let clientIp: string;
let ownerId: Types.ObjectId;
let slug: string;

const createLink = (overrides: Record<string, unknown> = {}) =>
  Link.create({
    slug,
    originalUrl: DESTINATION,
    shortUrl: `http://localhost:5000/${slug}`,
    userId: ownerId,
    password: PASSWORD,
    ...overrides,
  });

const visit = (method: 'get' | 'post', accept = HTML, path = `/${slug}`) =>
  request(app)
    [method](path)
    .redirects(0)
    .set('User-Agent', USER_AGENT)
    .set('Accept', accept)
    .set('X-Forwarded-For', clientIp);
const submit = (password: string, accept = HTML, path?: string) =>
  visit('post', accept, path).type('form').send({ password });

/** Clicks are recorded after the response: give them time to arrive, or not to */
const recordedClicks = async (expected: number) => {
  const read = async () => ({
    counted: (await Link.findOne({ slug }).lean())?.clicks,
    stored: await Analytics.countDocuments(),
  });
  for (let i = 0; i < 100 && ((await read()).counted !== expected || (await read()).stored !== expected); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await new Promise((resolve) => setTimeout(resolve, 60));
  return read();
};
const clicks = (count: number) => ({ counted: count, stored: count });

const expectForm = (res: request.Response, status: number) => {
  expect(res.status).toBe(status);
  expect(res.headers['content-type']).toMatch(/^text\/html/);
  expect(res.text).toMatch(/<form method="post"/);
  expect(res.text).not.toContain('secret.example.com');
  expect(res.headers.location).toBeUndefined();
};

describe('password-protected links', () => {
  beforeEach(async () => {
    sequence += 1;
    clientIp = `10.9.${Math.floor(sequence / 250)}.${(sequence % 250) + 1}`;
    slug = `protected-${sequence}`;
    (redis.getRedisClient as jest.Mock).mockReturnValue(null);
    await clearDatabase();
    invalidateDomainHostCache();
    ownerId = (await seedUser())._id as Types.ObjectId;
  });
  afterAll(async () => {
    await clearDatabase();
    invalidateDomainHostCache();
  });

  it('shows a browser the form and counts no click', async () => {
    await createLink();
    const res = await visit('get');

    expectForm(res, 200);
    expect(res.text).toMatch(/<label for="password">/);
    expect(res.text).toMatch(/<input[^>]*id="password"[^>]*>/);
    const input = /<input[^>]*>/.exec(res.text)?.[0];
    for (const attribute of ['type="password"', 'name="password"', 'autocomplete="off"', 'autofocus', 'required']) {
      expect(input).toContain(attribute);
    }
    expect(res.text).toMatch(/<button type="submit">/);
    expect(res.text).toMatch(/<p[^>]*role="alert"[^>]*><\/p>/);
    expect(res.text).not.toMatch(/pwd|<script|<img|<link|src=/i);
    expect(await recordedClicks(0)).toEqual(clicks(0));
  });

  it('sends the headers that keep the page private and self-contained', async () => {
    await createLink();
    const res = await visit('get');

    expect(res.headers).toMatchObject({
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
    });
    expect(res.text).toContain('<meta name="robots" content="noindex,nofollow">');
    expect(res.text).toContain('width=device-width');
    expect(res.text).toContain('prefers-color-scheme: dark');

    const csp = res.headers['content-security-policy'];
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).not.toMatch(/script-src|unsafe-inline|upgrade-insecure-requests/);
    const css = /<style>([\s\S]*)<\/style>/.exec(res.text)?.[1] ?? '';
    expect(csp).toContain(`'sha256-${crypto.createHash('sha256').update(css).digest('base64')}'`);
  });

  it.each(['application/json', 'application/json, text/plain, */*', '*/*'])(
    'answers %s with 401 PASSWORD_REQUIRED',
    async (accept) => {
      await createLink({ title: 'My title' });
      const res = await visit('get', accept).expect(401).expect('Content-Type', /json/);

      expect(res.body).toMatchObject({
        success: false,
        requiresPassword: true,
        error: { code: 'PASSWORD_REQUIRED' },
        link: { slug, title: 'My title' },
      });
      expect(res.headers['cache-control']).toBe('no-store');
      expect(await recordedClicks(0)).toEqual(clicks(0));
    }
  );

  it('shows the form again after a wrong password and counts no click', async () => {
    await createLink();
    const res = await submit('WrongSecret9');

    expectForm(res, 401);
    expect(res.text).toMatch(/role="alert"[^>]*>Incorrect password/);
    expect(res.text).not.toContain('WrongSecret9');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(await recordedClicks(0)).toEqual(clicks(0));
    expect(JSON.stringify((logger.warn as unknown as jest.Mock).mock.calls)).not.toContain('WrongSecret9');
  });

  it.each([{}, { password: ['a', PASSWORD] }, { password: { $ne: '' } }, { password: '' }])(
    'refuses the body %j',
    async (body) => {
      await createLink();
      expectForm(await visit('post').type('form').send(body), 401);
    }
  );

  it('answers a wrong password with JSON for API clients', async () => {
    await createLink();
    const res = await submit('WrongSecret9', 'application/json').expect(401);
    expect(res.body.error.code).toBe('INCORRECT_PASSWORD');
  });

  it('redirects with the right password and counts one click', async () => {
    await createLink();
    const res = await submit(PASSWORD);

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(DESTINATION);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(await recordedClicks(1)).toEqual(clicks(1));
  });

  it('still accepts ?pwd=, but never with a cacheable redirect', async () => {
    await createLink();
    const res = await visit('get', 'application/json', `/${slug}?pwd=${PASSWORD}`).expect(302);

    expect(res.headers.location).toBe(DESTINATION);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(await recordedClicks(1)).toEqual(clicks(1));
  });

  it('keeps campaign parameters, but no password, in the address the form posts to', async () => {
    await createLink();
    const path = `/${slug}?utm_source=news%22%3E&pwd=WrongSecret9&pwd[]=x`;
    const page = await visit('get', HTML, path);

    expectForm(page, 401);
    const action = /action="([^"]*)"/.exec(page.text)?.[1].replace(/&amp;/g, '&') ?? '';
    expect(action).toBe(`/${slug}?utm_source=news%22%3E`);
    await submit(PASSWORD, HTML, action).expect(302);
    await recordedClicks(1);
    expect((await Analytics.findOne().lean())?.utm?.source).toBe('news">');
  });

  it('shows the title only if there is one, and escapes it', async () => {
    await createLink({ metadata: { ogTitle: 'Scraped title' } });
    expect((await visit('get')).text).not.toContain('Scraped title');

    await Link.updateOne({ slug }, { title: `<script>alert("x")</script> & 'quotes'` });
    const { text } = await visit('get');
    expect(text).not.toContain('<script');
    expect(text).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;quotes&#39;');
  });

  describe('attempt limit', () => {
    const fail = async (times: number) => {
      for (let i = 0; i < times; i++) await submit('WrongSecret9').expect(401);
    };

    it('refuses even the right password after 10 failures, by form or query', async () => {
      await createLink();
      await fail(10);

      const res = await submit(PASSWORD);
      expectForm(res, 429);
      expect(res.text).toMatch(/role="alert"[^>]*>Too many attempts[^<]*later/);
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      const api = await visit('get', 'application/json', `/${slug}?pwd=${PASSWORD}`).expect(429);
      expect(api.body.error.code).toBe('TOO_MANY_PASSWORD_ATTEMPTS');
      expect(await recordedClicks(0)).toEqual(clicks(0));
    });

    it('counts per visitor and link', async () => {
      await createLink();
      await fail(10);

      const blocked = slug;
      slug = `${slug}-other`;
      await createLink();
      await submit(PASSWORD).expect(302);
      slug = blocked;
      clientIp = '10.8.0.1';
      await submit(PASSWORD).expect(302);
    });

    it('does not count successes or looking at the form', async () => {
      await createLink();
      for (let i = 0; i < 12; i++) {
        await visit('get').expect(200);
        await submit(PASSWORD).expect(302);
      }
    });

    it('holds for parallel guesses and for clients posing as a crawler', async () => {
      await createLink();
      const results = await Promise.all(
        Array.from({ length: 15 }, () => submit('WrongSecret9').set('User-Agent', 'Googlebot/2.1'))
      );
      expect(results.filter(({ status }) => status === 401)).toHaveLength(10);
      expect(results.filter(({ status }) => status === 429)).toHaveLength(5);
    });

    it('does not hide that the link is gone', async () => {
      await createLink();
      await fail(10);
      await Link.updateOne({ slug }, { isActive: false });
      await submit(PASSWORD).expect(410);
    });
  });

  describe.each<[string, Record<string, unknown>, string]>([
    ['expired', { expiresAt: new Date(Date.now() - 1000) }, 'LINK_EXPIRED'],
    ['disabled', { isActive: false }, 'LINK_INACTIVE'],
    ['used up', { maxClicks: 1, clicks: 1 }, 'MAX_CLICKS_REACHED'],
    ['flagged', { moderation: { isFlagged: true } }, 'LINK_FLAGGED'],
  ])('that are %s', (_name, state, code) => {
    it('answer 410 like any other link, whatever the password', async () => {
      await createLink(state);
      for (const res of [
        await visit('get'),
        await submit(PASSWORD),
        await submit('WrongSecret9'),
        await visit('get', HTML, `/${slug}?pwd=${PASSWORD}`),
      ]) {
        expect(res.status).toBe(410);
        expect(res.text).toContain('This link is no longer available.');
        expect(res.text).not.toMatch(/<form|password/i);
      }
      const api = await submit(PASSWORD, 'application/json').expect(410);
      expect(api.body.error.code).toBe(code);
    });
  });

  it('answers 404 for an unknown slug', async () => {
    await visit('get').expect(404);
    await submit(PASSWORD).expect(404);
  });

  it('redirects a submitted form if the owner has removed the password', async () => {
    await createLink({ password: undefined });
    const res = await submit('anything').expect(302);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(await recordedClicks(1)).toEqual(clicks(1));
  });

  it('gives crawlers neither the destination nor the form', async () => {
    await createLink();
    const { text } = await visit('get').set('User-Agent', 'facebookexternalhit/1.1').expect(200);
    expect(text).not.toContain('secret.example.com');
    expect(text).not.toContain('<form');
  });

  it('works the same from the link cache', async () => {
    const store = createFakeRedis();
    (redis.getRedisClient as jest.Mock).mockReturnValue(store);
    await createLink({ title: 'My title' });

    const miss = await visit('get');
    expect([...store.store.keys()]).toContain(`link:slug:v2:${slug}`);
    const query = jest.spyOn(Link, 'findOne');
    const hit = await visit('get');
    expect(query).not.toHaveBeenCalled();
    query.mockRestore();

    expectForm(hit, 200);
    expect(hit.text).toBe(miss.text);
    await visit('get', 'application/json').expect(401);
    expectForm(await submit('WrongSecret9'), 401);
    const res = await submit(PASSWORD).expect(302);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(await recordedClicks(1)).toEqual(clicks(1));
  });

  it('works the same on a custom domain', async () => {
    await Domain.create({
      domain: CUSTOM_DOMAIN,
      userId: ownerId,
      isVerified: true,
      isActive: true,
      verificationToken: 'token',
      verificationMethod: 'dns',
    });
    invalidateDomainHostCache();
    await createLink({ domain: CUSTOM_DOMAIN });

    const page = await visit('get').set('Host', CUSTOM_DOMAIN);
    expectForm(page, 200);
    // Relative, so it stays on the visitor's host
    expect(page.text).toContain(`action="/${slug}"`);
    expect(page.headers['content-security-policy']).toContain("form-action 'self'");
    expectForm(await submit('WrongSecret9').set('Host', CUSTOM_DOMAIN), 401);
    const res = await submit(PASSWORD).set('Host', CUSTOM_DOMAIN).expect(302);
    expect(res.headers.location).toBe(DESTINATION);
  });
});

describe('dead links', () => {
  const NOT_FOUND = 'This link does not exist.';
  const GONE = 'This link is no longer available.';
  const frontendUrl = process.env.FRONTEND_URL;

  beforeEach(async () => {
    sequence += 1;
    clientIp = `10.9.${Math.floor(sequence / 250)}.${(sequence % 250) + 1}`;
    slug = `dead-${sequence}`;
    (redis.getRedisClient as jest.Mock).mockReturnValue(null);
    await clearDatabase();
    invalidateDomainHostCache();
    ownerId = (await seedUser())._id as Types.ObjectId;
    process.env.FRONTEND_URL = 'https://short.test/?a=1&b="2"';
  });
  afterEach(() => {
    if (frontendUrl === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = frontendUrl;
  });
  afterAll(async () => {
    await clearDatabase();
    invalidateDomainHostCache();
  });

  const createDead = (state: Record<string, unknown> = {}) =>
    createLink({ password: undefined, title: 'Owner title', description: 'Owner text', ...state });
  const verifyDomain = async () => {
    await Domain.create({
      domain: CUSTOM_DOMAIN,
      userId: ownerId,
      isVerified: true,
      isActive: true,
      verificationToken: 'token',
      verificationMethod: 'dns',
    });
    invalidateDomainHostCache();
  };

  const expectPage = (res: request.Response, status: number, sentence: string) => {
    expect(res.status).toBe(status);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    expect(res.text).toContain(`<p>${sentence}</p>`);
    expect(res.text).not.toMatch(/<form|<script|Owner|secret\.example\.com|terms|expired|limit|deactivated/i);
    expect(res.text).not.toContain(slug);
    expect(res.text).toContain('<meta name="robots" content="noindex,nofollow">');
    expect(res.text).toContain('prefers-color-scheme: dark');
    expect(res.headers).toMatchObject({
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
    });
    const css = /<style>([\s\S]*)<\/style>/.exec(res.text)?.[1] ?? '';
    const hash = crypto.createHash('sha256').update(css).digest('base64');
    expect(res.headers['content-security-policy']).toBe(
      `default-src 'none'; style-src 'sha256-${hash}'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`
    );
  };

  it('answers an unknown slug with a 404 page, or JSON for API clients', async () => {
    expectPage(await visit('get'), 404, NOT_FOUND);
    for (const accept of ['application/json', '*/*']) {
      const { body } = await visit('get', accept).expect(404);
      expect(body.error).toEqual({
        code: 'LINK_NOT_FOUND',
        message: 'This short link does not exist or has been removed.',
      });
    }
  });

  describe.each<[string, Record<string, unknown>, string]>([
    ['expired', { expiresAt: new Date(Date.now() - 1000) }, 'LINK_EXPIRED'],
    ['disabled', { isActive: false }, 'LINK_INACTIVE'],
    ['used up', { maxClicks: 1, clicks: 1 }, 'MAX_CLICKS_REACHED'],
    ['flagged', { moderation: { isFlagged: true } }, 'LINK_FLAGGED'],
    ['of a banned owner', {}, 'LINK_INACTIVE'],
  ])('%s', (name, state, code) => {
    beforeEach(async () => {
      if (name === 'of a banned owner') await User.updateOne({ _id: ownerId }, { isBanned: true });
    });

    it.each(['database', 'cache'])('answers with the same 410 page, or JSON (from the %s)', async (source) => {
      const store = createFakeRedis();
      if (source === 'cache') (redis.getRedisClient as jest.Mock).mockReturnValue(store);
      const { clicks: before } = await createDead(state);

      expectPage(await visit('get'), 410, GONE);
      if (source === 'cache') expect([...store.store.keys()]).toContain(`link:slug:v2:${slug}`);
      const { text } = await visit('get');
      expectPage(await visit('get'), 410, GONE);
      const { body } = await visit('get', 'application/json').expect(410);
      expect(body).toMatchObject({ success: false, error: { code } });

      // Nothing tells the reasons apart
      await Link.create({
        slug: `${slug}-reference`,
        originalUrl: DESTINATION,
        shortUrl: 'http://localhost:5000/reference',
        userId: ownerId,
        isActive: false,
      });
      expect((await visit('get', HTML, `/${slug}-reference`)).text).toBe(text);

      await new Promise((resolve) => setTimeout(resolve, 80));
      expect((await Link.findOne({ slug }).lean())?.clicks).toBe(before);
      expect(await Analytics.countDocuments()).toBe(0);
    });
  });

  it('answers the same on a custom domain, and 404 for links of another host', async () => {
    await verifyDomain();
    await createDead({ isActive: false, domain: CUSTOM_DOMAIN });
    expectPage(await visit('get').set('Host', CUSTOM_DOMAIN), 410, GONE);

    slug = `${slug}-foreign`;
    await createDead({ userId: new Types.ObjectId() });
    expectPage(await visit('get').set('Host', CUSTOM_DOMAIN), 404, NOT_FOUND);
    const { body } = await visit('get', 'application/json').set('Host', CUSTOM_DOMAIN).expect(404);
    expect(body.error.code).toBe('LINK_NOT_FOUND');
  });

  it('links to the site only if its address is configured', async () => {
    expect((await visit('get')).text).toContain(
      '<a href="https://short.test/?a=1&amp;b=&quot;2&quot;" rel="noopener noreferrer">'
    );
    for (const value of [undefined, '', 'javascript:alert(1)']) {
      if (value === undefined) delete process.env.FRONTEND_URL;
      else process.env.FRONTEND_URL = value;
      expect((await visit('get').expect(404)).text).not.toContain('<a ');
    }
  });

  it('leaves the answers for crawlers alone', async () => {
    await createDead({ isActive: false });
    const { text } = await visit('get').set('User-Agent', 'facebookexternalhit/1.1').expect(410);
    expect(text).toBe('This link has been deactivated by the owner.');
  });
});
