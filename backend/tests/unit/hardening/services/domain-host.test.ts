import express from 'express';
import request from 'supertest';
import { Types } from 'mongoose';
import {
  linkPreviewController,
  redirectController,
  serveBotPage,
} from '../../../../src/controllers/redirect.controller';
import { invalidateDomainHostCache } from '../../../../src/services/domainHost.service';
import { getRedisClient } from '../../../../src/config/redis';
import * as clickTracking from '../../../../src/middleware/clickTracking.middleware';
import Domain from '../../../../src/models/domain.model';
import Link from '../../../../src/models/link.model';
import { createFakeRedis, run } from '../helpers';

const A = new Types.ObjectId();
const B = new Types.ObjectId();
const HOST_A = 'go.brand-a.com';
const HOST_B = 'go.brand-b.com';
const PASSWORD = 'CorrectHorse1';
const savedShortDomain = process.env.SHORT_DOMAIN;

const addDomain = (domain: string, userId: Types.ObjectId, fields = {}) =>
  Domain.create({ domain, userId, isVerified: true, isActive: true, ...fields });

const addLink = (slug: string, userId: Types.ObjectId | undefined, domain: string, fields = {}) =>
  Link.create({
    slug,
    userId,
    domain,
    originalUrl: `https://example.com/${slug}`,
    shortUrl: `https://${domain}/${slug}`,
    ...fields,
  });

const HANDLERS = {
  redirect: redirectController,
  preview: linkPreviewController,
  crawler: serveBotPage,
};
const visit = async (hostname: string | undefined, slug: string, name: keyof typeof HANDLERS = 'redirect', query = {}) =>
  (await run(HANDLERS[name], { hostname, params: { slug }, query })).sent;

beforeEach(async () => {
  invalidateDomainHostCache();
  await Promise.all([Link.deleteMany({}), Domain.deleteMany({})]);
  await Domain.init();
  (getRedisClient as jest.Mock).mockReturnValue(createFakeRedis());
  jest.spyOn(clickTracking, 'trackClick').mockResolvedValue(undefined);
  await addDomain(HOST_A, A);
  await addDomain(HOST_B, B);
  await addLink('link-of-a', A, HOST_A);
  await addLink('default-a', A, 'sho.rt');
  await addLink('anonymous', undefined, 'sho.rt');
  await addLink('secret-b', B, HOST_B, { password: PASSWORD });
  // Created before domains were checked: right hostname, wrong owner
  await addLink('squatter', B, HOST_A);
});

afterEach(() => {
  if (savedShortDomain === undefined) delete process.env.SHORT_DOMAIN;
  else process.env.SHORT_DOMAIN = savedShortDomain;
});

describe('custom hostnames serve only their own links (item P)', () => {
  describe.each(['redirect', 'preview', 'crawler'] as const)('%s', (name) => {
    it.each([
      ['a default-domain link', HOST_B, 'default-a'],
      ["the domain owner's own default-domain link", HOST_A, 'default-a'],
      ['an anonymous link', HOST_A, 'anonymous'],
      ["another customer's link", HOST_B, 'link-of-a'],
      ["another customer's protected link", HOST_A, 'secret-b'],
      ['a link of someone who does not own the domain', HOST_A, 'squatter'],
    ])('answers %s like a missing slug, cold and cached', async (_what, host, slug) => {
      const missing = await visit(host, 'missing', name);
      const cold = await visit(host, slug, name);
      const cached = await visit(host, slug, name);
      expect(missing.statusCode).toBe(404);
      for (const sent of [cold, cached]) {
        expect([sent.statusCode, sent.body]).toEqual([404, missing.body]);
        expect(sent.redirectedTo).toBeUndefined();
      }
    });

    it("serves the owner's link under its hostname and under any other host", async () => {
      for (const host of [HOST_A, 'GO.Brand-A.com', `${HOST_A}.`, 'sho.rt', 'localhost', '10.0.0.12', undefined]) {
        const sent = await visit(host, 'link-of-a', name);
        expect(sent.statusCode).toBeLessThan(400);
      }
    });
  });

  it('gives the right password no effect on the wrong host', async () => {
    expect((await visit(HOST_A, 'secret-b', 'redirect', { pwd: PASSWORD })).statusCode).toBe(404);
    expect((await visit(HOST_B, 'secret-b', 'redirect', { pwd: PASSWORD })).redirectedTo).toBeDefined();
  });

  it('treats links without a domain, or with the old placeholder, as platform links', async () => {
    await addDomain('short.link', A);
    await addLink('no-domain', A, undefined as unknown as string);
    await addLink('placeholder', A, 'short.link');
    for (const slug of ['no-domain', 'placeholder']) {
      for (const host of [HOST_A, 'short.link']) {
        expect((await visit(host, slug)).statusCode).toBe(404);
        expect((await visit(host, slug)).statusCode).toBe(404);
      }
      expect((await visit('sho.rt', slug)).redirectedTo).toBeDefined();
    }
  });

  it.each([{ isVerified: false }, { isActive: false }])('a domain with %p is like any other host', async (fields) => {
    await Domain.updateOne({ domain: HOST_B }, fields);
    expect((await visit(HOST_B, 'link-of-a')).redirectedTo).toBeDefined();
  });

  it("the platform's own host is never treated as a custom domain", async () => {
    process.env.SHORT_DOMAIN = `${HOST_B}:5000`;
    expect((await visit(HOST_B, 'default-a')).redirectedTo).toBeDefined();
  });

  it('a flood of distinct hosts causes one lookup, and none in the steady state', async () => {
    await visit('sho.rt', 'link-of-a');
    invalidateDomainHostCache();
    const find = jest.spyOn(Domain, 'find');
    const others = (['findOne', 'findById', 'exists'] as const).map((method) => jest.spyOn(Domain, method as 'findOne'));
    const findLink = jest.spyOn(Link, 'findOne');
    await Promise.all(Array.from({ length: 500 }, (_, i) => visit(`host-${i}.example.com`, 'link-of-a')));
    await visit(HOST_A, 'link-of-a');
    await visit(HOST_B, 'link-of-a');
    expect(find).toHaveBeenCalledTimes(1);
    for (const spy of [...others, findLink]) expect(spy).not.toHaveBeenCalled();
  });

  it.each(['localhost', '192.168.10.10', '::1', 'not_a_host.example.com', '*.example.com', `${'a'.repeat(64)}.com`, ''])(
    'never looks up %p',
    async (host) => {
      const find = jest.spyOn(Domain, 'find');
      await visit(host, 'link-of-a');
      expect(find).not.toHaveBeenCalled();
    }
  );

  it('picks up changes on invalidation, or after 60 seconds at the latest', async () => {
    expect((await visit(HOST_B, 'link-of-a')).statusCode).toBe(404);
    await Domain.updateOne({ domain: HOST_B }, { isActive: false });
    expect((await visit(HOST_B, 'link-of-a')).statusCode).toBe(404);

    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 60_001);
    expect((await visit(HOST_B, 'link-of-a')).redirectedTo).toBeDefined();

    await Domain.updateOne({ domain: HOST_B }, { isActive: true });
    invalidateDomainHostCache();
    expect((await visit(HOST_B, 'link-of-a')).statusCode).toBe(404);
  });

  it('a lookup that was running during an invalidation is not kept', async () => {
    const original = Domain.find.bind(Domain) as any;
    const find = jest.spyOn(Domain, 'find').mockImplementation((...args: any[]) => {
      if (find.mock.calls.length === 1) invalidateDomainHostCache();
      return original(...args);
    });
    await visit(HOST_B, 'link-of-a');
    await visit(HOST_B, 'link-of-a');
    await visit(HOST_B, 'link-of-a');
    expect(find).toHaveBeenCalledTimes(2);
  });

  it('keeps using the last known domains while the database fails', async () => {
    await visit(HOST_A, 'link-of-a');
    invalidateDomainHostCache();
    jest.spyOn(Domain, 'find').mockImplementation(() => {
      throw new Error('database is down');
    });
    expect((await visit(HOST_A, 'link-of-a')).redirectedTo).toBeDefined();
    expect((await visit(HOST_B, 'link-of-a')).statusCode).toBe(404);
  });

  it('believes X-Forwarded-Host only from a trusted proxy', async () => {
    const ask = (trustProxy: boolean) =>
      request(express().set('trust proxy', trustProxy).get('/:slug', redirectController))
        .get('/link-of-a')
        .set('Host', HOST_B)
        .set('X-Forwarded-Host', HOST_A);
    expect((await ask(false)).status).toBe(404);
    expect((await ask(true)).status).toBe(301);
  });
});
