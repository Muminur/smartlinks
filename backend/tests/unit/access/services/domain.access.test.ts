import nodeDns from 'dns';
import dns from 'dns/promises';
import http from 'http';
import { AddressInfo } from 'net';
import tls from 'tls';
import axios, { AxiosError, AxiosRequestConfig } from 'axios';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { Types } from 'mongoose';
import { config } from '../../../../src/config/env';
import * as redis from '../../../../src/config/redis';
import Analytics from '../../../../src/models/analytics.model';
import Domain, { IDomain, IDomainDocument } from '../../../../src/models/domain.model';
import Link from '../../../../src/models/link.model';
import User, { IUserDocument } from '../../../../src/models/user.model';
import { CacheService } from '../../../../src/services/cache.service';
import { domainService } from '../../../../src/services/domain.service';
import { invalidateDomainHostCache, isLinkServedOnHost } from '../../../../src/services/domainHost.service';
import { getPlanLimits } from '../../../../src/services/planSeed.service';
import { websocketService } from '../../../../src/services/websocket.service';
import { clearDatabase, seedAdmin, seedLink, seedUser } from '../../../helpers/db.helper';
import domainRoutes from '../../../../src/routes/domain.routes';
import { errorHandler } from '../../../../src/middleware/errorMiddleware';
import AuditLog from '../../../../src/models/auditLog.model';
import { createFakeRedis } from '../../hardening/helpers';
import { PollingClient } from '../socketClient';

const PUBLIC_IP = '93.184.215.14';
const HOST = 'shop.example.com';
const TOKEN = 'tinyurl-verify=real';
const HOUR = 60 * 60 * 1000;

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

const id = (doc: { _id?: unknown }) => String(doc._id);

describe('custom domain access control', () => {
  let alice: IUserDocument;
  let bob: IUserDocument;
  let carol: IUserDocument;

  const seedDomain = (owner: IUserDocument, overrides: Partial<IDomain> = {}): Promise<IDomainDocument> =>
    Domain.create({
      domain: HOST,
      userId: owner._id,
      verificationToken: TOKEN,
      dnsRecords: [{ type: 'TXT', name: `_verification.${HOST}`, value: TOKEN, verified: false }],
      isActive: false,
      ...overrides,
    });

  beforeEach(async () => {
    await clearDatabase();
    [alice, bob, carol] = await Promise.all([
      seedUser({ plan: { type: 'business' } }),
      seedUser({ plan: { type: 'business' } }),
      seedUser(),
    ]);
    // No test may reach a real resolver
    resolveTo();
    jest.spyOn(dns, 'resolveTxt').mockRejectedValue(new Error('unexpected lookup'));
    jest.spyOn(dns, 'resolve4').mockRejectedValue(new Error('unexpected lookup'));
    jest.spyOn(dns, 'resolveCname').mockRejectedValue(new Error('unexpected lookup'));
  });

  describe('updateDomain', () => {
    it.each<[string, unknown]>([
      ['dnsRecords', [{ type: 'TXT', name: 'x', value: 'google-site-verification=public', verified: true }]],
      ['verificationToken', 'chosen'],
      ['isVerified', true],
      ['lastVerifiedAt', new Date()],
      ['userId', String(new Types.ObjectId())],
      ['domain', 'victim.example.com'],
      ['sslCertificate', { issuer: 'me', expiresAt: new Date('2099-01-01'), autoRenew: true }],
      ['_id', String(new Types.ObjectId())],
      ['$set', { isVerified: true }],
      ['save', 'x'],
    ])('refuses to change %s', async (field, value) => {
      const domain = await seedDomain(alice);
      const before = (await Domain.findById(domain._id).lean()) as Record<string, unknown>;
      await expect(
        domainService.updateDomain(id(domain), id(alice), { isActive: false, [field]: value } as Partial<IDomainDocument>)
      ).rejects.toMatchObject({ statusCode: 400 });
      expect(await Domain.findById(domain._id).lean()).toEqual(before);
    });

    it('activates a domain only once it is verified', async () => {
      const domain = await seedDomain(alice);
      await expect(domainService.updateDomain(id(domain), id(alice), { isActive: true })).rejects.toMatchObject({
        statusCode: 400,
      });
      await domain.updateOne({ isVerified: true });
      expect((await domainService.updateDomain(id(domain), id(alice), { isActive: true })).isActive).toBe(true);
      expect((await domainService.updateDomain(id(domain), id(alice), { isActive: false })).isActive).toBe(false);
    });

    it('enables SSL only for a certificate that passes the check at that moment', async () => {
      const domain = await seedDomain(alice);
      // What an earlier check left on record does not count
      await domain.updateOne({ 'sslCertificate.expiresAt': new Date(Date.now() + HOUR) });
      const check = jest
        .spyOn(domainService, 'validateSSLCertificate')
        .mockResolvedValue({ valid: false, message: 'The certificate does not list shop.example.com.' });
      await expect(domainService.updateDomain(id(domain), id(alice), { sslEnabled: true })).rejects.toMatchObject({
        statusCode: 400,
        code: 'CERTIFICATE_NOT_VALID',
        message: 'SSL cannot be switched on. The certificate does not list shop.example.com.',
      });
      expect((await Domain.findById(domain._id))?.sslEnabled).toBe(false);

      const expiresAt = new Date(Date.now() + 2 * HOUR);
      check.mockResolvedValue({ valid: true, issuer: 'CA (CA)', expiresAt });
      const updated = await domainService.updateDomain(id(domain), id(alice), { sslEnabled: true });
      expect(updated.sslEnabled).toBe(true);
      expect(updated.sslCertificate).toMatchObject({ issuer: 'CA (CA)', expiresAt });
      expect(check).toHaveBeenCalledTimes(2);
      expect(check).toHaveBeenCalledWith(HOST);
    });

    it.each([[undefined], [null], ['x'], [[]], [{ isActive: 'false' }], [{ sslEnabled: { $ne: 1 } }]])(
      'rejects the malformed body %p',
      async (body) => {
        const domain = await seedDomain(alice);
        await expect(
          domainService.updateDomain(id(domain), id(alice), body as unknown as Partial<IDomainDocument>)
        ).rejects.toMatchObject({ statusCode: 400 });
      }
    );
  });

  describe('verification', () => {
    it('checks the issued token, even if the stored records were tampered with earlier', async () => {
      const domain = await seedDomain(alice, {
        dnsRecords: [{ type: 'TXT', name: 'x', value: 'v=already-public', verified: false }],
      });
      jest.spyOn(dns, 'resolveTxt').mockResolvedValue([['v=already-public']]);
      await expect(domainService.verifyDomain(id(domain), id(alice))).rejects.toMatchObject({ statusCode: 400 });
      expect((await Domain.findById(domain._id))?.isVerified).toBe(false);
    });

    it('still verifies and activates a domain that publishes its token', async () => {
      const domain = await seedDomain(alice);
      jest.spyOn(dns, 'resolveTxt').mockResolvedValue([[TOKEN]]);
      await domainService.verifyDomain(id(domain), id(alice));
      const stored = await Domain.findById(domain._id);
      expect(stored).toMatchObject({ isVerified: true, isActive: true });
      expect(stored?.dnsRecords[0]).toMatchObject({ type: 'TXT', value: TOKEN, verified: true });
    });
  });

  describe('HTTP file verification failures', () => {
    let server: http.Server;
    let respond: (res: http.ServerResponse) => void;
    let domain: IDomainDocument;
    const realGet = axios.get.bind(axios);
    const failure = () =>
      domainService.verifyDomain(id(domain), id(alice)).then(
        () => 'verified',
        (error) => {
          expect(error.statusCode).toBe(400);
          expect((error as Error).message).not.toMatch(/DNS|ECONN|ENOTFOUND|127\.0\.0\.1|non-public|canceled/);
          return (error as Error).message;
        }
      );

    beforeEach(async () => {
      domain = await seedDomain(alice, { verificationMethod: 'http' });
      resolveTo('127.0.0.1'); // server.listen() resolves its host
      server = http.createServer((_req, res) => respond(res));
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    });
    afterEach(() => {
      server.closeAllConnections();
      server.close();
    });

    /** The real client and limits, pointed at a local server instead of the domain */
    const useLocalServer = () => {
      const { port } = server.address() as AddressInfo;
      jest.spyOn(axios, 'get').mockImplementation(((url: string, options: AxiosRequestConfig) =>
        realGet(`http://127.0.0.1:${port}${new URL(url).pathname}`, { ...options, httpAgent: undefined })) as never);
    };

    it.each<[string, (res: http.ServerResponse) => void, RegExp]>([
      ['a missing file', (res) => res.writeHead(404).end(), /not found.*\/\.well-known\/domain-verification\.txt/i],
      ['a redirect', (res) => res.writeHead(301, { location: 'https://x.example.com/' }).end(), /redirect/i],
      ['a server error', (res) => res.writeHead(500).end(), /status 200/i],
      ['the wrong content', (res) => res.end('secret page body'), /does not contain/i],
      ['a file that is too large', (res) => res.end('x'.repeat(10000)), /does not contain/i],
    ])('explains %s', async (_label, handler, expected) => {
      respond = handler;
      useLocalServer();
      const message = await failure();
      expect(message).toMatch(expected);
      expect(message).not.toContain('secret page body');
    });

    it('accepts the token with surrounding whitespace', async () => {
      respond = (res) => res.end(`${TOKEN}\n`);
      useLocalServer();
      expect(await failure()).toBe('verified');
    });

    it('answers alike for blocked, unresolvable, refused and silent hosts', async () => {
      const messages = [await failure()]; // Resolves to 127.0.0.1: blocked by the real guard
      resolveTo();
      messages.push(await failure());
      for (const code of ['ECONNREFUSED', 'ERR_CANCELED']) {
        jest.spyOn(axios, 'get').mockRejectedValue(new AxiosError(`failed ${code}`, code));
        messages.push(await failure());
      }
      expect(new Set(messages).size).toBe(1);
      expect(messages[0]).toMatch(/could not be reached from the public internet/i);
    });

    it('still explains DNS failures as such', async () => {
      await domain.updateOne({ verificationMethod: 'dns' });
      await expect(domainService.verifyDomain(id(domain), id(alice))).rejects.toThrow(/DNS verification failed/);
    });
  });

  describe('transferDomain', () => {
    const owners = async () =>
      Object.fromEntries((await Link.find().lean()).map((l) => [l.slug, l.userId ? String(l.userId) : null]));

    beforeEach(async () => {
      await seedLink(alice._id as Types.ObjectId, { slug: 'alice-here', domain: HOST });
      await seedLink(alice._id as Types.ObjectId, { slug: 'alice-elsewhere', domain: 'other.example.com' });
      await seedLink(carol._id as Types.ObjectId, { slug: 'carol-here', domain: HOST });
      await seedLink(bob._id as Types.ObjectId, { slug: 'bob-here', domain: HOST });
      await seedLink(alice._id as Types.ObjectId, { slug: 'anonymous-here', domain: HOST, userId: undefined });
    });

    it("moves the owner's links on the domain and nobody else's", async () => {
      const domain = await seedDomain(alice);
      await domainService.transferDomain(id(domain), id(alice), id(bob));
      expect(String((await Domain.findById(domain._id))?.userId)).toBe(id(bob));
      expect(await owners()).toEqual({
        'alice-here': id(bob),
        'alice-elsewhere': id(alice),
        'carol-here': id(carol),
        'bob-here': id(bob),
        'anonymous-here': null,
      });
    });

    it('restores everything when moving the links fails halfway', async () => {
      const domain = await seedDomain(alice);
      const before = await owners();
      const updateMany = Link.updateMany.bind(Link);
      jest.spyOn(Link, 'updateMany').mockImplementationOnce((async (...args: Parameters<typeof updateMany>) => {
        await updateMany(...args);
        throw new Error('connection lost');
      }) as never);
      await expect(domainService.transferDomain(id(domain), id(alice), id(bob))).rejects.toThrow('connection lost');
      expect(String((await Domain.findById(domain._id))?.userId)).toBe(id(alice));
      expect(await owners()).toEqual(before);
    });

    it('changes nothing when the domain itself cannot be saved', async () => {
      const domain = await seedDomain(alice);
      const before = await owners();
      jest.spyOn(Domain.prototype, 'save').mockRejectedValueOnce(new Error('save failed'));
      await expect(domainService.transferDomain(id(domain), id(alice), id(bob))).rejects.toThrow('save failed');
      expect(String((await Domain.findById(domain._id))?.userId)).toBe(id(alice));
      expect(await owners()).toEqual(before);
    });

    it.each<[string, unknown, number]>([
      ['an unknown user', String(new Types.ObjectId()), 404],
      ['a malformed id', 'nope', 400],
      ['a query object', { $ne: null }, 400],
    ])('refuses to transfer to %s', async (_label, target, statusCode) => {
      const domain = await seedDomain(alice);
      await expect(
        domainService.transferDomain(id(domain), id(alice), target as string)
      ).rejects.toMatchObject({ statusCode });
      expect(String((await Domain.findById(domain._id))?.userId)).toBe(id(alice));
    });

    describe('active-link counters', () => {
      let domain: IDomainDocument;
      const counters = async () =>
        (await User.find({ _id: { $in: [alice._id, bob._id] } }).sort('_id').lean()).map((u) => u.quota.linksCreated);
      const activeLinks = () =>
        Promise.all(
          [alice, bob]
            .sort((a, b) => id(a).localeCompare(id(b)))
            .map((u) => Link.countDocuments({ userId: u._id, isActive: true }))
        );
      const setCounter = (user: IUserDocument, value: number) =>
        User.updateOne({ _id: user._id }, { 'quota.linksCreated': value });
      const counterOf = async (user: IUserDocument) => (await User.findById(user._id))?.quota.linksCreated;
      const transfer = () => domainService.transferDomain(id(domain), id(alice), id(bob));

      beforeEach(async () => {
        domain = await seedDomain(alice);
        await seedLink(alice._id as Types.ObjectId, { slug: 'alice-second', domain: HOST });
        await seedLink(alice._id as Types.ObjectId, { slug: 'alice-inactive', domain: HOST, isActive: false });
        // Alice has 3 active links, 2 of them on the domain; Bob has 1
        await setCounter(alice, 3);
        await setCounter(bob, 1);
        expect(await counters()).toEqual(await activeLinks());
      });

      it('move with the active links', async () => {
        await transfer();
        expect(await counterOf(alice)).toBe(1);
        expect(await counterOf(bob)).toBe(3);
        expect(await counters()).toEqual(await activeLinks());
      });

      it('stay right when the owner deactivates a link during the transfer', async () => {
        const save = Domain.prototype.save;
        jest.spyOn(Domain.prototype, 'save').mockImplementationOnce(async function (this: IDomainDocument) {
          await Link.updateOne({ slug: 'alice-second' }, { isActive: false });
          await setCounter(alice, 2);
          return save.call(this);
        });
        await transfer();
        expect(await counterOf(alice)).toBe(1);
        expect(await counterOf(bob)).toBe(2);
        expect(await counters()).toEqual(await activeLinks());
      });

      it.each<[string, () => void]>([
        ['the domain cannot be saved', () => jest.spyOn(Domain.prototype, 'save').mockRejectedValueOnce(new Error('lost'))],
        ['the links cannot be moved', () => jest.spyOn(Link, 'updateMany').mockRejectedValueOnce(new Error('lost'))],
        [
          "the sender's counter cannot be updated",
          () => {
            const updateOne = User.updateOne.bind(User);
            let calls = 0;
            jest.spyOn(User, 'updateOne').mockImplementation(((...args: Parameters<typeof updateOne>) =>
              ++calls === 2 ? Promise.reject(new Error('lost')) : updateOne(...args)) as never);
          },
        ],
      ])('are restored when %s', async (_label, breakIt) => {
        const before = await owners();
        breakIt();
        await expect(transfer()).rejects.toThrow('lost');
        expect(await counterOf(alice)).toBe(3);
        expect(await counterOf(bob)).toBe(1);
        expect(await owners()).toEqual(before);
        expect(await counters()).toEqual(await activeLinks());
        expect(String((await Domain.findById(domain._id))?.userId)).toBe(id(alice));
      });

      it('refuse a transfer beyond the plan limit, naming the missing slots', async () => {
        await setCounter(bob, 9999); // Business: 10000
        await expect(transfer()).rejects.toMatchObject({
          statusCode: 409,
          message: expect.stringMatching(/2 active links.*1 more free slot\b/),
        });
        expect(await counterOf(alice)).toBe(3);
        expect(await counterOf(bob)).toBe(9999);
        expect(String((await Domain.findById(domain._id))?.userId)).toBe(id(alice));
      });

      it('may fill the plan exactly, and have no limit on Enterprise', async () => {
        await setCounter(bob, 9998);
        await transfer();
        expect(await counterOf(bob)).toBe(10000);

        await User.updateOne({ _id: alice._id }, { 'plan.type': 'enterprise', 'quota.linksCreated': 50000 });
        await domainService.transferDomain(id(domain), id(bob), id(alice));
        expect(await counterOf(alice)).toBe(50003); // Including the link Bob already had on the domain
      });
    });

    it('stops routing clicks to the previous owner', async () => {
      const fakeRedis = createFakeRedis();
      jest.mocked(redis.getRedisClient).mockReturnValue(fakeRedis as never);
      const domain = await seedDomain(alice);
      const link = await Link.findOne({ slug: 'alice-here' }).lean();
      await CacheService.setCachedLink('alice-here', link as unknown as Record<string, unknown>);

      resolveTo('127.0.0.1'); // server.listen() resolves its host
      const server = http.createServer();
      websocketService.initialize(server);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      try {
        const token = jwt.sign({ id: id(alice), email: alice.email, role: 'user' }, config.JWT_SECRET);
        const client = await PollingClient.open(server, { auth: { token } });
        await client.emit('subscribe:link', id(link!));
        await client.sync();
        expect(client.received('subscribed')).toHaveLength(1);

        await domainService.transferDomain(id(domain), id(alice), id(bob));

        expect(await CacheService.getCachedLink('alice-here')).toBeNull();
        expect(websocketService.getLinkSubscriberCount(id(link!))).toBe(0);
        websocketService.emitStatsUpdate(id(link!), { totalClicks: 1, clicksToday: 1, uniqueVisitors: 1 });
        await client.sync();
        expect(client.received('statsUpdate')).toHaveLength(0);
        expect(client.received('error')).toEqual([
          { code: 'LINK_ACCESS_REVOKED', message: expect.any(String), linkId: id(link!) },
        ]);
      } finally {
        await websocketService.close();
        server.closeAllConnections();
      }
    });
  });

  describe('redirect host lookup', () => {
    const elsewhere = 'short.link';
    let domain: IDomainDocument;
    const served = (owner: IUserDocument, onDomain = HOST) =>
      isLinkServedOnHost(HOST, { domain: onDomain, userId: owner._id });

    /** Loads the current domains into the lookup's memory, where they stay for a minute */
    const seedKnown = async (overrides: Partial<IDomain> = {}) => {
      invalidateDomainHostCache();
      domain = await seedDomain(alice, { isVerified: true, isActive: true, ...overrides });
      await seedLink(alice._id as Types.ObjectId, { slug: 'alice-here', domain: HOST });
      await served(alice);
    };
    afterEach(invalidateDomainHostCache);

    it('follows a transfer at once', async () => {
      await seedKnown();
      expect([await served(alice), await served(bob)]).toEqual([true, false]);
      await domainService.transferDomain(id(domain), id(alice), id(bob));
      expect([await served(alice), await served(bob)]).toEqual([false, true]);
    });

    it('follows a transfer that was rolled back', async () => {
      await seedKnown();
      jest.spyOn(Link, 'updateMany').mockImplementationOnce((async () => {
        // A visitor arrives while the domain already names Bob
        invalidateDomainHostCache();
        expect(await served(bob)).toBe(true);
        throw new Error('connection lost');
      }) as never);
      await expect(domainService.transferDomain(id(domain), id(alice), id(bob))).rejects.toThrow('connection lost');
      expect([await served(alice), await served(bob)]).toEqual([true, false]);
    });

    it('follows deactivation and activation', async () => {
      await seedKnown();
      expect(await served(alice, elsewhere)).toBe(false);
      await domainService.updateDomain(id(domain), id(alice), { isActive: false });
      expect(await served(alice, elsewhere)).toBe(true); // No longer a known custom domain
      await domainService.updateDomain(id(domain), id(alice), { isActive: true });
      expect(await served(alice, elsewhere)).toBe(false);
    });

    it('follows deletion', async () => {
      await seedKnown();
      expect(await served(alice, elsewhere)).toBe(false);
      await domainService.deleteDomain(id(domain), id(alice));
      expect(await served(alice, elsewhere)).toBe(true);
    });

    it('follows verification', async () => {
      await seedKnown({ isVerified: false, isActive: false });
      expect(await served(alice, elsewhere)).toBe(true);
      jest.mocked(dns.resolveTxt).mockResolvedValue([[TOKEN]]);
      await domainService.verifyDomain(id(domain), id(alice));
      expect(await served(alice, elsewhere)).toBe(false);
    });
  });

  it("forgets both users' cached link lists after a transfer", async () => {
    const domain = await seedDomain(alice);
    const invalidate = jest.spyOn(CacheService, 'invalidateUserLinksCache');
    await domainService.transferDomain(id(domain), id(alice), id(bob));
    expect(invalidate.mock.calls.map(([user]) => user).sort()).toEqual([id(alice), id(bob)].sort());
  });

  describe('HTTP routes', () => {
    beforeEach(() => resolveTo('127.0.0.1')); // supertest starts a server

    const app = express().use(express.json()).use(domainRoutes).use(errorHandler);
    const auth = (user: IUserDocument) =>
      `Bearer ${jwt.sign({ id: id(user), email: user.email, role: user.role }, config.JWT_SECRET, { expiresIn: '15m' })}`;

    describe('POST /:id/transfer', () => {
      let admin: IUserDocument;
      const transfer = (domain: IDomainDocument, as: IUserDocument, toUserId: unknown) =>
        request(app).post(`/${id(domain)}/transfer`).set('Authorization', auth(as)).send({ toUserId });

      beforeEach(async () => {
        admin = await seedAdmin();
      });

      it('refuses the owner, who is told to offer the domain instead', async () => {
        const domain = await seedDomain(alice);
        const res = await transfer(domain, alice, id(bob));
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('ADMIN_TRANSFER_ONLY');
        expect(res.body.error.message).toMatch(/offer it to the other account/i);
        expect(String((await Domain.findById(domain._id))?.userId)).toBe(id(alice));
        expect(await AuditLog.countDocuments()).toBe(0);
      });

      it('lets an admin move a domain, and records it', async () => {
        const domain = await seedDomain(alice);
        await seedLink(alice._id as Types.ObjectId, { slug: 'moved', domain: HOST });
        const res = await transfer(domain, admin, id(bob));
        expect(res.status).toBe(200);
        expect(res.body.data.domain.userId).toBe(id(bob));
        expect(String((await Link.findOne({ slug: 'moved' }))?.userId)).toBe(id(bob));
        expect(await AuditLog.find().lean()).toEqual([
          expect.objectContaining({
            event: 'DOMAIN_TRANSFERRED',
            targetType: 'domain',
            targetId: id(domain),
            performedBy: admin._id,
            details: { domain: HOST, fromUserId: id(alice), toUserId: id(bob) },
          }),
        ]);
      });

      it('refuses a recipient whose plan has no custom domains, or who is already the owner', async () => {
        const domain = await seedDomain(alice);
        for (const target of [carol, alice]) {
          expect((await transfer(domain, admin, id(target))).status).toBe(400);
        }
        expect(String((await Domain.findById(domain._id))?.userId)).toBe(id(alice));
      });

      it('tells the admin about the target user, not about the admin, when it refuses', async () => {
        // One claim per account and hostname is the rule of an index
        await Domain.init();
        const domain = await seedDomain(alice, { isVerified: true });
        await seedLink(alice._id as Types.ObjectId, { slug: 'moved', domain: HOST });
        await seedLink(alice._id as Types.ObjectId, { slug: 'moved-too', domain: HOST });
        const refusal = async (target: IUserDocument) => {
          const res = await transfer(domain, admin, id(target));
          expect(res.body.error.message).not.toMatch(/\byour?\b/i);
          return { status: res.status, code: res.body.error.code, message: res.body.error.message };
        };

        // No room for the links that come with the domain
        const linksLimit = getPlanLimits('business').linksLimit;
        await User.updateOne({ _id: bob._id }, { 'quota.linksCreated': linksLimit - 1 });
        expect(await refusal(bob)).toEqual({
          status: 409,
          code: 'LINK_LIMIT_REACHED',
          message:
            `The domain has 2 active links, but the target user's plan allows ${linksLimit}. ` +
            'They need 1 more free slot.',
        });
        await User.updateOne({ _id: bob._id }, { 'quota.linksCreated': 0 });

        // The target user holds a claim of their own on the hostname
        const own = await seedDomain(bob, { verificationToken: 'own' });
        expect(await refusal(bob)).toEqual({
          status: 409,
          code: 'DOMAIN_ALREADY_ADDED',
          message: 'The target user has already added this domain to their account',
        });
        await own.deleteOne();

        // No room for the domain, or no custom domains at all
        const domainLimit = getPlanLimits('business').customDomains;
        for (let i = 0; i < domainLimit; i++) {
          await seedDomain(bob, { domain: `b${i}.example.com`, verificationToken: `b${i}` });
        }
        expect(await refusal(bob)).toEqual({
          status: 400,
          code: 'DOMAIN_LIMIT_REACHED',
          message: `The target user's plan allows ${domainLimit} custom domains and all of them are in use`,
        });
        expect(await refusal(carol)).toEqual({
          status: 400,
          code: 'CUSTOM_DOMAINS_NOT_IN_PLAN',
          message: "The target user's plan does not include custom domains",
        });

        expect(String((await Domain.findById(domain._id))?.userId)).toBe(id(alice));
        expect(await AuditLog.countDocuments()).toBe(0);
      });

      it('takes the role from the database: a demoted or banned admin is refused by the service', async () => {
        const domain = await seedDomain(alice);
        for (const change of [{ role: 'user' }, { role: 'admin', isBanned: true }]) {
          await admin.updateOne(change);
          await expect(
            domainService.transferDomainAsAdmin(id(admin), id(domain), id(bob))
          ).rejects.toMatchObject({ statusCode: 403 });
        }
      });

      it('answers 400 or 404 for unusable input', async () => {
        const domain = await seedDomain(alice);
        expect((await transfer(domain, admin, undefined)).status).toBe(400);
        expect((await transfer(domain, admin, { $ne: null })).status).toBe(400);
        expect((await transfer(domain, admin, String(new Types.ObjectId()))).status).toBe(404);
        await domain.deleteOne();
        expect((await transfer(domain, admin, id(bob))).status).toBe(404);
      });
    });

    it('limits the checks that contact the domain, together and per user', async () => {
      const domain = await seedDomain(alice);
      const bobs = await seedDomain(bob, { domain: 'bob.example.com', verificationToken: 'b' });
      jest.spyOn(domainService, 'validateSSLCertificate').mockResolvedValue({ valid: false });
      jest.spyOn(domainService, 'getSSLCertificateInfo').mockResolvedValue({} as never);
      const calls = [
        (d: IDomainDocument) => request(app).get(`/${id(d)}/status`),
        (d: IDomainDocument) => request(app).post(`/${id(d)}/ssl/validate`),
        (d: IDomainDocument) => request(app).get(`/${id(d)}/ssl/info`),
      ];
      const statuses: number[] = [];
      for (let i = 0; i < 21; i++) {
        statuses.push((await calls[i % 3](domain).set('Authorization', auth(alice))).status);
      }
      expect(statuses).toEqual([...Array(20).fill(200), 429]);
      const refused = await calls[0](domain).set('Authorization', auth(alice));
      expect(refused.body.error.code).toBe('DOMAIN_CHECK_LIMIT_EXCEEDED');
      for (const call of calls) {
        expect((await call(bobs).set('Authorization', auth(bob))).status).toBe(200);
      }
    });
  });

  it("domain analytics cover only the domain owner's links", async () => {
    // Anyone on a paid plan can add an unverified hostname, including one others use
    const domain = await seedDomain(alice);
    for (const [user, slug] of [[alice, 'mine'], [carol, 'theirs']] as const) {
      const link = await seedLink(user._id as Types.ObjectId, { slug, domain: HOST });
      await Analytics.create({ linkId: link._id, userId: user._id, ip: '8.8.8.8', device: { type: 'desktop' } });
    }
    const result = await domainService.getDomainAnalytics(id(domain), id(alice));
    expect(result.topLinks.map((l) => l.slug)).toEqual(['mine']);
    expect(result.totalClicks).toBe(1);
  });

  it('getExpiringDomains narrows to one user when given an id', async () => {
    const expiring = { sslEnabled: true, sslCertificate: { expiresAt: new Date(Date.now() + HOUR), autoRenew: true } };
    await seedDomain(alice, expiring);
    await seedDomain(bob, { ...expiring, domain: 'bob.example.com', verificationToken: 'b' });
    const names = async (...args: Parameters<typeof domainService.getExpiringDomains>) =>
      (await domainService.getExpiringDomains(...args)).map((d) => d.domain).sort();
    expect(await names(30)).toEqual(['bob.example.com', HOST]);
    expect(await names(30, id(alice))).toEqual([HOST]);
    // An empty id must not widen the result to everyone
    await expect(domainService.getExpiringDomains(30, '')).rejects.toThrow();
  });

  describe('outbound checks cannot reach internal addresses', () => {
    const FORBIDDEN_HOSTS = [
      'localhost', '127.0.0.10', '169.254.169.254', '::1', 'intranet', 'metadata.google.internal',
      'printer.local', 'router.lan', 'a.localhost', 'x.home.arpa', '0x7f.0x01', 'user@example.com', 'example.com:8080',
    ];
    const FORBIDDEN_ADDRESSES = [
      '127.0.0.1', '0.0.0.0', '10.0.0.5', '172.16.3.4', '172.31.255.255', '192.168.1.1', '169.254.169.254',
      '100.64.0.1', '100.100.100.200', '168.63.129.16', '198.18.0.1', '224.0.0.1', '255.255.255.255',
      '::1', '::', 'fe80::1', 'fd00:ec2::254', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1',
      '2002:7f00:1::', '2001:db8::1',
    ];

    /** Replaces tls.connect by one that resolves like Node does, and records where it would connect. */
    const fakeTls = () => {
      const connectedTo: string[] = [];
      const spy = jest.spyOn(tls, 'connect').mockImplementation(((options: any) => {
        const handlers: Record<string, (error: Error) => void> = {};
        const socket = {
          on: (event: string, handler: (error: Error) => void) => ((handlers[event] = handler), socket),
          setTimeout: () => socket,
          destroy: () => socket,
        };
        const lookup = options.lookup ?? nodeDns.lookup;
        setImmediate(() =>
          lookup(options.host, { all: true }, (error: Error | null, all: Array<{ address: string }>) => {
            if (!error) connectedTo.push(...all.map((a) => a.address));
            handlers.error?.(error ?? new Error('ECONNREFUSED'));
          })
        );
        return socket;
      }) as never);
      return { connectedTo, spy };
    };

    it.each(FORBIDDEN_HOSTS)('never connects to the host %s', async (host) => {
      const { spy } = fakeTls();
      resolveTo(PUBLIC_IP);
      expect((await domainService.validateSSLCertificate(host)).valid).toBe(false);
      await expect(domainService.getSSLCertificateInfo(host)).rejects.toMatchObject({ statusCode: 400 });
      expect(spy).not.toHaveBeenCalled();
      await expect(domainService.addDomain(id(alice), { domain: host })).rejects.toMatchObject({ statusCode: 400 });
      expect(await Domain.countDocuments()).toBe(0);
    });

    it.each(FORBIDDEN_ADDRESSES)('never opens a TLS connection to %s', async (address) => {
      const { connectedTo } = fakeTls();
      resolveTo(address);
      const result = await domainService.validateSSLCertificate(HOST);
      expect(connectedTo).toEqual([]);
      expect(result.valid).toBe(false);
      expect(JSON.stringify(result)).not.toMatch(/refused|public|address/i);
      await expect(domainService.getSSLCertificateInfo(HOST)).rejects.toMatchObject({ statusCode: 400 });
      expect(connectedTo).toEqual([]);
    });

    it('refuses a host if any of its addresses is internal, and allows public ones', async () => {
      const { connectedTo } = fakeTls();
      resolveTo(PUBLIC_IP, '10.0.0.5');
      await domainService.validateSSLCertificate(HOST);
      expect(connectedTo).toEqual([]);
      resolveTo(PUBLIC_IP, '2606:2800:21f:cb07:6820:80da:af6b:8b2c');
      await domainService.validateSSLCertificate(HOST);
      expect(connectedTo).toHaveLength(2);
    });

    it('is enforced by the real TLS client', async () => {
      resolveTo('127.0.0.1');
      const realConnect = tls.connect;
      const sockets: tls.TLSSocket[] = [];
      jest.spyOn(tls, 'connect').mockImplementation(((...args: Parameters<typeof tls.connect>) => {
        sockets.push(realConnect(...args));
        return sockets[0];
      }) as never);
      expect((await domainService.validateSSLCertificate(HOST)).valid).toBe(false);
      expect(sockets[0].errored?.message).toMatch(/non-public address/);
    });

    it('answers alike for blocked, refused, reset, unresolvable and silent hosts', async () => {
      const outcomes = [
        new Error('URL points to a non-public address'),
        new Error('connect ECONNREFUSED 93.184.215.14:443'),
        new Error('read ECONNRESET'),
        new Error('getaddrinfo ENOTFOUND shop.example.com'),
        'timeout' as const,
      ];
      const results: unknown[] = [];
      for (const outcome of outcomes) {
        jest.spyOn(tls, 'connect').mockImplementation(((options: tls.ConnectionOptions) => {
          expect(options.servername).toBe(HOST);
          const socket = {
            on: (event: string, handler: (error: Error) => void) => {
              if (event === 'error' && outcome !== 'timeout') setImmediate(() => handler(outcome));
              return socket;
            },
            setTimeout: (ms: number, handler: () => void) => {
              expect(ms).toBeLessThanOrEqual(5000);
              if (outcome === 'timeout') setImmediate(handler);
              return socket;
            },
            destroy: () => socket,
          };
          return socket;
        }) as never);
        results.push([
          await domainService.validateSSLCertificate(HOST),
          await domainService.getSSLCertificateInfo(HOST).catch((e: Error) => e.message),
        ]);
      }
      expect(new Set(results.map((r) => JSON.stringify(r))).size).toBe(1);
      expect(JSON.stringify(results[0])).not.toMatch(/ECONN|ENOTFOUND|timed out|443/);
    });

    it('is enforced by the real HTTP client, which follows no redirects and uses no proxy', async () => {
      const domain = await seedDomain(alice, { verificationMethod: 'http' });
      const realGet = axios.get.bind(axios);
      const get = jest.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: TOKEN });
      await domainService.verifyDomain(id(domain), id(alice));

      const requestConfig = get.mock.calls[0][1] as AxiosRequestConfig;
      expect(requestConfig).toMatchObject({ maxRedirects: 0, proxy: false });
      expect(requestConfig.signal).toBeInstanceOf(AbortSignal);
      expect(requestConfig.maxContentLength).toBeLessThanOrEqual(64 * 1024);
      expect(requestConfig.httpAgent).toBeInstanceOf(http.Agent);
      resolveTo('127.0.0.1');
      await expect(realGet(`http://${HOST}/`, requestConfig)).rejects.toThrow(/non-public address/);
    });

    it('does not verify a stored internal hostname', async () => {
      const domain = await seedDomain(alice, { domain: 'db.corp.internal', verificationMethod: 'http' });
      const get = jest.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: TOKEN });
      await expect(domainService.verifyDomain(id(domain), id(alice))).rejects.toMatchObject({ statusCode: 400 });
      expect(get).not.toHaveBeenCalled();
    });

    it('does not report internal addresses found in DNS', async () => {
      const domain = await seedDomain(alice, {
        dnsRecords: [{ type: 'A', name: HOST, value: PUBLIC_IP, verified: false }],
      });
      jest.spyOn(dns, 'resolve4').mockResolvedValue(['10.1.2.3', PUBLIC_IP] as never);
      const { verificationResults } = await domainService.getDomainVerificationStatus(id(domain), id(alice));
      expect(verificationResults[0].verified).toBe(true);
      expect(verificationResults[0].actualValue).toContain(PUBLIC_IP);
      expect(verificationResults[0].actualValue).not.toContain('10.1.2.3');
    });

    it('gives up on a resolver that does not answer', async () => {
      const domain = await seedDomain(alice);
      jest.spyOn(dns, 'resolveTxt').mockReturnValue(new Promise(() => undefined));
      const startedAt = Date.now();
      await expect(domainService.verifyDomain(id(domain), id(alice))).rejects.toMatchObject({ statusCode: 400 });
      expect(Date.now() - startedAt).toBeLessThan(7000);
    }, 10000);
  });
});
