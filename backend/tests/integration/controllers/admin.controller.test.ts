import fs from 'fs/promises';
import http from 'http';
import { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import jwt from 'jsonwebtoken';
import request, { Response } from 'supertest';
import { Types } from 'mongoose';
import app from '../../../src/app';
import adminRoutes from '../../../src/routes/admin.routes';
import { config } from '../../../src/config/env';
import { getRedisClient } from '../../../src/config/redis';
import AuditLog from '../../../src/models/auditLog.model';
import Domain from '../../../src/models/domain.model';
import Link, { ILinkDocument } from '../../../src/models/link.model';
import SystemConfig from '../../../src/models/systemConfig.model';
import Ticket, { ITicketDocument } from '../../../src/models/ticket.model';
import User, { ADMIN_PERMISSION_SETS } from '../../../src/models/user.model';
import { authService } from '../../../src/services/auth.service';
import { CacheService } from '../../../src/services/cache.service';
import { invalidateDomainHostCache, isLinkServedOnHost } from '../../../src/services/domainHost.service';
import { systemSettings } from '../../../src/services/systemSettings.service';
import { websocketService } from '../../../src/services/websocket.service';
import { logger } from '../../../src/utils/logger';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type AdminKind = 'support' | 'moderator' | 'admin' | 'superadmin';

interface Account {
  id: string;
  token: string;
}

const ALL: AdminKind[] = ['support', 'moderator', 'admin', 'superadmin'];
const MODERATORS: AdminKind[] = ['moderator', 'admin', 'superadmin'];
const FULL_ADMINS: AdminKind[] = ['admin', 'superadmin'];
const SUPER_ADMINS: AdminKind[] = ['superadmin'];

// Every admin route and the kinds of admin allowed to use it
const ROUTES: Array<[Method, string, AdminKind[]]> = [
  ['get', '/me', ALL],
  ['get', '/stats', ALL],
  ['get', '/health', ALL],
  ['get', '/analytics', ALL],
  ['get', '/revenue', FULL_ADMINS],
  ['get', '/payments', FULL_ADMINS],
  ['get', '/users', ALL],
  ['post', '/users/bulk-ban', MODERATORS],
  ['get', '/users/:id', ALL],
  ['post', '/users/:id/ban', MODERATORS],
  ['post', '/users/:id/unban', MODERATORS],
  ['delete', '/users/:id', FULL_ADMINS],
  ['get', '/links', MODERATORS],
  ['post', '/links/:id/flag', MODERATORS],
  ['post', '/links/:id/unflag', MODERATORS],
  ['delete', '/links/:id', MODERATORS],
  ['get', '/tickets', ALL],
  ['get', '/tickets/:id', ALL],
  ['patch', '/tickets/:id', ALL],
  ['get', '/audit-logs', FULL_ADMINS],
  ['get', '/config', FULL_ADMINS],
  ['put', '/config/:key', SUPER_ADMINS],
  ['delete', '/config/:key', SUPER_ADMINS],
  ['get', '/backups', FULL_ADMINS],
  ['post', '/backups', FULL_ADMINS],
  ['post', '/backups/:backupId/restore', SUPER_ADMINS],
  ['delete', '/backups/:backupId', SUPER_ADMINS],
];

const PASSWORD = 'Secret123!';
const SECRETS = {
  refreshToken: 'refresh-token-value',
  emailVerificationToken: 'email-verification-value',
  resetPasswordToken: 'reset-password-value',
  twoFactorSecret: 'two-factor-value',
};
const SESSION_HASH = 'session-token-hash-value';
const SECRET_PATTERN = new RegExp(
  `${SESSION_HASH}|"sessions"|${Object.values(SECRETS).join('|')}|\\$2[aby]\\$|"password"|"(${Object.keys(SECRETS).join('|')})"`
);

// The app trusts one proxy, so a distinct client IP per request keeps the
// backup rate limit (tested separately below) out of the other tests
let requestCount = 0;
const nextIp = (): string => {
  requestCount += 1;
  return `10.0.${Math.floor(requestCount / 250)}.${(requestCount % 250) + 1}`;
};

/** Send a request, checking that the response never leaks a credential */
const call = async (
  method: Method,
  url: string,
  token?: string,
  body?: object,
  ip = nextIp()
): Promise<Response> => {
  let req = request(app)[method](`/api/admin${url}`).set('X-Forwarded-For', ip);
  if (token) req = req.set('Authorization', `Bearer ${token}`);
  const res = body ? await req.send(body) : await req;
  expect(res.text).not.toMatch(SECRET_PATTERN);
  return res;
};

const createAccount = async (name: string, fields: object = {}): Promise<Account> => {
  const user = await User.create({
    email: `${name}@admin-api.com`,
    password: PASSWORD,
    name,
    emailVerified: true,
    ...SECRETS,
    sessions: [{ sid: 'session-id', tokenHash: SESSION_HASH, lastUsedAt: new Date() }],
    ...fields,
  });
  const { accessToken } = await authService.startSession(user);
  return { id: String(user._id), token: accessToken };
};

/** Log in through the API, as one device */
const login = async (name: string): Promise<{ accessToken: string; refreshToken: string }> => {
  const res = await request(app)
    .post('/api/auth/login')
    .set('X-Forwarded-For', nextIp())
    .send({ email: `${name}@admin-api.com`, password: PASSWORD });
  expect(res.status).toBe(200);
  const cookies = ([] as string[]).concat(res.headers['set-cookie']);
  const refreshToken = cookies.join(';').match(/refreshToken=([^;]+)/)?.[1];
  expect(refreshToken).toBeTruthy();
  return { accessToken: res.body.data.accessToken, refreshToken: String(refreshToken) };
};

const refreshStatus = async (refreshToken: string): Promise<number> =>
  (
    await request(app)
      .post('/api/auth/refresh-token')
      .set('X-Forwarded-For', nextIp())
      .send({ refreshToken })
  ).status;

const meStatus = async (accessToken: string): Promise<number> =>
  (
    await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('X-Forwarded-For', nextIp())
  ).status;

const rawUser = (id: string) => User.collection.findOne({ _id: new Types.ObjectId(id) });

describe('Admin Controller Integration Tests', () => {
  const originalBackupDirectory = process.env.BACKUP_DIRECTORY;
  let tempDir: string;
  let backupDir: string;
  let admins: Record<AdminKind, Account>;
  let user: Account;
  let link: ILinkDocument;
  let ticket: ITicketDocument;

  const clearCollections = async (): Promise<void> => {
    await User.deleteMany({});
    await Link.deleteMany({});
    await Ticket.deleteMany({});
    await SystemConfig.deleteMany({});
    await AuditLog.deleteMany({});
  };

  const fillPath = (url: string): string =>
    url
      .replace('/links/:id', `/links/${link._id}`)
      .replace('/tickets/:id', `/tickets/${ticket._id}`)
      .replace(':id', user.id)
      .replace(':key', 'some_key')
      .replace(':backupId', 'backup_1_missing');

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'smartlinks-admin-'));
    backupDir = path.join(tempDir, 'backups');
    process.env.BACKUP_DIRECTORY = backupDir;
  });

  beforeEach(async () => {
    await clearCollections();
    // The settings were emptied behind the back of the instance that caches them
    systemSettings.invalidate();
    await fs.rm(backupDir, { recursive: true, force: true });

    admins = {
      support: await createAccount('support', {
        role: 'admin',
        adminPermissions: [...ADMIN_PERMISSION_SETS.support],
      }),
      moderator: await createAccount('moderator', {
        role: 'admin',
        adminPermissions: [...ADMIN_PERMISSION_SETS.moderator],
      }),
      admin: await createAccount('admin', { role: 'admin' }),
      superadmin: await createAccount('superadmin', { role: 'admin', isSuperAdmin: true }),
    };
    user = await createAccount('user');
    link = await Link.create({
      slug: 'admin-api-link',
      originalUrl: 'https://example.com/page',
      shortUrl: 'http://localhost/admin-api-link',
      userId: new Types.ObjectId(user.id),
      password: 'link-password',
    });
    ticket = await Ticket.create({
      userId: new Types.ObjectId(user.id),
      subject: 'Help',
      description: 'Something is broken',
    });
  });

  afterAll(async () => {
    await clearCollections();
    await fs.rm(tempDir, { recursive: true, force: true });
    if (originalBackupDirectory === undefined) {
      delete process.env.BACKUP_DIRECTORY;
    } else {
      process.env.BACKUP_DIRECTORY = originalBackupDirectory;
    }
  });

  describe('Access control', () => {
    it('should list every registered admin route in the table', () => {
      const registered = adminRoutes.stack.flatMap(({ route }) =>
        route ? route.stack.map((layer) => `${layer.method} ${route.path}`) : []
      );
      expect(ROUTES.map(([method, url]) => `${method} ${url}`).sort()).toEqual(
        [...new Set(registered)].sort()
      );
    });

    it.each(ROUTES)('should protect %s %s', async (method, url, allowed) => {
      const target = fillPath(url);
      const adminClaims = { id: admins.superadmin.id, email: 'x@x.com', role: 'admin' };
      const forged = [
        `${admins.superadmin.token.slice(0, -6)}AAAAAA`,
        jwt.sign(adminClaims, 'not-the-secret'),
        jwt.sign(adminClaims, '', { algorithm: 'none' }),
        jwt.sign(adminClaims, config.JWT_SECRET, { expiresIn: -10 }),
      ];

      expect((await call(method, target)).status).toBe(401);
      for (const token of forged) {
        expect((await call(method, target, token)).status).toBe(401);
      }
      expect((await call(method, target, user.token)).status).toBe(403);

      // A role claim is not enough: the role is read from the database
      const selfPromoted = jwt.sign({ id: user.id, role: 'admin' }, config.JWT_SECRET);
      expect((await call(method, target, selfPromoted)).status).toBe(403);

      expect(await rawUser(user.id)).toMatchObject({ isBanned: false });
      expect(await Link.countDocuments()).toBe(1);
      expect(await AuditLog.countDocuments()).toBe(0);

      for (const kind of ALL) {
        const { status } = await call(method, target, admins[kind].token);
        expect({ kind, denied: status === 403 }).toEqual({ kind, denied: !allowed.includes(kind) });
        expect(status).not.toBe(401);
        expect(status).toBeLessThan(500);
        // Later kinds need the link again after an allowed DELETE
        if (!(await Link.exists({ _id: link._id }))) await Link.create(link.toObject());
      }
    });

    it('should lock out banned and demoted admins immediately', async () => {
      const { admin, superadmin } = admins;
      expect((await call('get', '/stats', admin.token)).status).toBe(200);
      expect((await call('get', '/stats', superadmin.token)).status).toBe(200);

      await User.updateOne({ _id: admin.id }, { isBanned: true });
      await User.updateOne({ _id: superadmin.id }, { role: 'user' });

      expect((await call('get', '/stats', admin.token)).status).toBe(403);
      expect((await call('get', '/stats', superadmin.token)).status).toBe(403);
    });

    it('should reject the token of a deleted admin', async () => {
      await User.deleteOne({ _id: admins.admin.id });
      expect((await call('get', '/stats', admins.admin.token)).status).toBe(401);
    });
  });

  describe('Reads', () => {
    it.each(ROUTES.filter(([method]) => method === 'get'))(
      'should answer %s %s',
      async (method, url) => {
        const res = await call(method, fillPath(url), admins.superadmin.token);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
      }
    );

    it('should paginate and search users', async () => {
      const page = await call('get', '/users?page=2&limit=2', admins.admin.token);
      expect(page.body.data.data).toHaveLength(2);
      expect(page.body.data.pagination).toEqual({
        currentPage: 2,
        totalPages: 3,
        totalItems: 5,
        itemsPerPage: 2,
        hasNextPage: true,
        hasPreviousPage: true,
      });

      const found = await call('get', '/users?search=user@admin', admins.admin.token);
      expect(found.body.data.data.map((entry: { _id: string }) => entry._id)).toEqual([user.id]);

      // Search text is matched literally, not as a regular expression
      const pattern = await call('get', '/users?search=.*', admins.admin.token);
      expect(pattern.body.data.data).toEqual([]);
    });
  });

  describe('GET /me', () => {
    it.each([
      ['support', [...ADMIN_PERMISSION_SETS.support]],
      ['moderator', [...ADMIN_PERMISSION_SETS.moderator]],
      ['admin', [...ADMIN_PERMISSION_SETS.admin]],
      ['superadmin', [...ADMIN_PERMISSION_SETS.superadmin]],
    ] as Array<[AdminKind, string[]]>)(
      'should describe a %s and their effective permissions',
      async (kind, permissions) => {
        const res = await call('get', '/me', admins[kind].token);
        expect(res.status).toBe(200);
        expect(res.body).toEqual({
          success: true,
          data: {
            id: admins[kind].id,
            email: `${kind}@admin-api.com`,
            name: kind,
            isSuperAdmin: kind === 'superadmin',
            permissions,
          },
        });
      }
    );
  });

  describe('Validation', () => {
    it.each([
      '/users?limit=101',
      '/users?limit=0',
      '/users?page=abc',
      '/users?role=root',
      '/users?isBanned=maybe',
      '/users?search=a&search=b',
      '/users/not-an-id',
      '/links?userId=nope',
      '/links?flagReason=boring',
      '/payments?status=stolen',
      '/payments?startDate=2026-02-01&endDate=2026-01-01',
      '/analytics?startDate=2020-01-01&endDate=2026-01-01',
      '/analytics?startDate=yesterday',
      '/tickets?status=lost',
      '/audit-logs?event=NOPE',
      '/config?category=nope',
    ])('should answer 400 to GET %s', async (url) => {
      expect((await call('get', url, admins.superadmin.token)).status).toBe(400);
    });

    it('should answer 400 to missing or invalid bodies', async () => {
      const { token } = admins.superadmin;
      const cases: Array<[Method, string, object | undefined]> = [
        ['post', `/users/${user.id}/ban`, undefined],
        ['post', `/users/${user.id}/ban`, { reason: '   ' }],
        ['post', `/users/${user.id}/ban`, { reason: 'x'.repeat(501) }],
        ['post', '/users/bulk-ban', { userIds: [], reason: 'x' }],
        ['post', '/users/bulk-ban', { userIds: ['nope'], reason: 'x' }],
        [
          'post',
          '/users/bulk-ban',
          { userIds: Array.from({ length: 101 }, () => String(new Types.ObjectId())), reason: 'x' },
        ],
        ['post', `/links/${link._id}/flag`, undefined],
        ['post', `/links/${link._id}/flag`, { reason: 'boring' }],
        ['patch', `/tickets/${ticket._id}`, undefined],
        ['patch', `/tickets/${ticket._id}`, {}],
        ['patch', `/tickets/${ticket._id}`, { status: 'lost' }],
        ['patch', `/tickets/${ticket._id}`, { assignedTo: user.id }],
        ['put', '/config/some_key', undefined],
        ['put', '/config/BAD KEY', { value: 1 }],
        ['put', '/config/some_key', { value: null }],
        ['put', '/config/some_key', { value: 'text', type: 'number' }],
        ['put', '/config/some_key', { value: { $gt: 1 } }],
        ['post', '/backups', { description: 'x'.repeat(501) }],
        ['post', '/backups/backup_1_a/restore', { collections: ['secrets'] }],
        ['post', '/backups/backup_1_a/restore', { dropExisting: 'yes' }],
      ];

      for (const [method, url, body] of cases) {
        const { status } = await call(method, url, token, body);
        expect({ method, url, body, status }).toEqual({ method, url, body, status: 400 });
      }
    });

    it('should keep the type of a setting', async () => {
      const { token } = admins.superadmin;
      const key = 'max_webhooks_per_user';
      expect((await call('put', `/config/${key}`, token, { value: 5 })).status).toBe(200);
      expect((await call('put', `/config/${key}`, token, { value: '5' })).status).toBe(400);
      expect(
        (await call('put', `/config/${key}`, token, { value: 'a', type: 'string' })).status
      ).toBe(400);
      expect((await SystemConfig.getByKey(key))?.value).toBe(5);
    });

    it('should refuse a setting the server does not apply', async () => {
      const res = await call('put', '/config/max_links', admins.superadmin.token, { value: 5 });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('UNKNOWN_SETTING');
      expect(await SystemConfig.countDocuments()).toBe(0);
    });
  });

  describe('Account protection', () => {
    it.each(['admin', 'superadmin'] as const)(
      'should refuse to ban or delete yourself or another admin (as %s)',
      async (kind) => {
        const { token } = admins[kind];
        for (const target of Object.values(admins)) {
          const ban = await call('post', `/users/${target.id}/ban`, token, { reason: 'x' });
          expect(ban.status).toBe(403);
          expect((await call('delete', `/users/${target.id}`, token)).status).toBe(403);
        }

        const bulk = await call('post', '/users/bulk-ban', token, {
          userIds: [...Object.values(admins).map(({ id }) => id), user.id],
          reason: 'x',
        });
        expect(bulk.body.data).toMatchObject({ successCount: 1, failedCount: 4 });
        expect(await User.countDocuments({ role: 'admin', isBanned: false })).toBe(4);
      }
    );

    it('should end the session of a banned user without touching other credentials', async () => {
      const before = await rawUser(user.id);
      const res = await call('post', `/users/${user.id}/ban`, admins.admin.token, { reason: 'Spam' });
      expect(res.body.data.user).toMatchObject({ isBanned: true, banReason: 'Spam' });

      const after = await rawUser(user.id);
      expect(after?.refreshToken ?? null).toBeNull();
      expect(after?.sessions).toEqual([]);
      expect(after?.password).toBe(before?.password);
      expect(after?.twoFactorSecret).toBe(SECRETS.twoFactorSecret);
    });
  });

  describe('Caching', () => {
    let store: Map<string, string>;
    let failDeletes: boolean;

    // Plain functions, so jest's resetMocks cannot strip them
    const useFakeRedis = (): void => {
      store = new Map();
      failDeletes = false;
      const redis = {
        isReady: true,
        isOpen: true,
        get: async (key: string) => store.get(key) ?? null,
        setEx: async (key: string, _ttl: number, value: string) => store.set(key, value),
        set: async (key: string, value: string, options?: { NX?: boolean }) => {
          if (options?.NX && store.has(key)) return null;
          store.set(key, value);
          return 'OK';
        },
        del: async (keys: string | string[]) => {
          if (failDeletes) throw new Error('Redis is down');
          return [keys].flat().filter((key) => store.delete(key)).length;
        },
        keys: async (pattern: string) =>
          [...store.keys()].filter((key) => key.startsWith(pattern.replace(/\*$/, ''))),
        zIncrBy: async () => 1,
        zCard: async () => 0,
        zRem: async () => 1,
      };
      (getRedisClient as jest.Mock).mockReturnValue(redis);
    };

    const visit = (slug = 'admin-api-link') =>
      request(app).get(`/${slug}`).set('X-Forwarded-For', nextIp());

    /** Fill both cached copies: by slug (through a real visit) and by ID */
    const warmCache = async (): Promise<void> => {
      await visit();
      // The delayed second delete of an earlier invalidation may have just run
      if (!(await CacheService.getCachedLink(link.slug))) await visit();
      store.set(`link:${link._id}`, '{}');
      expect(await CacheService.getCachedLink(link.slug)).not.toBeNull();
    };
    const expectNotCached = async (): Promise<void> => {
      expect(await CacheService.getCachedLink(link.slug)).toBeNull();
      expect(store.has(`link:${link._id}`)).toBe(false);
    };

    beforeEach(async () => {
      useFakeRedis();
      await Link.updateOne({ _id: link._id }, { $unset: { password: 1 } });
    });

    it('should apply flagging, unflagging and deletion to the next visit', async () => {
      const { token } = admins.admin;
      expect((await visit()).headers.location).toBe('https://example.com/page');

      await warmCache();
      await call('post', `/links/${link._id}/flag`, token, { reason: 'malware' });
      await expectNotCached();
      const blocked = await visit();
      expect(blocked.status).toBeGreaterThanOrEqual(400);
      expect(blocked.headers.location).toBeUndefined();

      await warmCache();
      await call('post', `/links/${link._id}/unflag`, token);
      await expectNotCached();
      expect((await visit()).headers.location).toBe('https://example.com/page');

      await warmCache();
      await call('delete', `/links/${link._id}`, token);
      await expectNotCached();
      expect((await visit()).status).toBe(404);
    });

    it('should drop every link of a deleted user from the cache', async () => {
      await Link.create({
        slug: 'second-link',
        originalUrl: 'https://example.com/second',
        shortUrl: 'http://localhost/second-link',
        userId: new Types.ObjectId(user.id),
      });
      await warmCache();
      await visit('second-link');
      expect(await CacheService.getCachedLink('second-link')).not.toBeNull();

      expect((await call('delete', `/users/${user.id}`, admins.admin.token)).status).toBe(200);
      await expectNotCached();
      expect(await CacheService.getCachedLink('second-link')).toBeNull();
      expect((await visit()).status).toBe(404);
      expect((await visit('second-link')).status).toBe(404);
    });

    it('should drop every link of a banned or unbanned user from the cache', async () => {
      const { token } = admins.admin;
      // More links than fit in one batch
      const slugs = Array.from({ length: 501 }, (_, index) => `bulk-link-${index}`);
      await Link.insertMany(
        slugs.map((slug) => ({
          slug,
          originalUrl: 'https://example.com',
          shortUrl: `http://localhost/${slug}`,
          userId: new Types.ObjectId(user.id),
        }))
      );
      const other = await Link.create({
        slug: 'other-owner',
        originalUrl: 'https://example.com',
        shortUrl: 'http://localhost/other-owner',
        userId: new Types.ObjectId(admins.support.id),
      });
      // CacheService deletes again 1.75 s after an invalidation; let that pass
      // first, or it would remove these entries instead of the call under test
      const cacheAllAgain = async (): Promise<void> => {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        await cacheAll();
        expect(await CacheService.getCachedLink(slugs[500])).not.toBeNull();
      };
      const cacheAll = async (): Promise<void> => {
        await warmCache();
        for (const slug of [...slugs, other.slug]) {
          await CacheService.setCachedLink(slug, { slug, isActive: true });
        }
      };
      const expectOnlyOtherCached = async (): Promise<void> => {
        await expectNotCached();
        const cached = [];
        for (const slug of [...slugs, other.slug]) {
          if (await CacheService.getCachedLink(slug)) cached.push(slug);
        }
        expect(cached).toEqual([other.slug]);
      };

      await cacheAll();
      expect(
        (await call('post', `/users/${user.id}/ban`, token, { reason: 'x' })).status
      ).toBe(200);
      await expectOnlyOtherCached();

      await cacheAllAgain();
      expect((await call('post', `/users/${user.id}/unban`, token)).status).toBe(200);
      await expectOnlyOtherCached();

      await cacheAllAgain();
      const bulk = await call('post', '/users/bulk-ban', token, { userIds: [user.id], reason: 'x' });
      expect(bulk.body.data.successCount).toBe(1);
      await expectOnlyOtherCached();
    });

    it('should lock out a banned user whose session is cached', async () => {
      const me = () =>
        request(app)
          .get('/api/auth/me')
          .set('Authorization', `Bearer ${user.token}`)
          .set('X-Forwarded-For', nextIp());
      expect((await me()).status).toBe(200);
      expect([...store.keys()].some((key) => key.startsWith('auth:'))).toBe(true);

      await call('post', `/users/${user.id}/ban`, admins.admin.token, { reason: 'x' });
      expect((await me()).status).toBe(403);
    });

    it('should leave no cached session of a deleted user', async () => {
      const { accessToken } = await login('user');
      expect(await meStatus(accessToken)).toBe(200);
      const cachedForUser = () =>
        [...store].filter(([key, value]) => `${key} ${value}`.includes(user.id));
      expect(cachedForUser()).not.toEqual([]);

      expect((await call('delete', `/users/${user.id}`, admins.admin.token)).status).toBe(200);
      expect(cachedForUser()).toEqual([]);
      expect(await meStatus(accessToken)).not.toBe(200);
    });

    /** Fill the owner's cached link list and account analytics as the dashboard does */
    const visitDashboard = async (): Promise<string[]> => {
      const slugs: string[] = [];
      for (const url of ['/api/links', '/api/analytics/user']) {
        const res = await request(app)
          .get(url)
          .set('Authorization', `Bearer ${user.token}`)
          .set('X-Forwarded-For', nextIp());
        expect(res.status).toBe(200);
        if (url === '/api/links') {
          slugs.push(...res.body.data.data.map(({ slug }: { slug: string }) => slug));
        }
      }
      return slugs;
    };
    const ownerKeys = async () => ({
      list: await CacheService.getUserLinksListKey(user.id, {}),
      analytics: await CacheService.getUserAnalyticsKey(user.id, 'user'),
    });

    it("should renew the owner's cached list and totals when their link changes", async () => {
      const { token } = admins.admin;
      expect(await visitDashboard()).toContain(link.slug);
      const initial = await ownerKeys();
      expect(initial.list).toBeTruthy();
      expect(initial.analytics).toBeTruthy();

      await call('post', `/links/${link._id}/flag`, token, { reason: 'malware' });
      const flagged = await ownerKeys();
      expect(flagged.list).not.toBe(initial.list);

      await call('post', `/links/${link._id}/unflag`, token);
      const unflagged = await ownerKeys();
      expect(unflagged.list).not.toBe(flagged.list);
      // Moderation does not change any click
      expect(unflagged.analytics).toBe(initial.analytics);

      expect(await visitDashboard()).toContain(link.slug);
      await call('delete', `/links/${link._id}`, token);
      const deleted = await ownerKeys();
      expect(deleted.list).not.toBe(unflagged.list);
      expect(deleted.analytics).not.toBe(initial.analytics);
      expect(await visitDashboard()).not.toContain(link.slug);
    });

    it('should leave no reachable list or analytics of a deleted user', async () => {
      await visitDashboard();
      const before = await ownerKeys();
      expect((await call('delete', `/users/${user.id}`, admins.admin.token)).status).toBe(200);

      // Entries carry the version in their key, so without it they cannot be read
      const versions = [before.list, before.analytics].map((key) => String(key).split(':').at(-2));
      const left = [...store].filter(([, value]) => versions.includes(value));
      expect(left).toEqual([]);
      const after = await ownerKeys();
      expect(after.list).not.toBe(before.list);
      expect(after.analytics).not.toBe(before.analytics);
    });

    it("should release a deleted user's custom hostnames at once", async () => {
      const domain = 'links.deleted-user.com';
      await Domain.create({
        domain,
        userId: new Types.ObjectId(user.id),
        isVerified: true,
        isActive: true,
        verificationToken: 'admin-api-domain',
      });
      invalidateDomainHostCache();
      const owned = { domain, userId: user.id };
      const foreign = { domain, userId: admins.support.id };
      expect(await isLinkServedOnHost(domain, owned)).toBe(true);
      expect(await isLinkServedOnHost(domain, foreign)).toBe(false);

      expect((await call('delete', `/users/${user.id}`, admins.admin.token)).status).toBe(200);
      expect(await isLinkServedOnHost(domain, foreign)).toBe(true);
    });

    it('should complete admin actions when the cache fails', async () => {
      const { token } = admins.admin;
      await warmCache();
      failDeletes = true;

      const flag = await call('post', `/links/${link._id}/flag`, token, { reason: 'spam' });
      expect(flag.status).toBe(200);
      expect((await call('post', `/links/${link._id}/unflag`, token)).status).toBe(200);
      const ban = await call('post', `/users/${user.id}/ban`, token, { reason: 'x' });
      expect(ban.status).toBe(200);
      expect((await call('post', `/users/${user.id}/unban`, token)).status).toBe(200);
      expect((await call('delete', `/links/${link._id}`, token)).status).toBe(200);
      expect((await call('delete', `/users/${user.id}`, token)).status).toBe(200);
      expect(await AuditLog.countDocuments()).toBe(6);
    });
  });

  describe('Active link counter', () => {
    const deleteWith = async (linksCreated: number, isActive: boolean): Promise<number> => {
      await User.updateOne({ _id: user.id }, { 'quota.linksCreated': linksCreated });
      await Link.updateOne({ _id: link._id }, { isActive });
      const res = await call('delete', `/links/${link._id}`, admins.admin.token);
      expect(res.status).toBe(200);
      return (await rawUser(user.id))?.quota.linksCreated;
    };

    it('should drop by one when an active link is deleted', async () => {
      expect(await deleteWith(3, true)).toBe(2);
    });

    it('should not change when an inactive link is deleted', async () => {
      expect(await deleteWith(3, false)).toBe(3);
    });

    it('should never go below zero', async () => {
      expect(await deleteWith(0, true)).toBe(0);
    });

    it('should drop once when the same link is deleted twice at the same time', async () => {
      await User.updateOne({ _id: user.id }, { 'quota.linksCreated': 3 });
      const responses = await Promise.all(
        [1, 2].map(() => call('delete', `/links/${link._id}`, admins.admin.token))
      );
      expect(responses.map(({ status }) => status).sort()).toEqual([200, 404]);
      expect((await rawUser(user.id))?.quota.linksCreated).toBe(2);
      expect(await AuditLog.countDocuments({ event: 'LINK_DELETED' })).toBe(1);
    });
  });

  describe('Ending sessions', () => {
    const bans: Array<[string, () => Promise<Response>]> = [
      ['ban', () => call('post', `/users/${user.id}/ban`, admins.admin.token, { reason: 'x' })],
      [
        'bulk ban',
        () => call('post', '/users/bulk-ban', admins.admin.token, { userIds: [user.id], reason: 'x' }),
      ],
    ];

    it.each(bans)('should not revive old sessions when a %s is lifted', async (_label, ban) => {
      const devices = [await login('user'), await login('user')];
      expect(await meStatus(devices[0].accessToken)).toBe(200);

      expect((await ban()).status).toBe(200);
      const unban = await call('post', `/users/${user.id}/unban`, admins.admin.token);
      expect(unban.status).toBe(200);

      for (const { accessToken, refreshToken } of devices) {
        expect(await refreshStatus(refreshToken)).toBe(401);
        expect(await meStatus(accessToken)).toBe(401);
      }
      const fresh = await login('user');
      expect(await meStatus(fresh.accessToken)).toBe(200);
      expect(await refreshStatus(fresh.refreshToken)).toBe(200);
    });

    it.each(bans)('should disconnect live sockets on a %s', async (_label, ban) => {
      const disconnect = jest.spyOn(websocketService, 'disconnectUser');
      const revoke = jest.spyOn(authService, 'revokeAllSessions');
      expect((await ban()).status).toBe(200);

      expect(revoke).toHaveBeenCalledWith(user.id);
      expect(disconnect.mock.calls[0]).toEqual([user.id, { reason: 'Account suspended' }]);
      const log = await AuditLog.findOne({ event: 'USER_BANNED' });
      expect(log?.details).toEqual({ reason: 'x', sessionsRevoked: true });
    });

    it.each(bans)('should complete a %s when ending sessions fails', async (_label, ban) => {
      jest.spyOn(authService, 'revokeAllSessions').mockRejectedValue(new Error('No database'));
      jest.spyOn(websocketService, 'disconnectUser').mockImplementation(() => {
        throw new Error('No sockets');
      });
      const res = await ban();
      expect(res.status).toBe(200);
      expect(res.body.data.failedCount ?? 0).toBe(0);

      expect(await rawUser(user.id)).toMatchObject({ isBanned: true });
      const log = await AuditLog.findOne({ event: 'USER_BANNED' });
      expect(log?.details).toEqual({ reason: 'x', sessionsRevoked: false });
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining(`sessions of user ${user.id}`),
        expect.any(Error)
      );
    });

    it('should not end any session when the ban is refused', async () => {
      const disconnect = jest.spyOn(websocketService, 'disconnectUser');
      const revoke = jest.spyOn(authService, 'revokeAllSessions');
      const { superadmin, admin } = admins;
      await call('post', `/users/${superadmin.id}/ban`, admin.token, { reason: 'x' });
      await call('delete', `/users/${superadmin.id}`, admin.token);
      expect(disconnect).not.toHaveBeenCalled();
      expect(revoke).not.toHaveBeenCalled();
    });

    it('should end sessions before and disconnect sockets after deleting a user', async () => {
      const { accessToken, refreshToken } = await login('user');
      const revoke = jest.spyOn(authService, 'revokeAllSessions');
      const remove = jest.spyOn(User, 'deleteOne');
      const disconnect = jest.spyOn(websocketService, 'disconnectUser');

      expect((await call('delete', `/users/${user.id}`, admins.admin.token)).status).toBe(200);
      expect(revoke).toHaveBeenCalledWith(user.id);
      expect(disconnect).toHaveBeenLastCalledWith(user.id, { reason: 'Account deleted' });
      const [removedAt] = remove.mock.invocationCallOrder;
      expect(revoke.mock.invocationCallOrder[0]).toBeLessThan(removedAt);
      expect(disconnect.mock.invocationCallOrder.at(-1)).toBeGreaterThan(removedAt);

      expect(await rawUser(user.id)).toBeNull();
      expect(await refreshStatus(refreshToken)).toBe(401);
      expect(await meStatus(accessToken)).not.toBe(200);
    });

    it('should delete a user even when ending sessions fails', async () => {
      jest.spyOn(authService, 'revokeAllSessions').mockRejectedValue(new Error('No database'));
      jest.spyOn(websocketService, 'disconnectUser').mockImplementation(() => {
        throw new Error('No sockets');
      });
      expect((await call('delete', `/users/${user.id}`, admins.admin.token)).status).toBe(200);
      expect(await rawUser(user.id)).toBeNull();
      expect(await AuditLog.countDocuments({ event: 'USER_DELETED' })).toBe(1);
    });
  });

  describe('Audit log', () => {
    it('should list and filter domain transfers', async () => {
      const targetId = String(new Types.ObjectId());
      const performedBy = new Types.ObjectId(admins.admin.id);
      await AuditLog.create([
        { event: 'DOMAIN_TRANSFERRED', targetType: 'domain', targetId, performedBy },
        { event: 'USER_BANNED', targetType: 'user', targetId: user.id, performedBy },
      ]);
      for (const filter of ['event=DOMAIN_TRANSFERRED', 'targetType=domain']) {
        const res = await call('get', `/audit-logs?${filter}`, admins.admin.token);
        expect(res.status).toBe(200);
        expect(res.body.data.data).toMatchObject([{ event: 'DOMAIN_TRANSFERRED', targetId }]);
      }
    });

    it('should record every mutation with its author and origin', async () => {
      const { id: adminId, token } = admins.superadmin;
      const mutate = async (method: Method, url: string, body?: object): Promise<Response> => {
        const res = await call(method, url, token, body, '203.0.113.7');
        expect(res.status).toBeLessThan(300);
        return res;
      };

      await mutate('post', `/users/${user.id}/ban`, { reason: 'x' });
      await mutate('post', `/users/${user.id}/unban`);
      await mutate('post', '/users/bulk-ban', { userIds: [user.id], reason: 'y' });
      await mutate('post', `/links/${link._id}/flag`, { reason: 'spam' });
      await mutate('post', `/links/${link._id}/unflag`);
      await mutate('delete', `/links/${link._id}`);
      await mutate('patch', `/tickets/${ticket._id}`, { status: 'resolved', adminResponse: 'Done' });
      await mutate('put', '/config/announcement', { value: 'Back at noon' });
      await mutate('put', '/config/announcement', { value: 'Back at one' });
      await mutate('delete', '/config/announcement');
      const created = await mutate('post', '/backups');
      const { backupId } = created.body.data.backup;
      await mutate('post', `/backups/${backupId}/restore`, { collections: ['system_configs'] });
      await mutate('delete', `/backups/${backupId}`);
      await mutate('delete', `/users/${user.id}`);

      const logs = await AuditLog.find().sort({ _id: 1 }).lean();
      expect(logs.map(({ event, targetId }) => [event, targetId])).toEqual([
        ['USER_BANNED', user.id],
        ['USER_UNBANNED', user.id],
        ['USER_BANNED', user.id],
        ['LINK_FLAGGED', String(link._id)],
        ['LINK_UNFLAGGED', String(link._id)],
        ['LINK_DELETED', String(link._id)],
        ['TICKET_UPDATED', String(ticket._id)],
        ['CONFIG_CREATED', 'announcement'],
        ['CONFIG_UPDATED', 'announcement'],
        ['CONFIG_DELETED', 'announcement'],
        ['BACKUP_CREATED', backupId],
        ['BACKUP_RESTORED', backupId],
        ['BACKUP_DELETED', backupId],
        ['USER_DELETED', user.id],
      ]);
      logs.forEach((log) => {
        expect(String(log.performedBy)).toBe(adminId);
        expect(log.ipAddress).toBe('203.0.113.7');
      });
    });
  });

  describe('Backups', () => {
    const createBackup = async (): Promise<{ backupId: string; directory: string }> => {
      const res = await call('post', '/backups', admins.superadmin.token, { description: 'Test' });
      expect(res.status).toBe(201);
      expect(res.body.data.backup.filePath).toBeUndefined();
      const { backupId } = res.body.data.backup;
      return { backupId, directory: path.join(backupDir, backupId) };
    };

    it('should leave credentials out of every backup file', async () => {
      const { directory } = await createBackup();
      const files = await fs.readdir(directory);
      expect(files).toHaveLength(8);

      for (const file of files) {
        expect(await fs.readFile(path.join(directory, file), 'utf-8')).not.toMatch(SECRET_PATTERN);
      }
      expect(await fs.readFile(path.join(directory, 'users.json'), 'utf-8')).toContain(
        'user@admin-api.com'
      );
    });

    it('should restore data but keep live credentials, the acting admin and the audit log', async () => {
      const { backupId } = await createBackup();
      const before = await rawUser(user.id);
      const late = await createAccount('late', { role: 'admin', isSuperAdmin: true });
      const extra = await createAccount('extra');
      await User.updateOne({ _id: user.id }, { name: 'Changed' });
      await Link.deleteMany({});

      const res = await call('post', `/backups/${backupId}/restore`, late.token, {
        dropExisting: true,
      });
      expect(res.body.data).toMatchObject({ status: 'completed', collectionsFailed: [] });

      const after = await rawUser(user.id);
      expect(after).toMatchObject({ name: 'user', password: before?.password, ...SECRETS });
      expect(after?.sessions).toEqual(before?.sessions);
      expect(await rawUser(late.id)).toMatchObject({ role: 'admin', isSuperAdmin: true });
      expect(await rawUser(extra.id)).toBeNull();
      expect(await AuditLog.countDocuments({ event: 'BACKUP_CREATED' })).toBe(1);

      // The link's password hash is gone for good, so it must not come back public
      expect(await Link.findById(link._id)).toMatchObject({
        slug: 'admin-api-link',
        isActive: false,
      });
    });

    it('should reject a modified backup file without touching live data', async () => {
      const { backupId, directory } = await createBackup();
      const file = path.join(directory, 'links.json');
      const content = await fs.readFile(file, 'utf-8');
      await fs.writeFile(file, content.replace('admin-api-link', 'admin-api-evil'));

      const res = await call('post', `/backups/${backupId}/restore`, admins.superadmin.token, {
        collections: ['links'],
        dropExisting: true,
      });
      expect(res.body.data).toMatchObject({ status: 'failed', collectionsFailed: ['links'] });
      expect(await Link.countDocuments({ slug: 'admin-api-link' })).toBe(1);
    });

    it('should answer 404 to an unknown backup', async () => {
      const { token } = admins.superadmin;
      expect((await call('delete', '/backups/backup_1_missing', token)).status).toBe(404);
      expect((await call('post', '/backups/backup_1_missing/restore', token)).status).toBe(404);
    });

    it('should refuse backup IDs that point outside the backup directory', async () => {
      const outside = path.join(tempDir, 'outside');
      await fs.mkdir(outside, { recursive: true });
      await fs.writeFile(path.join(outside, 'manifest.json'), '{}');
      await createBackup();

      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as AddressInfo;

      // Plain http, because supertest resolves dot segments before sending
      const send = (method: string, url: string): Promise<number | undefined> =>
        new Promise((resolve, reject) => {
          http
            .request(
              {
                port,
                host: '127.0.0.1',
                method,
                path: `/api/admin/backups/${url}`,
                headers: {
                  Authorization: `Bearer ${admins.superadmin.token}`,
                  'X-Forwarded-For': nextIp(),
                },
              },
              (res) => {
                res.resume();
                res.on('end', () => resolve(res.statusCode));
              }
            )
            .on('error', reject)
            .end();
        });

      try {
        const ids = [
          '..',
          '.',
          '%2e%2e',
          '..%2Foutside',
          '..%5Coutside',
          '%252e%252e%252Foutside',
          'backup_1_a%2F..%2F..%2Foutside',
          'backup_1_a%00',
          encodeURIComponent(outside),
          '%2Fetc',
          'C%3A%5CWindows',
        ];
        for (const id of ids) {
          expect([id, await send('DELETE', id)]).toEqual([id, 400]);
          expect([id, await send('POST', `${id}/restore`)]).toEqual([id, 400]);
        }
        // Unencoded slashes do not match any route
        expect(await send('DELETE', '../../outside')).toBe(404);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }

      expect(await fs.readdir(outside)).toEqual(['manifest.json']);
      expect(await fs.readdir(backupDir)).toHaveLength(1);
    });

    it('should rate limit backup operations per client', async () => {
      const ip = '198.51.100.9';
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 11; attempt++) {
        const url = '/backups/backup_1_missing/restore';
        statuses.push((await call('post', url, admins.superadmin.token, {}, ip)).status);
      }
      expect(statuses).toEqual([...Array(10).fill(404), 429]);
    });
  });
});
