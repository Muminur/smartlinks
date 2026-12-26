import net, { AddressInfo } from 'net';
import tls from 'tls';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { config } from '../../../../src/config/env';
import Domain, { IDomain, IDomainDocument } from '../../../../src/models/domain.model';
import { IUserDocument } from '../../../../src/models/user.model';
import { errorHandler } from '../../../../src/middleware/errorMiddleware';
import domainRoutes from '../../../../src/routes/domain.routes';
import { domainService } from '../../../../src/services/domain.service';
import { guardedLookup } from '../../../../src/utils/safeHttp';
import { CertificateOptions, TestCertificate, createCertificate } from '../../../helpers/certificates.helper';
import { clearDatabase, seedUser } from '../../../helpers/db.helper';

const HOST = 'shop.example.com';
const UNREACHABLE = 'Could not establish a secure connection to the domain';
const DAY_MS = 24 * 60 * 60 * 1000;

const id = (doc: { _id?: unknown }) => String(doc._id);

/**
 * The certificates of this file are judged by the real TLS client, over a real
 * connection to a local TLS server. Only two things differ from production: whatever
 * the hostname, the connection ends at that server, and the authority that is trusted
 * is one made for the test.
 */
describe('the certificate of a custom domain', () => {
  const authority = createCertificate({ commonName: 'Trusted Test Root', authority: true });
  const stranger = createCertificate({ commonName: 'Unknown Test Root', authority: true });
  const intermediate = createCertificate({
    commonName: 'Trusted Test Intermediate',
    issuer: authority,
    authority: true,
  });

  /** A certificate for the domain from the trusted authority, unless told otherwise */
  const issue = (options: Partial<CertificateOptions> = {}): TestCertificate =>
    createCertificate({ commonName: HOST, names: [HOST], issuer: authority, ...options });

  const PAST = { validFromDays: -60, validToDays: -2 };
  const OTHER_NAMES = { commonName: 'operator.example.net', names: ['operator.example.net', 'www.operator.example.net'] };

  let server: tls.Server;
  const open = new Set<net.Socket>();
  /** What the service asked the TLS client for */
  let connections: tls.ConnectionOptions[];
  let reachable: boolean;

  /** Makes the server answer with this certificate, followed by the others it sends along */
  const present = (certificate: TestCertificate, ...chain: TestCertificate[]): void =>
    server.setSecureContext({
      key: certificate.keyPem,
      cert: [certificate, ...chain].map(({ pem }) => pem).join(''),
    });

  beforeAll(async () => {
    const first = issue();
    server = tls.createServer({ key: first.keyPem, cert: first.pem });
    // Clients leave as soon as they have read the certificate
    server.on('connection', (socket: net.Socket) => {
      open.add(socket);
      socket.on('error', () => undefined);
      socket.on('close', () => open.delete(socket));
    });
    server.on('secureConnection', (socket) => socket.on('error', () => undefined));
    server.on('tlsClientError', () => undefined);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });

  afterAll(async () => {
    for (const socket of open) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    connections = [];
    reachable = true;
    const { port } = server.address() as AddressInfo;
    const realConnect = tls.connect.bind(tls) as (
      options: tls.ConnectionOptions,
      listener?: () => void
    ) => tls.TLSSocket;
    jest.spyOn(tls, 'connect').mockImplementation(((
      options: tls.ConnectionOptions,
      listener?: () => void
    ) => {
      connections.push(options);
      return realConnect(
        // Port 1 refuses connections
        { ...options, host: '127.0.0.1', port: reachable ? port : 1, lookup: undefined, ca: [authority.pem] },
        listener
      );
    }) as never);
    jest.spyOn(tls, 'getCACertificates').mockReturnValue([authority.pem]);
  });

  const check = (host = HOST) => domainService.validateSSLCertificate(host);

  describe('is valid for the domain only when all three hold', () => {
    it('within its dates, listing the hostname, from a trusted authority', async () => {
      const certificate = issue({ names: [HOST, `www.${HOST}`] });
      present(certificate);

      const result = await check();

      expect(result).toMatchObject({
        valid: true,
        checks: { withinDates: true, matchesHostname: true, trusted: true },
        expired: false,
        selfSigned: false,
        subject: HOST,
        names: [HOST, `www.${HOST}`],
      });
      expect(result.issuer).toContain('Trusted Test Root');
      expect(result.message).toMatch(/^The certificate is valid for shop\.example\.com until \d{4}-\d{2}-\d{2}\.$/);
      expect(result.error).toBeUndefined();
      expect(result.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 29 * DAY_MS);
      expect(result.validFrom!.getTime()).toBeLessThan(Date.now());
    });

    it('with the certificates between it and the authority, when the server sends them', async () => {
      const certificate = issue({ issuer: intermediate });
      present(certificate, intermediate);
      expect(await check()).toMatchObject({
        valid: true,
        checks: { withinDates: true, matchesHostname: true, trusted: true },
      });

      present(certificate);
      const alone = await check();
      expect(alone).toMatchObject({
        valid: false,
        checks: { withinDates: true, matchesHostname: true, trusted: false },
        selfSigned: false,
      });
      expect(alone.message).toMatch(/intermediate certificates/);
    });

    type Checks = { withinDates: boolean; matchesHostname: boolean; trusted: boolean };
    const FAILING: Array<[string, () => TestCertificate[], Checks, RegExp[]]> = [
      [
        'the certificate of another site, as a server gives it for a name it does not know',
        () => [issue(OTHER_NAMES)],
        { withinDates: true, matchesHostname: false, trusted: true },
        [/does not list shop\.example\.com/, /operator\.example\.net, www\.operator\.example\.net/],
      ],
      [
        'a self-signed certificate',
        () => [createCertificate({ commonName: HOST, names: [HOST] })],
        { withinDates: true, matchesHostname: true, trusted: false },
        [/self-signed/],
      ],
      [
        'a certificate from an authority nobody trusts',
        () => [issue({ issuer: stranger }), stranger],
        { withinDates: true, matchesHostname: true, trusted: false },
        [/authority that browsers trust/],
      ],
      [
        'an expired certificate',
        () => [issue(PAST)],
        { withinDates: false, matchesHostname: true, trusted: true },
        [/expired on \d{4}-\d{2}-\d{2}/],
      ],
      [
        'a certificate that is not valid yet',
        () => [issue({ validFromDays: 2, validToDays: 30 })],
        { withinDates: false, matchesHostname: true, trusted: true },
        [/not valid before \d{4}-\d{2}-\d{2}/],
      ],
      [
        'an expired certificate behind its intermediate',
        () => [issue({ ...PAST, issuer: intermediate }), intermediate],
        { withinDates: false, matchesHostname: true, trusted: true },
        [/expired on/],
      ],
      [
        'an expired self-signed certificate',
        () => [createCertificate({ commonName: HOST, names: [HOST], ...PAST })],
        { withinDates: false, matchesHostname: true, trusted: false },
        [/expired on/, /self-signed/],
      ],
      [
        'an expired certificate of another site from an authority nobody trusts',
        () => [issue({ ...OTHER_NAMES, ...PAST, issuer: stranger }), stranger],
        { withinDates: false, matchesHostname: false, trusted: false },
        [/expired on/, /does not list shop\.example\.com/, /authority that browsers trust/],
      ],
      [
        'a certificate whose intermediate has expired',
        () => {
          const outdated = createCertificate({
            commonName: 'Outdated Test Intermediate',
            issuer: authority,
            authority: true,
            ...PAST,
          });
          return [issue({ issuer: outdated }), outdated];
        },
        { withinDates: true, matchesHostname: true, trusted: false },
        [/authority that browsers trust/],
      ],
    ];

    it.each(FAILING)('not %s', async (_what, certificates, checks, messages) => {
      const [certificate, ...chain] = certificates();
      present(certificate, ...chain);

      const result = await check();

      expect(result.valid).toBe(false);
      expect(result.checks).toEqual(checks);
      for (const message of messages) expect(result.message).toMatch(message);
      expect(result.expired).toBe(messages.some((message) => /expired/.test(message.source)));
      expect(result.issuer).toBeDefined();
      expect(result.expiresAt).toBeInstanceOf(Date);
    });

    it('not a certificate signed by one that is no authority, expired or not', async () => {
      // Issued to someone else by the trusted authority, and not allowed to sign
      const elsewhere = issue({ commonName: 'elsewhere.example.org', names: ['elsewhere.example.org'] });

      present(issue({ issuer: elsewhere }), elsewhere);
      expect(await check()).toMatchObject({
        valid: false,
        checks: { withinDates: true, matchesHostname: true, trusted: false },
      });

      // Now the TLS library speaks of the dates only
      present(issue({ issuer: elsewhere, ...PAST }), elsewhere);
      expect(await check()).toMatchObject({
        valid: false,
        checks: { withinDates: false, matchesHostname: true, trusted: false },
      });
    });

    it('judges names like browsers do, wildcards included', async () => {
      present(issue({ commonName: 'example.com', names: ['*.example.com'] }));

      expect(await check()).toMatchObject({ valid: true, names: ['*.example.com'] });
      for (const host of ['example.com', 'a.shop.example.com', 'shop.example.org']) {
        expect(await check(host)).toMatchObject({
          valid: false,
          checks: { withinDates: true, matchesHostname: false, trusted: true },
        });
      }
    });
  });

  describe('is read through the guard for outbound connections', () => {
    it('asks for the hostname on port 443, resolved by the guarded resolver', async () => {
      present(issue());
      await check();
      await domainService.getSSLCertificateInfo(HOST);

      expect(connections).toHaveLength(2);
      for (const options of connections) {
        expect(options).toMatchObject({ host: HOST, port: 443, servername: HOST });
        expect(options.lookup).toBe(guardedLookup);
        // Any certificate is read; whether it is a good one is decided afterwards
        expect(options.rejectUnauthorized).toBe(false);
        expect(options.ca).toBeUndefined();
      }
    });

    it.each(['localhost', '10.0.0.8', 'intranet.local', 'user@example.com'])(
      'does not connect to %s',
      async (host) => {
        expect(await check(host)).toEqual({ valid: false, error: UNREACHABLE, message: UNREACHABLE });
        expect(connections).toHaveLength(0);
      }
    );

    it('says only that no secure connection could be made when nothing answers', async () => {
      reachable = false;
      expect(await check()).toEqual({ valid: false, error: UNREACHABLE, message: UNREACHABLE });
      await expect(domainService.getSSLCertificateInfo(HOST)).rejects.toMatchObject({
        statusCode: 400,
        message: UNREACHABLE,
      });
    });
  });

  describe('over the API', () => {
    let alice: IUserDocument;
    let domain: IDomainDocument;

    const app = express().use(express.json()).use(domainRoutes).use(errorHandler);
    const call = (method: 'get' | 'post' | 'put', path: string, body?: object) => {
      const token = jwt.sign({ id: id(alice), email: alice.email, role: alice.role }, config.JWT_SECRET, {
        expiresIn: '15m',
      });
      return request(app)[method](`/${id(domain)}${path}`).set('Authorization', `Bearer ${token}`).send(body);
    };
    const validate = () => call('post', '/ssl/validate');
    const stored = async () => (await Domain.findById(domain._id).lean())!;
    const seedDomain = (overrides: Partial<IDomain> = {}): Promise<IDomainDocument> =>
      Domain.create({
        domain: HOST,
        userId: alice._id,
        verificationToken: 'token',
        isVerified: true,
        isActive: true,
        ...overrides,
      });
    /** As a check left the domain when it only looked at the dates of a certificate */
    const ON = {
      sslEnabled: true,
      sslCertificate: { issuer: 'Earlier (Authority)', expiresAt: new Date(Date.now() + 60 * DAY_MS), autoRenew: false },
    };

    beforeEach(async () => {
      await clearDatabase();
      alice = await seedUser({ plan: { type: 'business' } });
      domain = await seedDomain();
    });

    describe('POST /:id/ssl/validate', () => {
      it('switches SSL on for a certificate that is valid for the domain, and keeps its issuer and expiry', async () => {
        present(issue());

        const res = await validate();

        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({
          domain: HOST,
          sslEnabled: true,
          ssl: {
            valid: true,
            checks: { withinDates: true, matchesHostname: true, trusted: true },
            names: [HOST],
          },
        });
        const after = await stored();
        expect(after.sslEnabled).toBe(true);
        expect(after.sslCertificate?.issuer).toContain('Trusted Test Root');
        expect(after.sslCertificate?.expiresAt?.toISOString()).toBe(res.body.data.ssl.expiresAt);
      });

      it.each<[string, () => TestCertificate]>([
        ['does not list the domain', () => issue(OTHER_NAMES)],
        ['is self-signed', () => createCertificate({ commonName: HOST, names: [HOST] })],
        ['comes from an authority nobody trusts', () => issue({ issuer: stranger })],
        ['is not valid yet', () => issue({ validFromDays: 2, validToDays: 30 })],
      ])('leaves SSL off for a certificate that %s', async (_what, certificate) => {
        present(certificate());

        const res = await validate();

        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ sslEnabled: false, ssl: { valid: false } });
        expect(res.body.message).not.toMatch(/is valid/);
        const after = await stored();
        expect(after.sslEnabled).toBe(false);
        expect(after.sslCertificate?.expiresAt ?? null).toBeNull();
      });

      it.each<[string, () => TestCertificate]>([
        ['does not list the domain', () => issue(OTHER_NAMES)],
        ['is self-signed', () => createCertificate({ commonName: HOST, names: [HOST] })],
      ])('switches SSL off again, and forgets the earlier certificate, when the one that answers %s', async (_what, certificate) => {
        await domain.updateOne(ON);
        present(certificate());

        const res = await validate();

        expect(res.body.data).toMatchObject({ sslEnabled: false, ssl: { valid: false } });
        const after = await stored();
        expect(after.sslEnabled).toBe(false);
        expect(after.sslCertificate).toMatchObject({ issuer: null, expiresAt: null, autoRenew: false });
      });

      it('switches SSL off for an expired certificate, and keeps the day it expired', async () => {
        await domain.updateOne(ON);
        present(issue(PAST));

        const res = await validate();

        expect(res.body.data).toMatchObject({ sslEnabled: false, ssl: { valid: false, expired: true } });
        const after = await stored();
        expect(after.sslEnabled).toBe(false);
        expect(after.sslCertificate?.expiresAt?.getTime()).toBeLessThan(Date.now());
        expect(after.sslCertificate?.issuer).toContain('Trusted Test Root');
      });

      it.each<[string, () => TestCertificate]>([
        ['of another site', () => issue({ ...OTHER_NAMES, ...PAST })],
        ['that is self-signed', () => createCertificate({ commonName: HOST, names: [HOST], ...PAST })],
        ['from an authority nobody trusts', () => issue({ issuer: stranger, ...PAST })],
      ])(
        'does not keep an expired certificate %s as the certificate of the domain: renewing it would not help',
        async (_what, certificate) => {
          await domain.updateOne(ON);
          present(certificate());

          const res = await validate();

          expect(res.body.data).toMatchObject({ sslEnabled: false, ssl: { valid: false, expired: true } });
          const after = await stored();
          expect(after.sslEnabled).toBe(false);
          expect(after.sslCertificate).toMatchObject({ issuer: null, expiresAt: null, autoRenew: false });
        }
      );

      it('switches SSL off when nothing answers, and keeps what was known of the certificate', async () => {
        await domain.updateOne(ON);
        reachable = false;

        const res = await validate();

        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({
          domain: HOST,
          sslEnabled: false,
          ssl: { valid: false, error: UNREACHABLE, message: UNREACHABLE },
        });
        const after = await stored();
        expect(after.sslEnabled).toBe(false);
        expect(after.sslCertificate).toMatchObject({ issuer: 'Earlier (Authority)', autoRenew: false });
        expect(after.sslCertificate?.expiresAt?.getTime()).toBe(ON.sslCertificate.expiresAt.getTime());
      });

      it('switches SSL on again once the certificate is in order', async () => {
        present(issue(OTHER_NAMES));
        await validate();
        present(issue());
        await validate();
        expect((await stored()).sslEnabled).toBe(true);
      });
    });

    describe('PUT /:id', () => {
      it('switches SSL on only for a certificate that is valid for the domain at that moment', async () => {
        // An earlier check has left an expiry date on record
        await domain.updateOne({ 'sslCertificate.expiresAt': ON.sslCertificate.expiresAt });
        present(issue(OTHER_NAMES));

        const refused = await call('put', '', { sslEnabled: true });

        expect(refused.status).toBe(400);
        expect(refused.body.error.code).toBe('CERTIFICATE_NOT_VALID');
        expect(refused.body.error.message).toMatch(/does not list shop\.example\.com/);
        expect((await stored()).sslEnabled).toBe(false);

        present(issue());
        const accepted = await call('put', '', { sslEnabled: true });

        expect(accepted.status).toBe(200);
        expect(accepted.body.data.domain.sslEnabled).toBe(true);
        const after = await stored();
        expect(after.sslEnabled).toBe(true);
        expect(after.sslCertificate?.issuer).toContain('Trusted Test Root');
        expect(connections).toHaveLength(2);
      });

      it.each<[string, () => TestCertificate | null]>([
        ['is self-signed', () => createCertificate({ commonName: HOST, names: [HOST] })],
        ['has expired', () => issue(PAST)],
        ['cannot be read', () => null],
      ])('refuses to switch SSL on for a certificate that %s', async (_what, certificate) => {
        const answering = certificate();
        if (answering) present(answering);
        else reachable = false;

        const res = await call('put', '', { sslEnabled: true });

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('CERTIFICATE_NOT_VALID');
        expect((await stored()).sslEnabled).toBe(false);
      });

      it('switches SSL off without asking the domain', async () => {
        await domain.updateOne(ON);

        const res = await call('put', '', { sslEnabled: false });

        expect(res.status).toBe(200);
        expect((await stored()).sslEnabled).toBe(false);
        expect(connections).toHaveLength(0);
      });

      it('does not ask the domain for a request that changes nothing about SSL, or that is refused anyway', async () => {
        await domain.updateOne({ ...ON, isVerified: false, isActive: false });

        expect((await call('put', '', { sslEnabled: true })).status).toBe(200);
        expect((await call('put', '', { isActive: false })).status).toBe(200);
        await domain.updateOne({ sslEnabled: false });
        // Activating needs a verified domain
        expect((await call('put', '', { isActive: true, sslEnabled: true })).status).toBe(400);

        expect(connections).toHaveLength(0);
      });
    });

    describe('what the other answers say about a certificate', () => {
      it('GET /:id/ssl/info describes a certificate together with the three checks', async () => {
        present(issue(OTHER_NAMES));

        const res = await call('get', '/ssl/info');

        expect(res.status).toBe(200);
        expect(res.body.data.sslInfo).toMatchObject({
          subject: 'operator.example.net',
          alternativeNames: ['operator.example.net', 'www.operator.example.net'],
          valid: false,
          checks: { withinDates: true, matchesHostname: false, trusted: true },
        });

        present(issue());
        expect((await call('get', '/ssl/info')).body.data.sslInfo).toMatchObject({
          valid: true,
          checks: { withinDates: true, matchesHostname: true, trusted: true },
        });
        // Reading the certificate changes nothing about the domain
        expect((await stored()).sslEnabled).toBe(false);
      });

      it('do not call a certificate valid that nobody has checked', async () => {
        const expiration = await call('get', '/ssl/expiration');
        expect(expiration.body.data).toMatchObject({ hasSSL: false, expiring: false });
        expect(expiration.body.message).toMatch(/No SSL certificate/);

        const short = await call('get', '/expiration');
        expect(short.body.data).toMatchObject({ isExpiring: false, daysUntilExpiration: null });
        expect(short.body.message).toMatch(/No SSL certificate/);
        expect(short.body.message).not.toMatch(/valid/);
      });

      it('speak of the day a certificate on record expires, not of its being valid', async () => {
        await domain.updateOne(ON);

        const expiration = await call('get', '/ssl/expiration');
        expect(expiration.body.data).toMatchObject({ hasSSL: true, expiring: false, expired: false, daysUntilExpiration: 60 });
        expect(expiration.body.message).toBe('SSL certificate expires in 60 days');

        const short = await call('get', '/expiration');
        expect(short.body.data).toMatchObject({ isExpiring: false, isExpired: false, daysUntilExpiration: 60 });
        expect(short.body.message).toBe('Domain SSL certificate does not expire within 30 days');
      });

      it('say that a certificate has expired, however recently', async () => {
        const expiresAt = new Date(Date.now() - 60 * 60 * 1000);
        await domain.updateOne({ sslEnabled: false, 'sslCertificate.expiresAt': expiresAt });

        const expiration = await call('get', '/ssl/expiration');
        expect(expiration.body.data).toMatchObject({ hasSSL: true, expiring: true, expired: true });
        expect(expiration.body.message).toBe(`SSL certificate expired on ${expiresAt.toISOString().slice(0, 10)}`);

        const short = await call('get', '/expiration');
        expect(short.body.data).toMatchObject({ isExpiring: true, isExpired: true });
        expect(short.body.message).toBe('Domain SSL certificate has expired');
      });

      it('GET /expiring lists only domains whose SSL is on', async () => {
        const soon = new Date(Date.now() + 5 * DAY_MS);
        await domain.updateOne({ sslEnabled: true, 'sslCertificate.expiresAt': soon });
        await seedDomain({
          domain: 'off.example.com',
          verificationToken: 'other',
          sslEnabled: false,
          sslCertificate: { expiresAt: soon, autoRenew: true },
        });

        const token = jwt.sign({ id: id(alice), email: alice.email, role: alice.role }, config.JWT_SECRET);
        const res = await request(app).get('/expiring?days=30').set('Authorization', `Bearer ${token}`);

        expect(res.body.data.domains.map((d: { domain: string }) => d.domain)).toEqual([HOST]);
      });
    });
  });
});
