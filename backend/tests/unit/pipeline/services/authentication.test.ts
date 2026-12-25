import express, { Request, Response } from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { Types } from 'mongoose';
import User, { hashToken, IUserDocument } from '../../../../src/models/user.model';
import { getRedisClient } from '../../../../src/config/redis';
import { config } from '../../../../src/config/env';
import { authService } from '../../../../src/services/auth.service';
import {
  authenticateToken,
  authorizeRoles,
  optionalAuth,
  extractUserId,
  AuthRequest,
} from '../../../../src/middleware/auth.middleware';
import { errorHandler } from '../../../../src/middleware/errorMiddleware';
import { changePasswordController } from '../../../../src/controllers/auth.controller';
import { UserRole } from '../../../../src/types';

const store = new Map<string, { value: string; ttl: number }>();
// Plain functions: jest's resetMocks must not strip them
const fakeRedis = {
  isReady: true,
  isOpen: true,
  get: async (key: string) => store.get(key)?.value ?? null,
  setEx: async (key: string, ttl: number, value: string) => {
    store.set(key, { value, ttl });
    return 'OK';
  },
  del: async (keys: string | string[]) =>
    [keys].flat().filter((key) => store.delete(key)).length,
};

const whoami = (req: Request, res: Response) => {
  res.json({ user: (req as AuthRequest).user ?? null });
};

const app = express();
app.get('/me', authenticateToken, whoami);
app.get('/admin', authenticateToken, authorizeRoles(UserRole.ADMIN), whoami);
app.get('/optional', optionalAuth, whoami);
app.get('/extract', extractUserId, whoami);
app.put('/change', express.json(), authenticateToken, changePasswordController);
app.use(errorHandler);

const get = (path: string, token: string) =>
  request(app).get(path).set('Authorization', `Bearer ${token}`);

const sign = (user: IUserDocument, options: jwt.SignOptions = {}, secret = config.JWT_SECRET) =>
  jwt.sign({ id: String(user._id), email: user.email, role: user.role }, secret, {
    expiresIn: '15m',
    ...options,
  });

const base64 = (value: string) => Buffer.from(value).toString('base64url');

describe('request authentication', () => {
  let alice: IUserDocument;
  let admin: IUserDocument;

  beforeEach(async () => {
    store.clear();
    (getRedisClient as jest.Mock).mockReturnValue(fakeRedis);
    await User.deleteMany({});
    alice = await User.create({ email: 'alice@example.com', password: 'Password123', name: 'Alice' });
    admin = await User.create({
      email: 'admin@example.com',
      password: 'Password123',
      name: 'Admin',
      role: 'admin',
    });
  });

  it('rejects forged tokens sharing the JWT header while a valid user is cached', async () => {
    const token = sign(admin);
    await get('/admin', token).expect(200);
    expect(store.size).toBe(1);

    const [header, payload] = token.split('.');
    const forgeries = [
      `${token.substring(0, 32)}anything`,
      `${header}.${payload}.`,
      `${header}.${payload}.${'A'.repeat(43)}`,
      sign(admin, {}, 'some-other-secret'),
    ];
    for (const forged of forgeries) {
      const response = await get('/admin', forged);
      expect(response.status).toBe(401);
      expect(response.body.user).toBeUndefined();
    }
  });

  it('resolves two cached users to their own identities', async () => {
    for (let i = 0; i < 2; i++) {
      const asAdmin = await get('/me', sign(admin)).expect(200);
      const asAlice = await get('/me', sign(alice)).expect(200);
      expect(asAdmin.body.user).toEqual({ id: admin.id, email: admin.email, role: 'admin' });
      expect(asAlice.body.user).toEqual({ id: alice.id, email: alice.email, role: 'user' });
    }
    await get('/admin', sign(alice)).expect(403);
  });

  it('rejects an expired token while its user is cached', async () => {
    await get('/me', sign(alice)).expect(200);
    await get('/me', sign(alice, { expiresIn: -1 })).expect(401);
  });

  it('serves the user lookup from the cache for at most one minute', async () => {
    const lookup = jest.spyOn(authService, 'getUserById');
    await get('/me', sign(alice)).expect(200);
    await get('/me', sign(alice)).expect(200);
    expect(lookup).toHaveBeenCalledTimes(1);

    const [[key, entry]] = [...store];
    expect(entry.ttl).toBeLessThanOrEqual(60);
    // The admin service evicts sessions with the pattern auth:*
    expect(key).toMatch(/^auth:/);
    expect(key).toContain(alice.id);
  });

  it('ignores a cache entry that belongs to somebody else', async () => {
    await get('/me', sign(alice)).expect(200);
    const [key] = [...store.keys()];
    store.set(key, {
      value: JSON.stringify({ id: admin.id, email: admin.email, role: 'admin' }),
      ttl: 60,
    });
    const response = await get('/me', sign(alice)).expect(200);
    expect(response.body.user.id).toBe(alice.id);
  });

  it('falls back to the verified path when the cache fails', async () => {
    (getRedisClient as jest.Mock).mockReturnValue({
      ...fakeRedis,
      get: async () => {
        throw new Error('redis down');
      },
      setEx: async () => {
        throw new Error('redis down');
      },
    });
    await get('/me', sign(alice)).expect(200);
    await get('/me', sign(alice, {}, 'some-other-secret')).expect(401);
  });

  it('drops the cached lookup on logout, password change and password reset', async () => {
    await get('/me', sign(alice)).expect(200);
    await authService.logout(alice.id);
    expect(store.size).toBe(0);

    await request(app)
      .put('/change')
      .set('Authorization', `Bearer ${sign(alice)}`)
      .send({ currentPassword: 'Password123', newPassword: 'Password123' })
      .expect(200);
    expect(store.size).toBe(0);

    await get('/me', sign(alice)).expect(200);
    alice.resetPasswordToken = hashToken('reset-token');
    alice.resetPasswordExpires = new Date(Date.now() + 60000);
    await alice.save();
    await authService.resetPassword('reset-token', 'NewPassword123');
    expect(store.size).toBe(0);
  });

  describe('banned users', () => {
    it('are refused with ACCOUNT_BANNED and never cached', async () => {
      await User.updateOne({ _id: alice._id }, { isBanned: true });
      for (let i = 0; i < 2; i++) {
        const response = await get('/me', sign(alice)).expect(403);
        expect(response.body.error.code).toBe('ACCOUNT_BANNED');
      }
      expect(store.size).toBe(0);
    });

    it('are refused as soon as the cached lookup is evicted', async () => {
      await get('/me', sign(alice)).expect(200);
      await User.updateOne({ _id: alice._id }, { isBanned: true });
      store.clear();
      await get('/me', sign(alice)).expect(403);
    });
  });

  describe('malformed and tampered tokens', () => {
    const header = base64('{"alg":"HS256","typ":"JWT"}');
    const cases: Array<[string, () => string]> = [
      ['garbage', () => 'garbage'],
      ['three non-base64 segments', () => '!!!.@@@.###'],
      ['a payload that is not JSON', () => `${header}.${base64('not json')}.c2ln`],
      ['a header that is not JSON', () => `${base64('nope')}.${base64('{}')}.c2ln`],
      ['a tampered payload', () => {
        const [head, , signature] = sign(alice).split('.');
        return `${head}.${base64(JSON.stringify({ id: admin.id, role: 'admin' }))}.${signature}`;
      }],
      ['alg none', () => `${base64('{"alg":"none","typ":"JWT"}')}.${base64(JSON.stringify({ id: admin.id }))}.`],
      ['an unexpected HMAC algorithm', () => sign(alice, { algorithm: 'HS512' })],
      ['a token that is not active yet', () => sign(alice, { notBefore: 3600 })],
      ['a signed token without a user id', () => jwt.sign({ role: 'admin' }, config.JWT_SECRET)],
      ['a signed string payload', () => jwt.sign('just text', config.JWT_SECRET)],
    ];

    it.each(cases)('answers 401 for %s', async (_name, makeToken) => {
      const token = makeToken();
      expect((await get('/me', token)).status).toBe(401);
      expect((await get('/extract', token)).status).toBe(401);
      const optional = await get('/optional', token).expect(200);
      expect(optional.body.user).toBeNull();
    });

    it('does not authenticate the token of a deleted user', async () => {
      const ghost = jwt.sign({ id: String(new Types.ObjectId()) }, config.JWT_SECRET);
      const response = await get('/me', ghost);
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    });
  });
});
