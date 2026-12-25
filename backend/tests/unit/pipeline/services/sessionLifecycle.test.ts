import http from 'http';
import express, { Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createHash } from 'crypto';
import User from '../../../../src/models/user.model';
import authRoutes from '../../../../src/routes/auth.routes';
import { config } from '../../../../src/config/env';
import { getRedisClient } from '../../../../src/config/redis';
import { authService } from '../../../../src/services/auth.service';
import { websocketService } from '../../../../src/services/websocket.service';
import { PollingClient } from '../../access/socketClient';
import { emailService } from '../../../../src/services/email.service';
import { extractUserId } from '../../../../src/middleware/auth.middleware';
import { errorHandler } from '../../../../src/middleware/errorMiddleware';

jest.mock('../../../../src/services/email.service', () => ({
  emailService: {
    sendVerificationEmail: jest.fn(),
    sendPasswordResetEmail: jest.fn(),
    sendWelcomeEmail: jest.fn(),
    sendPasswordChangedEmail: jest.fn(),
  },
}));

const cache = new Map<string, string>();
// Plain functions: jest's resetMocks must not strip them
const fakeRedis = {
  isReady: true,
  isOpen: true,
  get: async (key: string) => cache.get(key) ?? null,
  setEx: async (key: string, _ttl: number, value: string) => {
    cache.set(key, value);
    return 'OK';
  },
  del: async (keys: string | string[]) => [keys].flat().filter((key) => cache.delete(key)).length,
};

const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use(cookieParser());
app.get('/extract', extractUserId, (_req: Request, res: Response) => {
  res.json({});
});
app.use('/api/auth', authRoutes);
app.use(errorHandler);

const credentials = { email: 'user@example.com', password: 'Password123' };
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

interface Device {
  accessToken: string;
  refreshToken: string;
}

let ip = 0;
/** Every call comes from a new address, so the rate limits stay out of the way */
const send = (method: 'get' | 'post' | 'put', path: string) =>
  request(app)[method](path).set('X-Forwarded-For', `198.51.${Math.floor(++ip / 250)}.${ip % 250}`);

const cookieFrom = (response: request.Response): string => {
  const cookies = (response.headers['set-cookie'] ?? []) as unknown as string[];
  return cookies.find((cookie) => cookie.startsWith('refreshToken=')) ?? '';
};
const tokenFrom = (response: request.Response) => cookieFrom(response).split(';')[0].split('=')[1];

const login = async (): Promise<Device> => {
  const response = await send('post', '/api/auth/login').send(credentials).expect(200);
  return { accessToken: response.body.data.accessToken, refreshToken: tokenFrom(response) };
};
const refresh = (token: string) =>
  send('post', '/api/auth/refresh-token').set('Cookie', `refreshToken=${token}`);
const me = (token: string) =>
  send('get', '/api/auth/me').set('Authorization', `Bearer ${token}`);

const expectWorking = async (device: Device) => {
  await me(device.accessToken).expect(200);
  await refresh(device.refreshToken).expect(200);
};
const expectRevoked = async (device: Device) => {
  await me(device.accessToken).expect(401);
  await send('get', '/extract').set('Authorization', `Bearer ${device.accessToken}`).expect(401);
  await refresh(device.refreshToken).expect(401);
};

/** Move the clock. Only Date is faked: the database driver needs real timers. */
const advance = (ms: number) => {
  const now = Date.now() + ms;
  jest.spyOn(Date, 'now').mockReturnValue(now);
};

describe('session lifecycle', () => {
  let userId: string;

  beforeEach(async () => {
    cache.clear();
    (getRedisClient as jest.Mock).mockReturnValue(fakeRedis);
    await User.deleteMany({});
    const user = await User.create({ ...credentials, name: 'Some User' });
    userId = String(user._id);
  });

  it('keeps two devices logged in independently', async () => {
    const a = await login();
    advance(2000);
    const b = await login();
    await expectWorking(a);
    await expectWorking(b);
  });

  it('keeps at most ten sessions and evicts the least recently used', async () => {
    const devices: Device[] = [];
    for (let i = 0; i < 11; i++) {
      devices.push(await login());
      advance(1000);
    }
    await expectRevoked(devices[0]);
    await expectWorking(devices[1]);
    await expectWorking(devices[10]);
  });

  it('stores no refresh, reset or verification token in plaintext', async () => {
    const registered = await send('post', '/api/auth/register')
      .send({ email: 'new@example.com', password: 'Password123', name: 'New User' })
      .expect(201);
    await authService.forgotPassword('new@example.com');
    const verification = (emailService.sendVerificationEmail as jest.Mock).mock.calls[0][1];
    const reset = (emailService.sendPasswordResetEmail as jest.Mock).mock.calls[0][1];
    const rotated = await refresh(tokenFrom(registered)).expect(200);

    const stored = JSON.stringify(await User.collection.findOne({ email: 'new@example.com' }));
    for (const token of [verification, reset, tokenFrom(registered), tokenFrom(rotated)]) {
      expect(token).toBeTruthy();
      expect(stored).not.toContain(token);
      expect(stored).toContain(sha256(token));
    }
    // 256 random bits, and not from Math.random
    expect(verification).toMatch(/^[0-9a-f]{64}$/);
    expect(reset).toMatch(/^[0-9a-f]{64}$/);

    await send('get', `/api/auth/verify-email/${sha256(verification)}`).expect(400);
    await send('get', `/api/auth/verify-email/${verification}`).expect(200);
    await send('get', `/api/auth/verify-email/${verification}`).expect(400);
  });

  it('lets a reset token be used only once, even concurrently', async () => {
    await authService.forgotPassword(credentials.email);
    const token = (emailService.sendPasswordResetEmail as jest.Mock).mock.calls[0][1];
    const attempts = await Promise.all(
      ['First12345', 'Second12345'].map((password) =>
        send('post', '/api/auth/reset-password').send({ token, password, confirmPassword: password })
      )
    );
    expect(attempts.map(({ status }) => status).sort()).toEqual([200, 400]);
  });

  describe('rotation', () => {
    it('gives two concurrent refreshes of the same token a working session each', async () => {
      const device = await login();
      const responses = await Promise.all([1, 2, 3].map(() => refresh(device.refreshToken)));
      for (const response of responses) {
        expect(response.status).toBe(200);
        await me(response.body.data.accessToken).expect(200);
      }
      const successors = new Set(responses.map(tokenFrom));
      expect(successors.size).toBe(1);
      const [successor] = [...successors];
      expect(successor).not.toBe(device.refreshToken);

      advance(60000);
      await refresh(successor).expect(200);
    });

    it('accepts a retried refresh within the grace window, even after its successor was used', async () => {
      const device = await login();
      const successor = tokenFrom(await refresh(device.refreshToken).expect(200));
      expect(tokenFrom(await refresh(successor).expect(200))).toBe(successor);
      advance(20000);
      expect(tokenFrom(await refresh(device.refreshToken).expect(200))).toBe(successor);
    });

    it('treats a rotated-out token after the grace window as theft', async () => {
      const victim = await login();
      const other = await login();
      const rotated = await refresh(victim.refreshToken).expect(200);
      advance(31000);

      await refresh(victim.refreshToken).expect(401);
      await expectRevoked({
        accessToken: rotated.body.data.accessToken,
        refreshToken: tokenFrom(rotated),
      });
      await expectRevoked(other);
    });

    it('rejects a legacy token without a session, leaving other sessions alone', async () => {
      const device = await login();
      const legacy = jwt.sign({ id: userId }, config.JWT_REFRESH_SECRET, { expiresIn: '7d' });
      await User.collection.updateOne({ email: credentials.email }, { $set: { refreshToken: legacy } });
      await refresh(legacy).expect(401);
      await expectWorking(device);
    });
  });

  describe('revocation', () => {
    it('logout ends the current session at once, not the other device', async () => {
      const a = await login();
      const b = await login();
      await me(a.accessToken).expect(200); // cached
      await send('post', '/api/auth/logout')
        .set('Authorization', `Bearer ${a.accessToken}`)
        .expect(200);
      await expectRevoked(a);
      await expectWorking(b);
    });

    it('logout works with only the cookie, whatever the access token', async () => {
      for (const authorization of [undefined, 'Bearer expired-or-broken']) {
        const device = await login();
        await me(device.accessToken).expect(200);
        const call = send('post', '/api/auth/logout').set('Cookie', `refreshToken=${device.refreshToken}`);
        const response = await (authorization ? call.set('Authorization', authorization) : call).expect(200);
        expect(cookieFrom(response)).toMatch(/^refreshToken=;.*Path=\/api\/auth/);
        await expectRevoked(device);
      }
    });

    it('logout clears a useless cookie and refuses a request without credentials', async () => {
      const response = await send('post', '/api/auth/logout').set('Cookie', 'refreshToken=junk').expect(200);
      expect(cookieFrom(response)).toMatch(/^refreshToken=;/);
      await send('post', '/api/auth/logout').expect(401);
    });

    it.each(['change', 'reset', 'revokeAll'])('password %s ends every session at once', async (how) => {
      const a = await login();
      const b = await login();
      await me(a.accessToken).expect(200);
      if (how === 'change') {
        const response = await send('put', '/api/auth/change-password')
          .set('Authorization', `Bearer ${a.accessToken}`)
          .send({
            currentPassword: credentials.password,
            newPassword: 'Changed12345',
            confirmPassword: 'Changed12345',
          })
          .expect(200);
        expect(cookieFrom(response)).toMatch(/^refreshToken=;/);
      } else if (how === 'reset') {
        await authService.forgotPassword(credentials.email);
        const token = (emailService.sendPasswordResetEmail as jest.Mock).mock.calls[0][1];
        await authService.resetPassword(token, 'Changed12345');
      } else {
        await authService.revokeAllSessions(userId);
      }
      await expectRevoked(a);
      await expectRevoked(b);
    });

    it('a ban stops access tokens once the cached lookup is gone', async () => {
      const device = await login();
      await me(device.accessToken).expect(200);
      await User.updateOne({ email: credentials.email }, { isBanned: true });
      cache.clear(); // what the admin service does, and what the 60 s TTL does otherwise
      await me(device.accessToken).expect(403);
      await refresh(device.refreshToken).expect(403);
    });

    it('a token of a deleted user is refused like any invalid one', async () => {
      const device = await login();
      const withoutSession = jwt.sign({ id: userId }, config.JWT_SECRET, { expiresIn: '15m' });
      await User.deleteOne({ _id: userId });
      cache.clear();

      for (const token of [device.accessToken, withoutSession]) {
        const response = await me(token).expect(401);
        expect(response.body.error.code).toBe('UnauthorizedError');
      }
      await expectRevoked(device);
      expect(cache.size).toBe(0);
      await expect(authService.getUserById(userId)).rejects.toMatchObject({ statusCode: 404 });
    });

    it('a failing user lookup is not mistaken for a deleted user', async () => {
      const device = await login();
      jest.spyOn(authService, 'getUserById').mockRejectedValue(new Error('database down'));
      await me(device.accessToken).expect(500);
      expect(cache.size).toBe(0);
    });

    it('a new login works while an older session list is cached', async () => {
      const a = await login();
      await me(a.accessToken).expect(200);
      const b = await login();
      await me(b.accessToken).expect(200);
      const [entry] = [...cache.values()];
      expect(entry).not.toContain(sha256(b.refreshToken));
    });
  });

  describe('live sockets', () => {
    let server: http.Server;

    beforeEach(async () => {
      server = http.createServer();
      websocketService.initialize(server);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    });
    afterEach(async () => {
      await websocketService.close();
      server.closeAllConnections();
    });

    const connect = async (device: Device): Promise<PollingClient> => {
      const client = await PollingClient.open(server, { auth: { token: device.accessToken } });
      await client.sync();
      expect(client.connected).toBe(true);
      return client;
    };
    const logout = (device: Device) =>
      send('post', '/api/auth/logout').set('Cookie', `refreshToken=${device.refreshToken}`);
    const expectEnded = async (client: PollingClient) => {
      await client.waitFor(() => client.closed);
      expect(client.received('error')).toEqual([expect.objectContaining({ code: 'SESSION_ENDED' })]);
    };

    it('logout closes those of that session only', async () => {
      const [a, b] = [await login(), await login()];
      const [first, second, other] = [await connect(a), await connect(a), await connect(b)];
      await logout(a).expect(200);
      await expectEnded(first);
      await expectEnded(second);
      await other.sync();
      expect(other.closed).toBe(false);
    });

    it('ending all sessions closes all of them', async () => {
      const clients = [await connect(await login()), await connect(await login())];
      await authService.revokeAllSessions(userId);
      await Promise.all(clients.map(expectEnded));
    });

    it('are closed only after the sessions are gone from the database', async () => {
      const device = await login();
      const left: Array<Promise<number>> = [];
      jest.spyOn(websocketService, 'disconnectUser').mockImplementation(() => {
        left.push(User.countDocuments({ _id: userId, 'sessions.0': { $exists: true } }).exec());
      });
      await logout(device).expect(200);
      await login();
      await authService.revokeAllSessions(userId);
      expect(await Promise.all(left)).toEqual([0, 0]);
    });

    it('cannot make a logout fail', async () => {
      const disconnect = jest.spyOn(websocketService, 'disconnectUser').mockImplementation(() => {
        throw new Error('socket trouble');
      });
      const device = await login();
      await logout(device).expect(200);
      await expect(authService.revokeAllSessions(userId)).resolves.toBeUndefined();
      expect(disconnect).toHaveBeenCalledTimes(2);
      await expectRevoked(device);
    });
  });

  describe('refresh cookie', () => {
    const saved = { ...process.env };
    afterEach(() => {
      for (const name of ['NODE_ENV', 'COOKIE_SAME_SITE', 'COOKIE_DOMAIN']) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
    });

    const loginCookie = async (forwardedProto = 'https') =>
      cookieFrom(
        await send('post', '/api/auth/login').set('X-Forwarded-Proto', forwardedProto).send(credentials)
      );

    it('is strict, httpOnly and limited to the auth API by default', async () => {
      const cookie = await loginCookie();
      expect(cookie).toContain('Path=/api/auth;');
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Strict');
      expect(cookie).not.toMatch(/Secure|Domain/);
    });

    it('is secure in production', async () => {
      process.env.NODE_ENV = 'production';
      expect(await loginCookie()).toContain('Secure');
    });

    it('honours COOKIE_SAME_SITE and COOKIE_DOMAIN when set and when cleared', async () => {
      process.env.COOKIE_SAME_SITE = 'none';
      process.env.COOKIE_DOMAIN = 'example.com';
      const cookie = await loginCookie();
      const cleared = cookieFrom(
        await send('post', '/api/auth/logout').set('Cookie', cookie.split(';')[0]).expect(200)
      );
      for (const value of [cookie, cleared]) {
        expect(value).toContain('SameSite=None');
        expect(value).toContain('Secure');
        expect(value).toContain('Domain=example.com');
        expect(value).toContain('Path=/api/auth');
      }
    });

    it('refuses SameSite=None over plain http in production', async () => {
      process.env.NODE_ENV = 'production';
      process.env.COOKIE_SAME_SITE = 'none';
      expect(await loginCookie('http')).toBe('');
      expect(await loginCookie('https')).toContain('SameSite=None');
    });

    it('falls back to strict for an unknown COOKIE_SAME_SITE', async () => {
      process.env.COOKIE_SAME_SITE = 'whatever';
      expect(await loginCookie()).toContain('SameSite=Strict');
    });
  });

  describe('request limits', () => {
    const forgot = (email: string, address: string, path = 'forgot-password') =>
      request(app).post(`/api/auth/${path}`).set('X-Forwarded-For', address).send({ email });

    it('limits emails per target address, whatever the IP or the spelling', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++) {
        const email = i % 2 ? 'Target@Example.com' : 'target@example.com';
        statuses.push((await forgot(email, `192.0.2.${i}`, i < 2 ? undefined : 'resend-verification')).status);
      }
      expect(statuses).toEqual([200, 200, 200, 429]);
    });

    it('limits emails per IP, whatever the target', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 11; i++) {
        statuses.push((await forgot(`target${i}@example.com`, '192.0.2.100')).status);
      }
      expect(statuses.filter((status) => status === 200)).toHaveLength(10);
      expect(statuses[10]).toBe(429);
    });

    it('limits password changes per user, whatever the IP', async () => {
      const { accessToken } = await login();
      const attempt = () =>
        send('put', '/api/auth/change-password')
          .set('Authorization', `Bearer ${accessToken}`)
          .send({ currentPassword: 'Guess12345', newPassword: 'New12345678', confirmPassword: 'New12345678' });
      for (let i = 0; i < 5; i++) {
        await attempt().expect(401);
      }
      await attempt().expect(429);
    });

    it('answers resend-verification alike for unknown, verified and unverified emails', async () => {
      await User.create({ email: 'done@example.com', password: 'Password123', name: 'Done', emailVerified: true });
      (emailService.sendVerificationEmail as jest.Mock).mockRejectedValue(new Error('smtp down'));
      const bodies: unknown[] = [];
      for (const [i, email] of ['nobody@example.com', 'done@example.com', credentials.email].entries()) {
        const response = await forgot(email, `192.0.2.${200 + i}`, 'resend-verification');
        expect(response.status).toBe(200);
        bodies.push(response.body);
      }
      expect(bodies[1]).toEqual(bodies[0]);
      expect(bodies[2]).toEqual(bodies[0]);
    });
  });
});
