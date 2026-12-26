import nodeDns from 'dns';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { Types } from 'mongoose';
import { config } from '../../../../src/config/env';
import Domain, { IDomain, IDomainDocument } from '../../../../src/models/domain.model';
import Link from '../../../../src/models/link.model';
import User, { IUserDocument } from '../../../../src/models/user.model';
import { errorHandler } from '../../../../src/middleware/errorMiddleware';
import domainRoutes from '../../../../src/routes/domain.routes';
import { domainService, TRANSFER_OFFER_DAYS } from '../../../../src/services/domain.service';
import { invalidateDomainHostCache, isLinkServedOnHost } from '../../../../src/services/domainHost.service';
import { getPlanLimits } from '../../../../src/services/planSeed.service';
import { clearDatabase, seedAdmin, seedLink, seedUser } from '../../../helpers/db.helper';

const HOST = 'shop.example.com';
const DAY = 24 * 60 * 60 * 1000;

const id = (doc: { _id?: unknown }) => String(doc._id);

describe('domain transfer by the owner', () => {
  let alice: IUserDocument;
  let bob: IUserDocument;
  let carol: IUserDocument;
  let domain: IDomainDocument;

  const seedDomain = (owner: IUserDocument, overrides: Partial<IDomain> = {}): Promise<IDomainDocument> =>
    Domain.create({
      domain: HOST,
      userId: owner._id,
      verificationToken: `token-${Math.random()}`,
      isVerified: true,
      isActive: true,
      ...overrides,
    });
  const ownerOf = async (doc: IDomainDocument) => String((await Domain.findById(doc._id))?.userId);
  const offerOn = async (doc: IDomainDocument) => (await Domain.findById(doc._id).lean())?.pendingTransfer ?? null;

  const app = express().use(express.json()).use(domainRoutes).use(errorHandler);
  const auth = (user: IUserDocument) =>
    `Bearer ${jwt.sign({ id: id(user), email: user.email, role: user.role }, config.JWT_SECRET, { expiresIn: '15m' })}`;
  const call = (method: 'get' | 'post' | 'delete', path: string, as: IUserDocument, body?: object) =>
    request(app)[method](path).set('Authorization', auth(as)).send(body);

  beforeAll(async () => {
    await Domain.init();
  });

  beforeEach(async () => {
    await clearDatabase();
    invalidateDomainHostCache();
    [alice, bob, carol] = await Promise.all([
      seedUser({ plan: { type: 'business' }, emailVerified: true, name: 'Alice' }),
      seedUser({ plan: { type: 'business' }, emailVerified: true }),
      seedUser({ emailVerified: true }),
    ]);
    domain = await seedDomain(alice);
    // supertest starts a server on 127.0.0.1, which needs the resolver
    jest.spyOn(nodeDns, 'lookup').mockImplementation(((_host: string, options: any, callback: any) => {
      const done = typeof options === 'function' ? options : callback;
      setImmediate(() =>
        options?.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4)
      );
    }) as never);
  });

  describe('offering', () => {
    it('records the offer on the domain, for a week', async () => {
      const before = Date.now();
      const offered = await domainService.offerTransfer(id(domain), id(alice), `  ${bob.email.toUpperCase()} `);
      expect(offered.pendingTransfer).toMatchObject({ toEmail: bob.email });
      const expiresIn = offered.pendingTransfer!.expiresAt.getTime() - before;
      expect(Math.round(expiresIn / DAY)).toBe(TRANSFER_OFFER_DAYS);
      expect(await ownerOf(domain)).toBe(id(alice));
    });

    it('answers alike whether or not the address has an account', async () => {
      const known = await call('post', `/${id(domain)}/transfer-offer`, alice, { email: bob.email });
      await domainService.cancelTransferOffer(id(domain), id(alice));
      const unknown = await call('post', `/${id(domain)}/transfer-offer`, alice, { email: 'nobody@example.org' });

      expect([known.status, unknown.status]).toEqual([201, 201]);
      expect(known.body.message).toBe(unknown.body.message);
      const shape = (body: any) => ({
        ...body.data.domain,
        pendingTransfer: { ...body.data.domain.pendingTransfer, toEmail: '', offeredAt: '', expiresAt: '' },
        updatedAt: '',
      });
      expect(shape(known.body)).toEqual(shape(unknown.body));
      expect(unknown.body.data.domain.pendingTransfer.toEmail).toBe('nobody@example.org');
    });

    it('does not look up the address at all', async () => {
      const queries = [jest.spyOn(User, 'findOne'), jest.spyOn(User, 'find'), jest.spyOn(User, 'exists')];
      await domainService.offerTransfer(id(domain), id(alice), bob.email);
      // The only account that is read is the owner's own, by its ID
      const filters = queries.flatMap((query) => query.mock.calls.map(([filter]) => filter));
      expect(filters).toEqual([{ _id: id(alice) }]);
    });

    it('is for the owner only', async () => {
      await expect(domainService.offerTransfer(id(domain), id(bob), carol.email)).rejects.toMatchObject({
        statusCode: 403,
      });
      expect(await offerOn(domain)).toBeNull();
    });

    it('needs a verified domain', async () => {
      const pending = await seedDomain(alice, { domain: 'pending.example.com', isVerified: false, isActive: false });
      await expect(domainService.offerTransfer(id(pending), id(alice), bob.email)).rejects.toMatchObject({
        statusCode: 400,
        code: 'DOMAIN_NOT_VERIFIED',
      });
    });

    it.each([[undefined], [''], ['not-an-address'], [{ $ne: null }], [['a@example.com']], [`${'a'.repeat(250)}@example.com`]])(
      'refuses the address %p',
      async (email) => {
        await expect(domainService.offerTransfer(id(domain), id(alice), email)).rejects.toMatchObject({
          statusCode: 400,
          code: 'INVALID_EMAIL',
        });
        expect(await offerOn(domain)).toBeNull();
      }
    );

    it('refuses an offer to oneself', async () => {
      await expect(domainService.offerTransfer(id(domain), id(alice), alice.email)).rejects.toMatchObject({
        statusCode: 400,
        code: 'TRANSFER_TO_SELF',
      });
    });

    it('allows one open offer at a time, and a new one once it has expired', async () => {
      await domainService.offerTransfer(id(domain), id(alice), bob.email);
      await expect(domainService.offerTransfer(id(domain), id(alice), carol.email)).rejects.toMatchObject({
        statusCode: 409,
        code: 'TRANSFER_ALREADY_PENDING',
      });
      expect((await offerOn(domain))?.toEmail).toBe(bob.email);

      await Domain.updateOne({ _id: domain._id }, { 'pendingTransfer.expiresAt': new Date(Date.now() - 1000) });
      const again = await domainService.offerTransfer(id(domain), id(alice), carol.email);
      expect(again.pendingTransfer?.toEmail).toBe(carol.email);
    });
  });

  describe('cancelling', () => {
    it('withdraws the offer, after which it cannot be accepted', async () => {
      await domainService.offerTransfer(id(domain), id(alice), bob.email);
      const cancelled = await domainService.cancelTransferOffer(id(domain), id(alice));
      expect(cancelled.pendingTransfer).toBeNull();
      await expect(domainService.acceptTransfer(id(domain), id(bob))).rejects.toMatchObject({
        statusCode: 404,
        code: 'TRANSFER_NOT_FOUND',
      });
      expect(await ownerOf(domain)).toBe(id(alice));
    });

    it('is for the owner only, and needs an offer', async () => {
      await expect(domainService.cancelTransferOffer(id(domain), id(alice))).rejects.toMatchObject({
        statusCode: 404,
        code: 'TRANSFER_NOT_FOUND',
      });
      await domainService.offerTransfer(id(domain), id(alice), bob.email);
      await expect(domainService.cancelTransferOffer(id(domain), id(bob))).rejects.toMatchObject({ statusCode: 403 });
      expect(await offerOn(domain)).not.toBeNull();
    });
  });

  describe('the recipient', () => {
    beforeEach(async () => {
      await seedLink(alice._id as Types.ObjectId, { slug: 'on-domain', domain: HOST });
      await seedLink(alice._id as Types.ObjectId, { slug: 'switched-off', domain: HOST, isActive: false });
      await seedLink(alice._id as Types.ObjectId, { slug: 'elsewhere' });
      await User.updateOne({ _id: alice._id }, { 'quota.linksCreated': 2 });
      await domainService.offerTransfer(id(domain), id(alice), bob.email);
    });

    it('sees the open offers made to their address, with who offers and what comes along', async () => {
      const { emailVerified, transfers } = await domainService.getIncomingTransfers(id(bob));
      expect(emailVerified).toBe(true);
      expect(transfers).toEqual([
        {
          domainId: id(domain),
          domain: HOST,
          from: { name: 'Alice', email: alice.email },
          offeredAt: expect.any(Date),
          expiresAt: expect.any(Date),
          links: { total: 2, active: 1 },
        },
      ]);
      expect((await domainService.getIncomingTransfers(id(carol))).transfers).toEqual([]);
      expect((await domainService.getIncomingTransfers(id(alice))).transfers).toEqual([]);
    });

    it('never gets the verification token or other fields of the domain', async () => {
      const res = await call('get', '/transfers/incoming', bob);
      expect(res.status).toBe(200);
      expect(res.body.data.transfers).toHaveLength(1);
      expect(JSON.stringify(res.body)).not.toMatch(/verificationToken|token-|dnsRecords/);
    });

    it('does not see expired offers, nor can accept them', async () => {
      await Domain.updateOne({ _id: domain._id }, { 'pendingTransfer.expiresAt': new Date(Date.now() - 1000) });
      expect((await domainService.getIncomingTransfers(id(bob))).transfers).toEqual([]);
      await expect(domainService.acceptTransfer(id(domain), id(bob))).rejects.toMatchObject({
        code: 'TRANSFER_NOT_FOUND',
      });
      // Nor does the owner still see it as open
      const res = await call('get', `/${id(domain)}`, alice);
      expect(res.body.data.domain.pendingTransfer).toBeNull();
    });

    it('must have proven the address is theirs', async () => {
      await User.updateOne({ _id: bob._id }, { emailVerified: false });
      expect(await domainService.getIncomingTransfers(id(bob))).toEqual({ emailVerified: false, transfers: [] });
      for (const answer of [
        () => domainService.acceptTransfer(id(domain), id(bob)),
        () => domainService.declineTransfer(id(domain), id(bob)),
      ]) {
        await expect(answer()).rejects.toMatchObject({ statusCode: 403, code: 'EMAIL_NOT_VERIFIED' });
      }
      expect(await ownerOf(domain)).toBe(id(alice));
      expect(await offerOn(domain)).not.toBeNull();
    });

    it('accepts: the domain and the links on its hostname move, and the offer is gone', async () => {
      const { domain: moved, movedLinks } = await domainService.acceptTransfer(id(domain), id(bob));
      expect(String(moved.userId)).toBe(id(bob));
      expect(movedLinks).toBe(2);
      expect(await offerOn(domain)).toBeNull();

      const owners = Object.fromEntries((await Link.find().lean()).map((l) => [l.slug, String(l.userId)]));
      expect(owners).toEqual({ 'on-domain': id(bob), 'switched-off': id(bob), elsewhere: id(alice) });
      // The counters of active links follow
      expect((await User.findById(alice._id))?.quota.linksCreated).toBe(1);
      expect((await User.findById(bob._id))?.quota.linksCreated).toBe(1);
      // The hostname now serves the new owner's links only
      const served = (user: IUserDocument) => isLinkServedOnHost(HOST, { domain: HOST, userId: user._id });
      expect([await served(alice), await served(bob)]).toEqual([false, true]);
    });

    it('cannot be accepted by anyone else, with the same answer as for an unknown domain', async () => {
      const errors = [];
      for (const [user, target] of [
        [carol, id(domain)],
        [alice, id(domain)],
        [bob, String(new Types.ObjectId())],
        [bob, 'not-an-id'],
      ] as const) {
        errors.push(await domainService.acceptTransfer(target, id(user)).catch((error) => error));
      }
      expect(new Set(errors.map((e) => `${e.statusCode} ${e.code} ${e.message}`)).size).toBe(1);
      expect(errors[0]).toMatchObject({ statusCode: 404, code: 'TRANSFER_NOT_FOUND' });
      expect(await ownerOf(domain)).toBe(id(alice));
    });

    it('declines: the domain stays and the offer is gone', async () => {
      await domainService.declineTransfer(id(domain), id(bob));
      expect(await ownerOf(domain)).toBe(id(alice));
      expect(await offerOn(domain)).toBeNull();
      await expect(domainService.declineTransfer(id(domain), id(bob))).rejects.toMatchObject({
        code: 'TRANSFER_NOT_FOUND',
      });
    });

    it('is subject to the plan of the recipient, and the offer stays open', async () => {
      await User.updateOne({ _id: bob._id }, { 'plan.type': 'free' });
      await expect(domainService.acceptTransfer(id(domain), id(bob))).rejects.toMatchObject({
        statusCode: 403,
        code: 'CUSTOM_DOMAINS_NOT_IN_PLAN',
      });

      await User.updateOne({ _id: bob._id }, { 'plan.type': 'business' });
      const limit = getPlanLimits('business').customDomains;
      for (let i = 0; i < limit; i++) {
        await seedDomain(bob, { domain: `b${i}.example.com`, isVerified: false });
      }
      await expect(domainService.acceptTransfer(id(domain), id(bob))).rejects.toMatchObject({
        statusCode: 403,
        code: 'DOMAIN_LIMIT_REACHED',
      });
      expect(await ownerOf(domain)).toBe(id(alice));
      expect((await offerOn(domain))?.toEmail).toBe(bob.email);

      await Domain.deleteOne({ domain: 'b0.example.com' });
      await expect(domainService.acceptTransfer(id(domain), id(bob))).resolves.toMatchObject({ movedLinks: 2 });
    });

    it('is subject to the room for links in the plan of the recipient', async () => {
      await User.updateOne({ _id: bob._id }, { 'quota.linksCreated': getPlanLimits('business').linksLimit });
      await expect(domainService.acceptTransfer(id(domain), id(bob))).rejects.toMatchObject({
        statusCode: 409,
        code: 'LINK_LIMIT_REACHED',
      });
      expect(await ownerOf(domain)).toBe(id(alice));
      expect((await offerOn(domain))?.toEmail).toBe(bob.email);
      expect(String((await Link.findOne({ slug: 'on-domain' }))?.userId)).toBe(id(alice));
    });

    it('is told about their own plan and account when the transfer is refused', async () => {
      const refusal = async () => {
        const res = await call('post', `/transfers/${id(domain)}/accept`, bob);
        expect(res.body.success).toBe(false);
        // Nothing on the recipient's screen speaks of them as someone else
        expect(res.body.error.message).not.toMatch(/target user|\bthey\b|\btheir\b|\brecipient\b/i);
        return { status: res.status, code: res.body.error.code, message: res.body.error.message };
      };

      // No room for the links that come with the domain
      const linksLimit = getPlanLimits('business').linksLimit;
      await User.updateOne({ _id: bob._id }, { 'quota.linksCreated': linksLimit });
      expect(await refusal()).toEqual({
        status: 409,
        code: 'LINK_LIMIT_REACHED',
        message:
          `The domain has 1 active link, but your plan allows ${linksLimit}. ` +
          'You need 1 more free slot: remove or deactivate links, or upgrade your plan.',
      });
      await seedLink(alice._id as Types.ObjectId, { slug: 'another', domain: HOST });
      await User.updateOne({ _id: bob._id }, { 'quota.linksCreated': linksLimit - 1 });
      expect((await refusal()).message).toBe(
        `The domain has 2 active links, but your plan allows ${linksLimit}. ` +
          'You need 1 more free slot: remove or deactivate links, or upgrade your plan.'
      );
      await User.updateOne({ _id: bob._id }, { 'quota.linksCreated': linksLimit + 3 });
      expect((await refusal()).message).toMatch(/You need 5 more free slots: /);
      await User.updateOne({ _id: bob._id }, { 'quota.linksCreated': 0 });

      // A claim of their own on the hostname
      const own = await seedDomain(bob, { isVerified: false, isActive: false });
      expect(await refusal()).toEqual({
        status: 409,
        code: 'DOMAIN_ALREADY_ADDED',
        message: 'This domain has already been added to your account',
      });
      await own.deleteOne();

      // No room for the domain
      const domainLimit = getPlanLimits('business').customDomains;
      for (let i = 0; i < domainLimit; i++) {
        await seedDomain(bob, { domain: `b${i}.example.com`, isVerified: false });
      }
      expect(await refusal()).toEqual({
        status: 403,
        code: 'DOMAIN_LIMIT_REACHED',
        message: `Your plan allows ${domainLimit} custom domains and all of them are in use. Remove a domain or upgrade your plan.`,
      });

      // A plan without custom domains
      await User.updateOne({ _id: bob._id }, { 'plan.type': 'free' });
      expect(await refusal()).toEqual({
        status: 403,
        code: 'CUSTOM_DOMAINS_NOT_IN_PLAN',
        message: 'Your plan does not include custom domains. Please upgrade your plan.',
      });

      // Not theirs to answer
      await User.updateOne({ _id: bob._id }, { emailVerified: false });
      expect(await refusal()).toMatchObject({ status: 403, code: 'EMAIL_NOT_VERIFIED' });
      await User.updateOne({ _id: bob._id }, { emailVerified: true });
      await domainService.cancelTransferOffer(id(domain), id(alice));
      expect(await refusal()).toMatchObject({ status: 404, code: 'TRANSFER_NOT_FOUND' });

      expect(await ownerOf(domain)).toBe(id(alice));
    });

    it('undoes the move when a domain added at the same moment took the last slot', async () => {
      const limit = getPlanLimits('business').customDomains;
      for (let i = 0; i < limit - 1; i++) {
        await seedDomain(bob, { domain: `b${i}.example.com`, isVerified: false });
      }
      const save = Domain.prototype.save;
      jest.spyOn(Domain.prototype, 'save').mockImplementationOnce(async function (this: IDomainDocument) {
        await seedDomain(bob, { domain: 'raced.example.com', isVerified: false });
        return save.call(this);
      });
      await expect(domainService.acceptTransfer(id(domain), id(bob))).rejects.toMatchObject({
        code: 'DOMAIN_LIMIT_REACHED',
      });
      expect(await ownerOf(domain)).toBe(id(alice));
      expect(await Domain.countDocuments({ userId: bob._id })).toBe(limit);
      expect(String((await Link.findOne({ slug: 'on-domain' }))?.userId)).toBe(id(alice));
      expect((await User.findById(bob._id))?.quota.linksCreated).toBe(0);
      expect((await offerOn(domain))?.toEmail).toBe(bob.email);
    });

    it('lets only one of two simultaneous answers through', async () => {
      const results = await Promise.allSettled([
        domainService.acceptTransfer(id(domain), id(bob)),
        domainService.acceptTransfer(id(domain), id(bob)),
        domainService.cancelTransferOffer(id(domain), id(alice)),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const owner = await ownerOf(domain);
      expect(owner).toBe(results[2].status === 'fulfilled' ? id(alice) : id(bob));
      expect(await offerOn(domain)).toBeNull();
    });

    it('follows the account when the offer was made before it existed', async () => {
      await domainService.cancelTransferOffer(id(domain), id(alice));
      await domainService.offerTransfer(id(domain), id(alice), 'later@example.com');
      const later = await seedUser({ email: 'later@example.com', plan: { type: 'pro' }, emailVerified: true });
      expect((await domainService.getIncomingTransfers(id(later))).transfers).toHaveLength(1);
    });
  });

  it('ends an open offer when an administrator moves the domain', async () => {
    const admin = await seedAdmin();
    await domainService.offerTransfer(id(domain), id(alice), carol.email);
    await domainService.transferDomainAsAdmin(id(admin), id(domain), id(bob));
    expect(await offerOn(domain)).toBeNull();
    expect(await ownerOf(domain)).toBe(id(bob));
  });

  describe('HTTP routes', () => {
    it('cover the whole exchange', async () => {
      const offered = await call('post', `/${id(domain)}/transfer-offer`, alice, { email: bob.email });
      expect(offered.status).toBe(201);
      expect(offered.body.data.domain.pendingTransfer.toEmail).toBe(bob.email);

      const incoming = await call('get', '/transfers/incoming', bob);
      expect(incoming.body.data.transfers[0]).toMatchObject({ domainId: id(domain), domain: HOST });

      const declined = await call('post', `/transfers/${id(domain)}/decline`, bob);
      expect(declined.status).toBe(200);

      await call('post', `/${id(domain)}/transfer-offer`, alice, { email: bob.email });
      const cancelled = await call('delete', `/${id(domain)}/transfer-offer`, alice);
      expect(cancelled.status).toBe(200);
      expect(cancelled.body.data.domain.pendingTransfer).toBeNull();

      await call('post', `/${id(domain)}/transfer-offer`, alice, { email: bob.email });
      const accepted = await call('post', `/transfers/${id(domain)}/accept`, bob);
      expect(accepted.status).toBe(200);
      expect(accepted.body.data).toMatchObject({ movedLinks: 0, domain: { userId: id(bob), pendingTransfer: null } });
    });

    it('answer with codes the interface can act on', async () => {
      const codes = async (res: Promise<request.Response>) => {
        const { status, body } = await res;
        return `${status} ${body.error?.code}`;
      };
      expect(await codes(call('post', `/${id(domain)}/transfer-offer`, alice, {}))).toBe('400 INVALID_EMAIL');
      expect(await codes(call('post', `/${id(domain)}/transfer-offer`, alice, { email: alice.email }))).toBe(
        '400 TRANSFER_TO_SELF'
      );
      expect(await codes(call('delete', `/${id(domain)}/transfer-offer`, alice))).toBe('404 TRANSFER_NOT_FOUND');
      expect(await codes(call('post', `/transfers/${id(domain)}/accept`, bob))).toBe('404 TRANSFER_NOT_FOUND');
      expect(await codes(call('post', `/transfers/${id(domain)}/decline`, bob))).toBe('404 TRANSFER_NOT_FOUND');
      expect(await codes(call('post', `/${id(domain)}/transfer`, alice, { toUserId: id(bob) }))).toBe(
        '403 ADMIN_TRANSFER_ONLY'
      );
      expect((await request(app).get('/transfers/incoming')).status).toBe(401);
    });
  });
});
