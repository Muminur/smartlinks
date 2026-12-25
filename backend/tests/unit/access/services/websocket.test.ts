import http from 'http';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { Types } from 'mongoose';
import { config } from '../../../../src/config/env';
import Link from '../../../../src/models/link.model';
import User, { IUserDocument } from '../../../../src/models/user.model';
import { ClickEventData, disconnectUser, websocketService } from '../../../../src/services/websocket.service';
import { clearDatabase, seedAdmin, seedLink, seedUser } from '../../../helpers/db.helper';
import { HandshakeOptions, PollingClient } from '../socketClient';

const tokenFor = (user: IUserDocument, options: jwt.SignOptions = { expiresIn: '15m' }) =>
  jwt.sign({ id: String(user._id), email: user.email, role: user.role }, config.JWT_SECRET, options);

const click = (linkId: string, userId: string): ClickEventData => ({
  linkId,
  userId,
  slug: 'some-slug',
  timestamp: new Date(),
  location: { country: 'US', countryCode: 'US', region: 'CA', city: 'Fresno' },
  device: { type: 'mobile', brand: 'Apple', model: 'iPhone' },
  os: { name: 'iOS', version: '17' },
  browser: { name: 'Safari', version: '17' },
  referrer: { url: 'https://ref.example.com/private?q=1', domain: 'ref.example.com', type: 'other' },
});

describe('websocket access control', () => {
  let server: http.Server;
  let clients: PollingClient[];
  let alice: IUserDocument;
  let bob: IUserDocument;
  let admin: IUserDocument;
  let aliceLink: string;
  let ownerlessLink: string;

  const listen = async () => {
    server = http.createServer();
    websocketService.initialize(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  };
  const open = async (options?: HandshakeOptions) => {
    const client = await PollingClient.open(server, options);
    clients.push(client);
    return client;
  };
  const openAs = (user: IUserDocument) => open({ auth: { token: tokenFor(user) } });

  beforeEach(async () => {
    await clearDatabase();
    clients = [];
    [alice, bob, admin] = await Promise.all([seedUser(), seedUser(), seedAdmin()]);
    aliceLink = String((await seedLink(alice._id as Types.ObjectId))._id);
    ownerlessLink = String((await seedLink(alice._id as Types.ObjectId, { userId: undefined }))._id);
    await listen();
  });

  afterEach(async () => {
    await websocketService.close();
    server.closeAllConnections();
  });

  describe('handshake', () => {
    it.each<[string, () => HandshakeOptions]>([
      ['no token', () => ({})],
      ['a null token', () => ({ auth: { token: null } })],
      ['a non-string token', () => ({ auth: { token: { $ne: null } } })],
      ['a malformed token', () => ({ auth: { token: 'nonsense' } })],
      ['an expired token', () => ({ auth: { token: tokenFor(alice, { expiresIn: -10 }) } })],
      ['a token in the URL, which ends up in access logs', () => ({ query: `&token=${tokenFor(alice)}` })],
      [
        'a token signed with another key',
        () => ({ auth: { token: jwt.sign({ id: String(alice._id) }, 'another-key') } }),
      ],
    ])('refuses %s', async (_label, options) => {
      const client = await open(options());
      expect(client.connected).toBe(false);
      expect(client.connectError?.data?.code).toBe('UNAUTHORIZED');
    });

    it('refuses banned and deleted users', async () => {
      const token = tokenFor(alice);
      await alice.updateOne({ isBanned: true });
      expect((await open({ auth: { token } })).connectError?.data?.code).toBe('UNAUTHORIZED');
      await alice.deleteOne();
      expect((await open({ auth: { token } })).connectError?.data?.code).toBe('UNAUTHORIZED');
    });

    it('accepts a token from the auth payload or the Authorization header', async () => {
      const viaAuth = await openAs(alice);
      const viaHeader = await open({ headers: { authorization: `Bearer ${tokenFor(alice)}` } });
      for (const client of [viaAuth, viaHeader]) {
        await client.sync();
        expect(client.received('connected')).toEqual([expect.objectContaining({ authenticated: true })]);
      }
    });
  });

  describe('click streams', () => {
    it('sends a click only to the owner and to admins', async () => {
      const [owner, stranger, adminClient] = await Promise.all([openAs(alice), openAs(bob), openAs(admin)]);
      await Promise.all([owner, stranger, adminClient].map((c) => c.emit('subscribe:user-analytics')));
      await Promise.all([owner, stranger, adminClient].map((c) => c.sync()));

      websocketService.emitClickEvent(click(aliceLink, String(alice._id)));
      await Promise.all([owner, stranger, adminClient].map((c) => c.sync()));

      expect(owner.received('newClick')).toHaveLength(1);
      expect(owner.received('globalClick')).toHaveLength(0);
      expect(stranger.received('newClick')).toHaveLength(0);
      expect(stranger.received('globalClick')).toHaveLength(0);
      expect(adminClient.received('globalClick')).toHaveLength(1);
    });

    it('trusts the role in the database, not the one in the token', async () => {
      const token = tokenFor(admin);
      await admin.updateOne({ role: 'user' });
      const demoted = await open({ auth: { token } });
      websocketService.emitClickEvent(click(aliceLink, String(alice._id)));
      await demoted.sync();
      expect(demoted.received('globalClick')).toHaveLength(0);
    });

    it('lets owners and admins subscribe to a link', async () => {
      for (const user of [alice, admin]) {
        const client = await openAs(user);
        await client.emit('subscribe:link', aliceLink);
        await client.sync();
        expect(client.received('subscribed')).toEqual([
          { linkId: aliceLink, roomName: `link:${aliceLink}` },
        ]);
      }
      expect(websocketService.getLinkSubscriberCount(aliceLink)).toBe(2);
    });

    it('delivers a click once to an owner in both the link and the user room', async () => {
      const client = await openAs(alice);
      await client.emit('subscribe:user-analytics');
      await client.emit('subscribe:link', aliceLink);
      await client.sync();
      websocketService.emitClickEvent(click(aliceLink, String(alice._id)));
      await client.sync();
      expect(client.received('newClick')).toHaveLength(1);
    });

    it("refuses someone else's, an ownerless and a missing link alike", async () => {
      const client = await openAs(bob);
      const missing = String(new Types.ObjectId());
      for (const linkId of [aliceLink, ownerlessLink, missing]) {
        await client.emit('subscribe:link', linkId);
      }
      await client.sync();

      expect(client.received('subscribed')).toHaveLength(0);
      const errors = client.received('error');
      expect(errors.map((e) => e.linkId).sort()).toEqual([aliceLink, ownerlessLink, missing].sort());
      expect(new Set(errors.map((e) => `${e.code} ${e.message}`)).size).toBe(1);
      expect(errors[0].code).toBe('LINK_ACCESS_DENIED');

      websocketService.emitClickEvent(click(aliceLink, String(alice._id)));
      websocketService.emitClickEvent(click(ownerlessLink, ''));
      await client.sync();
      expect(client.received('newClick')).toHaveLength(0);
    });

    it('lets an admin watch an ownerless link', async () => {
      const client = await openAs(admin);
      await client.emit('subscribe:link', ownerlessLink);
      await client.sync();
      expect(client.received('subscribed')).toHaveLength(1);
    });

    it.each([['nope'], ['twelve-chars'], [123], [null], [{ $ne: null }], [['a']], [undefined]])(
      'rejects the link id %p without a query',
      async (linkId) => {
        const findById = jest.spyOn(Link, 'findById');
        const client = await openAs(admin);
        await client.emit('subscribe:link', linkId);
        await client.emit('unsubscribe:link', linkId);
        await client.sync();
        expect(client.received('subscribed')).toHaveLength(0);
        expect(client.received('error')).toEqual([expect.objectContaining({ code: 'INVALID_LINK_ID' })]);
        expect(findById).not.toHaveBeenCalled();
      }
    );

    it('honours an unsubscribe that overtakes the ownership check', async () => {
      const client = await openAs(alice);
      await client.emit('subscribe:link', aliceLink);
      await client.emit('unsubscribe:link', aliceLink);
      await client.sync();
      expect(websocketService.getLinkSubscriberCount(aliceLink)).toBe(0);
      websocketService.emitClickEvent(click(aliceLink, String(alice._id)));
      await client.sync();
      expect(client.received('newClick')).toHaveLength(0);
    });

    it('sends neither the visitor IP nor the full referrer URL', async () => {
      const client = await openAs(admin);
      await client.sync();
      websocketService.emitClickEvent({
        ...click(aliceLink, String(alice._id)),
        ip: '203.0.113.9',
        userAgent: 'Mozilla/5.0 (secret)',
      } as ClickEventData);
      await client.sync();
      const [payload] = client.received('globalClick');
      expect(Object.keys(payload).sort()).toEqual(
        ['id', 'linkId', 'slug', 'timestamp', 'country', 'countryCode', 'city', 'device', 'browser', 'os', 'referrer', 'referrerType'].sort()
      );
      expect(JSON.stringify(payload)).not.toMatch(/203\.0\.113\.9|Mozilla|private\?q/);
    });
  });

  describe('limits', () => {
    it('caps subscriptions per socket and frees a slot on unsubscribe', async () => {
      const client = await openAs(alice);
      const ids = await Promise.all(
        Array.from({ length: 51 }, async (_, i) =>
          String((await seedLink(alice._id as Types.ObjectId, { slug: `cap-${i}` }))._id)
        )
      );
      for (const id of ids) await client.emit('subscribe:link', id);
      await client.sync();
      expect(client.received('subscribed')).toHaveLength(50);
      expect(client.received('error')).toEqual([
        expect.objectContaining({ code: 'SUBSCRIPTION_LIMIT', linkId: ids[50] }),
      ]);

      await client.emit('unsubscribe:link', ids[0]);
      await client.emit('subscribe:link', ids[50]);
      await client.sync();
      expect(client.received('subscribed')).toHaveLength(51);
    });

    it('caps connections per user, and frees the slot when one closes', async () => {
      const open10 = await Promise.all(Array.from({ length: 10 }, () => openAs(alice)));
      expect(open10.every((c) => c.connected)).toBe(true);
      const refused = await openAs(alice);
      expect(refused.connectError?.data?.code).toBe('CONNECTION_LIMIT');
      expect((await openAs(bob)).connected).toBe(true);

      await open10[0].disconnect();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect((await openAs(alice)).connected).toBe(true);
    });

    it('caps connections per client address, as reported by the one trusted proxy', async () => {
      const users = await Promise.all(Array.from({ length: 11 }, () => seedUser()));
      const from = (user: IUserDocument, forwarded: string) =>
        open({ auth: { token: tokenFor(user) }, headers: { 'x-forwarded-for': forwarded } });
      for (const user of users.slice(0, 10)) {
        // The first entry is whatever the client claims; only the last is the proxy's
        await Promise.all(Array.from({ length: 10 }, (_, i) => from(user, `10.0.0.${i}, 198.51.100.7`)));
      }
      expect((await from(users[10], '1.1.1.1, 198.51.100.7')).connectError?.data?.code).toBe('CONNECTION_LIMIT');
      expect((await from(users[10], '198.51.100.8')).connected).toBe(true);
    });
  });

  describe('TRUST_PROXY', () => {
    afterEach(() => {
      delete process.env.TRUST_PROXY;
    });

    it('counts the address reported by the outermost of several trusted proxies', async () => {
      process.env.TRUST_PROXY = '2';
      await websocketService.close();
      await listen();
      const users = await Promise.all(Array.from({ length: 11 }, () => seedUser()));
      // <claimed by the client>, <client, from proxy 1>, <proxy 1, from proxy 2>
      const from = (user: IUserDocument, claimed: string, client = '198.51.100.7') =>
        open({ auth: { token: tokenFor(user) }, headers: { 'x-forwarded-for': `${claimed}, ${client}, 10.0.0.1` } });
      for (const [n, user] of users.slice(0, 10).entries()) {
        await Promise.all(Array.from({ length: 10 }, (_, i) => from(user, `192.0.${n}.${i}`)));
      }
      expect((await from(users[10], '192.0.2.250')).connectError?.data?.code).toBe('CONNECTION_LIMIT');
      expect((await from(users[10], '192.0.2.250', '198.51.100.8')).connected).toBe(true);
    });

    it('ignores X-Forwarded-For when no proxy is trusted', async () => {
      process.env.TRUST_PROXY = 'false';
      await websocketService.close();
      await listen();
      const users = await Promise.all(Array.from({ length: 11 }, () => seedUser()));
      const from = (user: IUserDocument, forwarded: string) =>
        open({ auth: { token: tokenFor(user) }, headers: { 'x-forwarded-for': forwarded } });
      for (const [n, user] of users.slice(0, 10).entries()) {
        await Promise.all(Array.from({ length: 10 }, (_, i) => from(user, `198.51.${n}.${i}`)));
      }
      expect((await from(users[10], '192.0.2.200')).connectError?.data?.code).toBe('CONNECTION_LIMIT');
    });
  });

  describe('session end', () => {
    const errorCodes = (client: PollingClient) => client.received('error').map((e) => e.code);

    it('closes the connection when the access token expires, saying why', async () => {
      const client = await open({ auth: { token: tokenFor(alice, { expiresIn: 2 }) } });
      await client.emit('subscribe:link', aliceLink);
      await client.sync();
      expect(client.closed).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 2100));
      expect(client.closed).toBe(true);
      expect(errorCodes(client)).toEqual(['TOKEN_EXPIRED']);
      // A closed transport, not a namespace disconnect: socket.io-client reconnects by itself
      expect(client.closedBy).toBe('transport');
      expect(websocketService.getLinkSubscriberCount(aliceLink)).toBe(0);
      expect(websocketService.getAuthenticatedUserCount()).toBe(0);
    });

    it('does not close connections whose token outlives the longest possible timer', async () => {
      const client = await open({ auth: { token: tokenFor(alice, { expiresIn: '60d' }) } });
      await client.sync();
      expect(client.closed).toBe(false);
    });

    const openSession = (user: IUserDocument, sid: string) =>
      open({ auth: { token: jwt.sign({ id: String(user._id), sid }, config.JWT_SECRET, { expiresIn: '15m' }) } });
    const saveSessions = (user: IUserDocument, ...sids: string[]) =>
      User.updateOne(
        { _id: user._id },
        { sessions: sids.map((sid) => ({ sid, tokenHash: 'x', lastUsedAt: new Date() })) }
      );

    it('refuses a token whose session has ended, and accepts a current one', async () => {
      await saveSessions(alice, 'phone');
      expect((await openSession(alice, 'laptop')).connectError?.data?.code).toBe('UNAUTHORIZED');
      expect((await openSession(alice, 'phone')).connected).toBe(true);
    });

    it('disconnectUser can end one session only, or all when no session is named', async () => {
      await saveSessions(alice, 'phone', 'laptop');
      const [phone, laptop, legacy] = await Promise.all([
        openSession(alice, 'phone'),
        openSession(alice, 'laptop'),
        openAs(alice),
      ]);
      await Promise.all([phone, laptop, legacy].map((c) => c.sync()));

      disconnectUser(String(alice._id), { sid: 'phone' });
      await phone.waitFor(() => phone.closed);
      expect(errorCodes(phone)).toEqual(['SESSION_ENDED']);
      await Promise.all([laptop.sync(), legacy.sync()]);
      expect([laptop.closed, legacy.closed]).toEqual([false, false]);

      disconnectUser(String(alice._id), { sid: undefined });
      await laptop.waitFor(() => laptop.closed && legacy.closed);
    });

    it('disconnectUser closes every connection of that user only', async () => {
      const [first, second, other] = await Promise.all([openAs(alice), openAs(alice), openAs(bob)]);
      await Promise.all([first, second, other].map((c) => c.sync()));
      disconnectUser(String(alice._id), { reason: 'Account suspended' });
      await first.waitFor(() => first.closed && second.closed);
      for (const client of [first, second]) {
        expect(client.received('error')).toEqual([{ code: 'SESSION_ENDED', message: 'Account suspended' }]);
      }
      await other.sync();
      expect(other.closed).toBe(false);
      disconnectUser(String(new Types.ObjectId()));
    });

    it('stops deliveries at once, even to a client that never reads', async () => {
      const client = await openAs(admin);
      await client.sync();
      disconnectUser(String(admin._id));
      websocketService.emitClickEvent(click(aliceLink, String(alice._id)));
      await client.waitFor(() => client.closed);
      expect(client.received('globalClick')).toHaveLength(0);
    });

    it('disconnectUser is safe before initialize and after close', async () => {
      await websocketService.close();
      expect(() => disconnectUser(String(alice._id))).not.toThrow();
    });
  });

  describe('CORS', () => {
    const original = config.CORS_ORIGIN;
    const originalFrontend = config.FRONTEND_URL;
    afterEach(() => {
      config.CORS_ORIGIN = original;
      config.FRONTEND_URL = originalFrontend;
    });

    const allowedOrigin = async (origin: string) => {
      await websocketService.close();
      await listen();
      const res = await request(server).get('/socket.io/?EIO=4&transport=polling').set('Origin', origin);
      return res.headers['access-control-allow-origin'];
    };

    it('allows the listed origins only, tolerating spaces', async () => {
      config.CORS_ORIGIN = 'https://a.example.com, https://b.example.com';
      expect(await allowedOrigin('https://b.example.com')).toBe('https://b.example.com');
      expect(await allowedOrigin('https://evil.example.com')).toBeUndefined();
    });

    it('accepts a configured origin with a trailing slash, like the HTTP API', async () => {
      config.CORS_ORIGIN = 'https://a.example.com/';
      expect(await allowedOrigin('https://a.example.com')).toBe('https://a.example.com');
    });

    it('never honours a wildcard, since credentials are enabled', async () => {
      config.CORS_ORIGIN = undefined;
      config.FRONTEND_URL = '*';
      expect(await allowedOrigin('https://evil.example.com')).toBeUndefined();
    });
  });
});
