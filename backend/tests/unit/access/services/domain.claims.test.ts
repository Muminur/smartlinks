import nodeDns from 'dns';
import dns from 'dns/promises';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { Types } from 'mongoose';
import { config } from '../../../../src/config/env';
import Domain, { IDomain, IDomainDocument } from '../../../../src/models/domain.model';
import User, { IUserDocument } from '../../../../src/models/user.model';
import { errorHandler } from '../../../../src/middleware/errorMiddleware';
import domainRoutes from '../../../../src/routes/domain.routes';
import { domainService } from '../../../../src/services/domain.service';
import { invalidateDomainHostCache, isLinkServedOnHost } from '../../../../src/services/domainHost.service';
import { getPlanLimits } from '../../../../src/services/planSeed.service';
import { syncIndexes } from '../../../../src/scripts/maintenance';
import { clearDatabase, seedAdmin, seedUser } from '../../../helpers/db.helper';

const HOST = 'shop.example.com';
const DAY = 24 * 60 * 60 * 1000;

const id = (doc: { _id?: unknown }) => String(doc._id);

/** supertest starts a server on 127.0.0.1, which needs the resolver */
const resolveLocally = () =>
  jest.spyOn(nodeDns, 'lookup').mockImplementation(((_host: string, options: any, callback: any) => {
    const done = typeof options === 'function' ? options : callback;
    setImmediate(() =>
      options?.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4)
    );
  }) as never);

describe('custom domain claims', () => {
  let alice: IUserDocument;
  let bob: IUserDocument;

  const claim = (owner: IUserDocument, overrides: Partial<IDomain> = {}): Promise<IDomainDocument> =>
    Domain.create({
      domain: HOST,
      userId: owner._id,
      verificationToken: `tinyurl-verify=${id(owner)}-${Math.random()}`,
      isActive: false,
      ...overrides,
    });

  /** Makes the DNS answer hold the token of exactly these claims */
  const publishTokens = (...claims: IDomainDocument[]) =>
    jest.spyOn(dns, 'resolveTxt').mockResolvedValue(claims.map((c) => [c.verificationToken]));

  const app = express().use(express.json()).use(domainRoutes).use(errorHandler);
  const auth = (user: IUserDocument) =>
    `Bearer ${jwt.sign({ id: id(user), email: user.email, role: user.role }, config.JWT_SECRET, { expiresIn: '15m' })}`;

  beforeAll(async () => {
    await Domain.init();
  });

  beforeEach(async () => {
    await clearDatabase();
    invalidateDomainHostCache();
    [alice, bob] = await Promise.all([
      seedUser({ plan: { type: 'business' } }),
      seedUser({ plan: { type: 'business' } }),
    ]);
    resolveLocally();
    jest.spyOn(dns, 'resolveTxt').mockRejectedValue(new Error('unexpected lookup'));
  });

  describe('plan limits', () => {
    const add = (user: IUserDocument, domain = HOST) => domainService.addDomain(id(user), { domain });
    const fill = async (user: IUserDocument, count: number) => {
      for (let i = 0; i < count; i++) {
        await claim(user, { domain: `d${i}.example.com` });
      }
    };

    it('refuses a plan without custom domains, with a stable code', async () => {
      const free = await seedUser();
      await expect(add(free)).rejects.toMatchObject({ statusCode: 403, code: 'CUSTOM_DOMAINS_NOT_IN_PLAN' });
      expect(await Domain.countDocuments()).toBe(0);
    });

    it.each(['pro', 'business'] as const)('allows as many domains as the %s plan has, and no more', async (tier) => {
      const limit = getPlanLimits(tier).customDomains;
      const user = await seedUser({ plan: { type: tier } });
      if (limit === 0) {
        await expect(add(user)).rejects.toMatchObject({ code: 'CUSTOM_DOMAINS_NOT_IN_PLAN' });
        return;
      }
      await fill(user, limit - 1);
      await add(user);
      await expect(add(user, 'one-more.example.com')).rejects.toMatchObject({
        statusCode: 403,
        code: 'DOMAIN_LIMIT_REACHED',
        message: expect.stringContaining(String(limit)),
      });
      expect(await Domain.countDocuments({ userId: user._id })).toBe(limit);
    });

    it('counts unverified domains too', async () => {
      const limit = getPlanLimits('business').customDomains;
      await fill(alice, limit);
      expect(await Domain.countDocuments({ userId: alice._id, isVerified: true })).toBe(0);
      await expect(add(alice)).rejects.toMatchObject({ code: 'DOMAIN_LIMIT_REACHED' });
    });

    it('has no limit on Enterprise', async () => {
      const user = await seedUser({ plan: { type: 'enterprise' } });
      await fill(user, getPlanLimits('business').customDomains + 1);
      await expect(add(user)).resolves.toMatchObject({ domain: HOST });
    });

    it('treats a paid plan whose access has ended as Free', async () => {
      const lapsed = await seedUser({
        plan: { type: 'business', endDate: new Date(Date.now() - DAY), autoRenew: false },
      });
      await expect(add(lapsed)).rejects.toMatchObject({ code: 'CUSTOM_DOMAINS_NOT_IN_PLAN' });

      const renewing = await seedUser({
        plan: { type: 'business', endDate: new Date(Date.now() - DAY), autoRenew: true },
      });
      await expect(add(renewing)).resolves.toMatchObject({ domain: HOST }); // Still in the grace period
    });

    it('does not let two requests at once exceed the limit', async () => {
      const limit = getPlanLimits('business').customDomains;
      await fill(alice, limit - 1);
      const results = await Promise.allSettled([add(alice, 'a.example.com'), add(alice, 'b.example.com')]);
      // Each sees the other's claim and withdraws its own: never one too many
      expect(results.filter((r) => r.status === 'rejected').map((r) => r.reason.code)).toContain('DOMAIN_LIMIT_REACHED');
      expect(await Domain.countDocuments({ userId: alice._id })).toBeLessThanOrEqual(limit);

      await Domain.deleteMany({ domain: { $in: ['a.example.com', 'b.example.com'] } });
      await expect(add(alice, 'a.example.com')).resolves.toMatchObject({ domain: 'a.example.com' });
      expect(await Domain.countDocuments({ userId: alice._id })).toBe(limit);
    });

    it('answers 403 with the code over HTTP', async () => {
      const free = await seedUser();
      const res = await request(app).post('/').set('Authorization', auth(free)).send({ domain: HOST });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('CUSTOM_DOMAINS_NOT_IN_PLAN');
    });

    it('applies the effective plan to an admin transfer as well', async () => {
      const admin = await seedAdmin();
      const domain = await claim(alice, { isVerified: true, isActive: true });
      const lapsed = await seedUser({
        plan: { type: 'business', endDate: new Date(Date.now() - DAY), autoRenew: false },
      });
      await expect(
        domainService.transferDomainAsAdmin(id(admin), id(domain), id(lapsed))
      ).rejects.toMatchObject({ statusCode: 400, code: 'CUSTOM_DOMAINS_NOT_IN_PLAN' });

      const full = await seedUser({ plan: { type: 'business' } });
      await fill(full, getPlanLimits('business').customDomains);
      await expect(
        domainService.transferDomainAsAdmin(id(admin), id(domain), id(full))
      ).rejects.toMatchObject({ statusCode: 400, code: 'DOMAIN_LIMIT_REACHED' });
      expect(String((await Domain.findById(domain._id))?.userId)).toBe(id(alice));
    });
  });

  describe('a hostname is exclusive only once it is verified', () => {
    it('lets several accounts claim an unverified hostname, each with its own token', async () => {
      const first = await domainService.addDomain(id(alice), { domain: HOST });
      const second = await domainService.addDomain(id(bob), { domain: HOST });
      expect(second.verificationToken).not.toBe(first.verificationToken);
      expect(await Domain.countDocuments({ domain: HOST })).toBe(2);
    });

    it('refuses the same account a second claim on a hostname', async () => {
      await domainService.addDomain(id(alice), { domain: HOST });
      await expect(domainService.addDomain(id(alice), { domain: HOST })).rejects.toMatchObject({
        statusCode: 409,
        code: 'DOMAIN_ALREADY_ADDED',
      });
      expect(await Domain.countDocuments({ domain: HOST })).toBe(1);
    });

    it('refuses a hostname another account has verified', async () => {
      await claim(alice, { isVerified: true, isActive: true });
      await expect(domainService.addDomain(id(bob), { domain: HOST })).rejects.toMatchObject({
        statusCode: 409,
        code: 'DOMAIN_TAKEN',
      });
      expect(await Domain.countDocuments({ domain: HOST })).toBe(1);
    });

    it("verifies the account whose token is published, and removes the other accounts' claims", async () => {
      const squatter = await claim(alice);
      const owner = await claim(bob);
      publishTokens(owner);

      await expect(domainService.verifyDomain(id(squatter), id(alice))).rejects.toMatchObject({ statusCode: 400 });
      expect(await Domain.countDocuments({ domain: HOST })).toBe(2);

      const verified = await domainService.verifyDomain(id(owner), id(bob));
      expect(verified).toMatchObject({ isVerified: true, isActive: true });
      expect((await Domain.find({ domain: HOST }).lean()).map((d) => String(d.userId))).toEqual([id(bob)]);
      // The squatter's claim is gone, so there is nothing left to verify
      await expect(domainService.verifyDomain(id(squatter), id(alice))).rejects.toMatchObject({ statusCode: 404 });
    });

    it('keeps the claims the same account has on other hostnames', async () => {
      const elsewhere = await claim(alice, { domain: 'other.example.com' });
      const owner = await claim(bob);
      publishTokens(owner);
      await domainService.verifyDomain(id(owner), id(bob));
      expect(await Domain.exists({ _id: elsewhere._id })).not.toBeNull();
    });

    it('cannot verify a second account, even when its token is published too', async () => {
      const first = await claim(alice);
      const second = await claim(bob);
      publishTokens(first, second);
      // Both pass the DNS check at the same moment
      const results = await Promise.allSettled([
        domainService.verifyDomain(id(first), id(alice)),
        domainService.verifyDomain(id(second), id(bob)),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(refused.reason).toMatchObject({ statusCode: 409, code: 'DOMAIN_TAKEN' });
      expect(await Domain.countDocuments({ domain: HOST, isVerified: true })).toBe(1);
      expect(await Domain.countDocuments({ domain: HOST })).toBe(1);
    });

    it('refuses to verify a claim that is left next to a verified one, without any lookup', async () => {
      await claim(alice, { isVerified: true, isActive: true });
      const stale = await claim(bob);
      const lookup = publishTokens(stale);
      await expect(domainService.verifyDomain(id(stale), id(bob))).rejects.toMatchObject({
        statusCode: 409,
        code: 'DOMAIN_TAKEN',
      });
      expect(lookup).not.toHaveBeenCalled();
      expect((await Domain.findById(stale._id))?.isVerified).toBe(false);
    });

    it('serves links only for the verified owner', async () => {
      await claim(alice); // Unverified, added first
      const owner = await claim(bob);
      publishTokens(owner);
      await domainService.verifyDomain(id(owner), id(bob));
      const served = (user: IUserDocument) => isLinkServedOnHost(HOST, { domain: HOST, userId: user._id });
      expect([await served(alice), await served(bob)]).toEqual([false, true]);
    });

    it('makes the hostname free again when the verified owner deletes it', async () => {
      const owner = await claim(alice, { isVerified: true, isActive: true });
      await domainService.deleteDomain(id(owner), id(alice));
      await expect(domainService.addDomain(id(bob), { domain: HOST })).resolves.toMatchObject({ domain: HOST });
    });

    it('reports a hostname as available until somebody has verified it', async () => {
      const pending = await claim(alice);
      expect(await domainService.checkDomainAvailability(HOST)).toMatchObject({ available: true });
      await pending.updateOne({ isVerified: true });
      expect(await domainService.checkDomainAvailability(HOST)).toMatchObject({ available: false });
    });

    it('enforces both rules in the database', async () => {
      await claim(alice, { isVerified: true });
      await expect(claim(bob, { isVerified: true })).rejects.toMatchObject({ code: 11000 });
      await claim(bob, { domain: 'other.example.com' });
      await expect(claim(bob, { domain: 'other.example.com' })).rejects.toMatchObject({ code: 11000 });
    });
  });

  describe('an existing database', () => {
    const indexNames = async () => (await Domain.collection.indexes()).map(({ name }) => name).sort();

    beforeEach(async () => {
      // As created before hostnames could be claimed by several accounts
      await Domain.collection.dropIndexes();
      await Domain.collection.createIndex({ domain: 1 }, { unique: true });
    });
    afterAll(async () => {
      await Domain.syncIndexes();
    });

    it('still allows one claim per hostname until the indexes are synchronised', async () => {
      await domainService.addDomain(id(alice), { domain: HOST });
      await expect(domainService.addDomain(id(bob), { domain: HOST })).rejects.toMatchObject({
        statusCode: 409,
        code: 'DOMAIN_TAKEN',
      });
    });

    it('is brought up to date by sync-indexes, which reports first', async () => {
      const before = await indexNames();
      const report = (await syncIndexes(false)).find(({ model }) => model === 'Domain');
      expect(report?.toDrop).toContain('domain_1');
      expect(report?.toCreate).toEqual(expect.arrayContaining(['{"domain":1}', '{"domain":1,"userId":1}']));
      expect(await indexNames()).toEqual(before);

      await syncIndexes(true);
      expect((await syncIndexes(false)).find(({ model }) => model === 'Domain')).toBeUndefined();

      await domainService.addDomain(id(alice), { domain: HOST });
      await expect(domainService.addDomain(id(bob), { domain: HOST })).resolves.toMatchObject({ domain: HOST });
      const [verified] = await Domain.find({ userId: bob._id });
      publishTokens(verified);
      await domainService.verifyDomain(id(verified), id(bob));
      expect(await Domain.countDocuments({ domain: HOST })).toBe(1);
    });

    it('keeps every existing domain when the indexes are synchronised', async () => {
      await Domain.collection.insertMany([
        { domain: 'a.example.com', userId: alice._id, isVerified: true, verificationToken: 'a' },
        { domain: 'b.example.com', userId: alice._id, isVerified: false, verificationToken: 'b' },
        { domain: 'c.example.com', userId: new Types.ObjectId(), isVerified: true, verificationToken: 'c' },
      ]);
      await syncIndexes(true);
      expect(await Domain.countDocuments()).toBe(3);
    });
  });

  it('does not count on a stored plan limit', async () => {
    // quota.domainsLimit is written by billing; the limit that applies is the plan's
    await User.updateOne({ _id: alice._id }, { 'quota.domainsLimit': 0 });
    await expect(domainService.addDomain(id(alice), { domain: HOST })).resolves.toMatchObject({ domain: HOST });
  });

  describe('verification methods', () => {
    it.each(['dns', 'http', 'meta'] as const)('accepts %s', async (verificationMethod) => {
      await expect(domainService.addDomain(id(alice), { domain: HOST, verificationMethod })).resolves.toMatchObject({
        verificationMethod,
      });
    });

    it.each(['email', 'carrier-pigeon'])('refuses %s, which could never be completed', async (method) => {
      const response = await request(app)
        .post('/')
        .set('Authorization', auth(alice))
        .send({ domain: HOST, verificationMethod: method });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('ValidationError');
      expect(response.body.error.message).toBe('Verification method must be one of: dns, http, meta');
      expect(await Domain.countDocuments({})).toBe(0);
    });

    it('still lets a domain stored with the email method be read and deleted', async () => {
      const old = await claim(alice, { verificationMethod: 'email' });

      await expect(domainService.verifyDomain(id(old), id(alice))).rejects.toThrow(
        'This domain was added with a verification method that is no longer offered. Delete it and add it again.'
      );
      await expect(domainService.deleteDomain(id(old), id(alice))).resolves.not.toThrow();
    });
  });
});
