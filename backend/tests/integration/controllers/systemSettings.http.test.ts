import nodeDns from 'dns';
import axios from 'axios';
import request, { Response } from 'supertest';
import app from '../../../src/app';
import AuditLog from '../../../src/models/auditLog.model';
import Link from '../../../src/models/link.model';
import SystemConfig from '../../../src/models/systemConfig.model';
import User, { ADMIN_PERMISSION_SETS } from '../../../src/models/user.model';
import { Webhook } from '../../../src/models/webhook.model';
import { authService } from '../../../src/services/auth.service';
import { oauthService } from '../../../src/services/oauth.service';
import { SETTINGS_CACHE_MS, systemSettings } from '../../../src/services/systemSettings.service';
import { clearDatabase } from '../../helpers/db.helper';

type Method = 'get' | 'post' | 'put' | 'delete';

interface Account {
  id: string;
  email: string;
  token: string;
}

const PASSWORD = 'Secret123!';
const APPLIED = ['announcement', 'maintenance_mode', 'max_webhooks_per_user', 'registration_enabled'];

// The app trusts one proxy: a client address per request keeps the rate limits apart
let requestCount = 0;
const nextIp = (): string => {
  requestCount += 1;
  return `10.1.${Math.floor(requestCount / 250)}.${(requestCount % 250) + 1}`;
};

const call = async (method: Method, url: string, as?: Account, body?: object): Promise<Response> => {
  let req = request(app)[method](url).set('X-Forwarded-For', nextIp());
  if (as) req = req.set('Authorization', `Bearer ${as.token}`);
  return body ? req.send(body) : req;
};

const createAccount = async (name: string, fields: object = {}): Promise<Account> => {
  const email = `${name}@settings-api.com`;
  const user = await User.create({ email, password: PASSWORD, name, emailVerified: true, ...fields });
  const { accessToken } = await authService.startSession(user);
  return { id: String(user._id), email, token: accessToken };
};

/** Writes a row the way another instance, or an older version, would have */
const storeDirectly = (key: string, value: unknown, type: string = typeof value) =>
  SystemConfig.collection.updateOne(
    { key },
    { $set: { key, value, type, category: 'general' } },
    { upsert: true }
  );

describe('admin settings', () => {
  let superAdmin: Account;
  let admin: Account;
  let user: Account;

  const set = (key: string, value: unknown, as = superAdmin) =>
    call('put', `/api/admin/config/${key}`, as, { value });
  const listed = async (query = ''): Promise<any[]> =>
    (await call('get', `/api/admin/config${query}`, superAdmin)).body.data.configs;
  const entry = async (key: string) => (await listed()).find((config) => config.key === key);

  // Settings apply to the whole site: a value left behind would steer the suites that run later
  afterAll(async () => {
    await clearDatabase();
    systemSettings.invalidate();
  });

  beforeEach(async () => {
    await clearDatabase();
    systemSettings.invalidate();
    [superAdmin, admin, user] = await Promise.all([
      createAccount('root', { role: 'admin', isSuperAdmin: true }),
      createAccount('admin', { role: 'admin' }),
      createAccount('user'),
    ]);
    // Outbound names resolve to a public address; the test client reaches the app itself
    jest.spyOn(nodeDns, 'lookup').mockImplementation(((host: string, options: any, callback: any) => {
      const done = typeof options === 'function' ? options : callback;
      const address = host.endsWith('example.com') ? '93.184.216.34' : '127.0.0.1';
      setImmediate(() => (options?.all ? done(null, [{ address, family: 4 }]) : done(null, address, 4)));
    }) as never);
  });

  describe('GET /api/admin/config', () => {
    it('lists every setting the server applies, with its default, before anything is stored', async () => {
      const configs = await listed();
      expect(configs.map((config) => config.key).sort()).toEqual(APPLIED);
      expect(Object.fromEntries(configs.map((config) => [config.key, config.value]))).toEqual({
        maintenance_mode: false,
        registration_enabled: true,
        announcement: '',
        max_webhooks_per_user: 10,
      });
      for (const config of configs) {
        expect(config).toMatchObject({ applied: true, isDefault: true, defaultValue: config.value });
        expect(config.description.length).toBeGreaterThan(20);
        expect(['string', 'number', 'boolean']).toContain(config.type);
        expect(config._id).toBeUndefined();
      }
    });

    it('shows the stored value, and who stored it', async () => {
      await set('announcement', 'Back at noon');
      expect(await entry('announcement')).toMatchObject({
        _id: expect.any(String),
        value: 'Back at noon',
        type: 'string',
        category: 'general',
        applied: true,
        isDefault: false,
        defaultValue: '',
        updatedBy: superAdmin.id,
        updatedAt: expect.any(String),
      });
    });

    it('marks what an earlier version stored as not applied', async () => {
      await storeDirectly('max_links', 100);
      expect(await entry('max_links')).toMatchObject({ value: 100, type: 'number', applied: false });
      expect((await entry('max_links')).isDefault).toBeUndefined();
    });

    it('shows the default for a stored value the setting cannot have', async () => {
      await storeDirectly('maintenance_mode', 'yes');
      expect(await entry('maintenance_mode')).toMatchObject({
        value: false,
        type: 'boolean',
        applied: true,
        isDefault: true,
        storedValueIgnored: true,
      });
    });

    it('can be narrowed to a category', async () => {
      await storeDirectly('max_links', 100);
      await SystemConfig.collection.updateOne({ key: 'max_links' }, { $set: { category: 'limits' } });
      expect((await listed('?category=limits')).map((config) => config.key)).toEqual([
        'max_links',
        'max_webhooks_per_user',
      ]);
      expect((await listed('?category=system')).map((config) => config.key)).toEqual(['maintenance_mode']);
    });

    it('is for admins who may read the configuration', async () => {
      const support = await createAccount('support', {
        role: 'admin',
        adminPermissions: [...ADMIN_PERMISSION_SETS.support],
      });
      expect((await call('get', '/api/admin/config', admin)).status).toBe(200);
      expect((await call('get', '/api/admin/config', support)).status).toBe(403);
      expect((await call('get', '/api/admin/config', user)).status).toBe(403);
      expect((await call('get', '/api/admin/config')).status).toBe(401);
    });
  });

  describe('PUT /api/admin/config/:key', () => {
    it('stores a valid value and records the change', async () => {
      const created = await set('max_webhooks_per_user', 3);
      expect(created.status).toBe(200);
      expect(created.body.data.config).toMatchObject({
        key: 'max_webhooks_per_user',
        value: 3,
        type: 'number',
        category: 'limits',
        applied: true,
        isDefault: false,
        defaultValue: 10,
      });
      expect((await set('max_webhooks_per_user', 5)).body.data.config.value).toBe(5);

      const audit = await AuditLog.find({ targetId: 'max_webhooks_per_user' }).sort({ createdAt: 1, _id: 1 }).lean();
      expect(audit.map(({ event, details }) => [event, details])).toEqual([
        ['CONFIG_CREATED', { newValue: 3 }],
        ['CONFIG_UPDATED', { oldValue: 3, newValue: 5 }],
      ]);
      expect(String(audit[0].performedBy)).toBe(superAdmin.id);
    });

    it.each<[string, unknown]>([
      ['maintenance_mode', 'true'],
      ['maintenance_mode', 1],
      ['registration_enabled', 'off'],
      ['announcement', 12],
      ['announcement', 'x'.repeat(501)],
      ['max_webhooks_per_user', -1],
      ['max_webhooks_per_user', 2.5],
      ['max_webhooks_per_user', 101],
      ['max_webhooks_per_user', '7'],
    ])('refuses %s = %p', async (key, value) => {
      const res = await set(key, value);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_SETTING_VALUE');
      expect(await SystemConfig.countDocuments()).toBe(0);
      expect(await AuditLog.countDocuments()).toBe(0);
    });

    it('refuses a declared type that is not the type of the setting', async () => {
      const res = await call('put', '/api/admin/config/maintenance_mode', superAdmin, { value: true, type: 'string' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_SETTING_VALUE');
      const same = await call('put', '/api/admin/config/maintenance_mode', superAdmin, { value: false, type: 'boolean' });
      expect(same.status).toBe(200);
    });

    it('refuses a setting the server does not apply, new or stored by an earlier version', async () => {
      await storeDirectly('max_links', 100);
      for (const key of ['max_links', 'new_feature_flag']) {
        const res = await set(key, 5);
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('UNKNOWN_SETTING');
        expect(res.body.error.message).toContain('maintenance_mode');
      }
      expect((await SystemConfig.findOne({ key: 'max_links' }))?.value).toBe(100);
      expect(await SystemConfig.countDocuments()).toBe(1);
    });

    it('keeps the description and the category the server gives the setting', async () => {
      const res = await call('put', '/api/admin/config/announcement', superAdmin, {
        value: '  Hello  ',
        description: 'Mine',
        category: 'payments',
      });
      expect(res.body.data.config).toMatchObject({ value: 'Hello', category: 'general' });
      expect(res.body.data.config.description).not.toBe('Mine');
      expect((await SystemConfig.findOne({ key: 'announcement' }))?.value).toBe('Hello');
    });

    it('replaces a row of another type left by an earlier version', async () => {
      await storeDirectly('maintenance_mode', 'yes');
      expect((await set('maintenance_mode', false)).status).toBe(200);
      expect(await SystemConfig.findOne({ key: 'maintenance_mode' }).lean()).toMatchObject({
        value: false,
        type: 'boolean',
        category: 'system',
      });
    });

    it('is for admins who may change the configuration', async () => {
      expect((await set('announcement', 'Hi', admin)).status).toBe(403);
      expect((await set('announcement', 'Hi', user)).status).toBe(403);
      expect(await SystemConfig.countDocuments()).toBe(0);
    });
  });

  describe('DELETE /api/admin/config/:key', () => {
    it('puts a setting back to its default and records it', async () => {
      await set('registration_enabled', false);
      const res = await call('delete', '/api/admin/config/registration_enabled', superAdmin);
      expect(res.status).toBe(200);
      expect(res.body.data.config).toMatchObject({ key: 'registration_enabled', value: true, isDefault: true });
      expect(await SystemConfig.countDocuments()).toBe(0);
      expect((await call('get', '/api/settings/public')).body.data.registrationEnabled).toBe(true);

      const audit = await AuditLog.findOne({ event: 'CONFIG_DELETED' }).lean();
      expect(audit).toMatchObject({ targetId: 'registration_enabled', targetType: 'config', details: { oldValue: false } });
    });

    it('removes what an earlier version stored', async () => {
      await storeDirectly('max_links', 100);
      const res = await call('delete', '/api/admin/config/max_links', superAdmin);
      expect(res.status).toBe(200);
      expect(res.body.data.config).toBeNull();
      expect(await entry('max_links')).toBeUndefined();
    });

    it('answers 404 when nothing is stored under the key', async () => {
      for (const key of ['announcement', 'never_stored']) {
        const res = await call('delete', `/api/admin/config/${key}`, superAdmin);
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe('CONFIG_NOT_FOUND');
      }
      expect((await call('delete', '/api/admin/config/BAD KEY', superAdmin)).status).toBe(400);
      expect(await AuditLog.countDocuments()).toBe(0);
    });

    it('is for admins who may change the configuration', async () => {
      await set('announcement', 'Hi');
      expect((await call('delete', '/api/admin/config/announcement', admin)).status).toBe(403);
      expect((await call('delete', '/api/admin/config/announcement', user)).status).toBe(403);
      expect((await call('delete', '/api/admin/config/announcement')).status).toBe(401);
      expect(await SystemConfig.countDocuments()).toBe(1);
    });
  });

  describe('maintenance mode', () => {
    // Every row has its body: a shorter row would make Jest pass its own callback
    const CLOSED: Array<[Method, string, object | undefined]> = [
      ['get', '/api/links', undefined],
      ['post', '/api/links/shorten', { originalUrl: 'https://example.org/page' }],
      ['get', '/api/domains', undefined],
      ['get', '/api/webhooks', undefined],
      ['get', '/api/analytics/overview', undefined],
      ['post', '/api/auth/register', { email: 'new@settings-api.com', password: PASSWORD, name: 'New' }],
      ['post', '/api/auth/forgot-password', { email: 'user@settings-api.com' }],
      ['get', '/api/no-such-route', undefined],
    ];

    it('is off unless switched on', async () => {
      expect((await call('get', '/api/links', user)).status).toBe(200);
    });

    it.each(CLOSED)('answers 503 to %s %s', async (method, path, body) => {
      await set('maintenance_mode', true);
      const res = await call(method, path, user, body);
      expect(res.status).toBe(503);
      expect(res.body).toEqual({
        success: false,
        error: { code: 'MAINTENANCE_MODE', message: expect.stringMatching(/maintenance/i) },
      });
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      expect(await User.countDocuments({ email: 'new@settings-api.com' })).toBe(0);
    });

    it('closes the API to admins too, outside the console', async () => {
      await set('maintenance_mode', true);
      expect((await call('get', '/api/links', superAdmin)).status).toBe(503);
    });

    it('leaves signing in, the console, health checks and public settings open', async () => {
      await Link.create({
        slug: 'promo',
        originalUrl: 'https://example.org/landing',
        shortUrl: 'http://localhost:5000/promo',
        userId: user.id,
      });
      const open: Array<[Method, string, Account?, object?]> = [
        ['get', '/api/health'],
        ['get', '/api/live'],
        ['get', '/api/settings/public'],
        ['post', '/api/auth/login', undefined, { email: user.email, password: PASSWORD }],
        ['get', '/api/auth/me', user],
        ['post', '/api/auth/refresh-token', undefined, {}],
        ['post', '/api/auth/logout'],
        ['get', '/api/auth/oauth/urls'],
        ['get', '/api/admin/me', superAdmin],
        ['get', '/api/admin/config', superAdmin],
        ['get', '/api/admin/users', superAdmin],
        ['post', '/api/payments/webhook', undefined, {}],
        ['get', '/api/links/preview/promo'],
      ];
      const answers = async () => {
        const all = [];
        for (const [method, path, as, body] of open) {
          const res = await call(method, path, as, body);
          all.push(`${method} ${path} ${res.status} ${res.body?.error?.code ?? ''}`.trim());
        }
        return all;
      };
      const before = await answers();
      await set('maintenance_mode', true);
      const during = await answers();

      // Each answers as it does on any other day
      expect(during).toEqual(before);
      expect(during.join('\n')).not.toContain('MAINTENANCE_MODE');
      expect(during.slice(0, 5)).toEqual([
        'get /api/health 200',
        'get /api/live 200',
        'get /api/settings/public 200',
        'post /api/auth/login 200',
        'get /api/auth/me 200',
      ]);
    });

    it('keeps short links redirecting', async () => {
      await Link.create({
        slug: 'promo',
        originalUrl: 'https://example.org/landing',
        shortUrl: 'http://localhost:5000/promo',
        userId: user.id,
      });
      await set('maintenance_mode', true);
      const res = await call('get', '/promo');
      expect(res.status).toBeGreaterThanOrEqual(300);
      expect(res.status).toBeLessThan(400);
      expect(res.headers.location).toBe('https://example.org/landing');
    });

    it('starts and ends at once on the instance where an admin changes it', async () => {
      expect((await set('maintenance_mode', true)).status).toBe(200);
      expect((await call('get', '/api/links', user)).status).toBe(503);
      expect((await call('get', '/api/settings/public')).body.data.maintenanceMode).toBe(true);

      expect((await set('maintenance_mode', false)).status).toBe(200);
      expect((await call('get', '/api/links', user)).status).toBe(200);
    });

    it('reaches an instance that was not told within the cache time, without a restart', async () => {
      expect((await call('get', '/api/links', user)).status).toBe(200);
      await storeDirectly('maintenance_mode', true);
      expect((await call('get', '/api/links', user)).status).toBe(200);

      const later = Date.now() + SETTINGS_CACHE_MS;
      jest.spyOn(Date, 'now').mockImplementation(() => later);
      expect((await call('get', '/api/links', user)).status).toBe(503);
    });

    it('is applied again after a backup of the settings is restored', async () => {
      await set('maintenance_mode', true);
      const backup = await call('post', '/api/admin/backups', superAdmin, {});
      expect(backup.status).toBe(201);
      await set('maintenance_mode', false);
      expect((await call('get', '/api/links', user)).status).toBe(200);

      const { backupId } = backup.body.data.backup ?? backup.body.data;
      const restored = await call('post', `/api/admin/backups/${backupId}/restore`, superAdmin, {
        collections: ['system_configs'],
        dropExisting: true,
      });
      expect(restored.status).toBe(200);
      expect((await call('get', '/api/links', user)).status).toBe(503);
      await call('delete', `/api/admin/backups/${backupId}`, superAdmin);
    });
  });

  describe('registration', () => {
    const register = (email = 'new@settings-api.com') =>
      call('post', '/api/auth/register', undefined, { email, password: PASSWORD, name: 'New Person' });
    const googleSignIn = (email: string) => {
      jest.spyOn(axios, 'post').mockResolvedValue({ data: { access_token: 'provider-token' } });
      jest.spyOn(axios, 'get').mockResolvedValue({
        data: { id: 'g-1', email, verified_email: true, name: 'Via Google' },
      });
      return oauthService.handleGoogleCallback('code');
    };

    it('is open unless closed', async () => {
      expect((await register()).status).toBe(201);
    });

    it('refuses new accounts while closed, with the same answer for a known address', async () => {
      await set('registration_enabled', false);
      const [fresh, known] = [await register(), await register(user.email)];

      expect(fresh.status).toBe(403);
      expect(fresh.body.error).toEqual({ code: 'REGISTRATION_CLOSED', message: expect.any(String) });
      expect(known.body).toEqual(fresh.body);
      expect(await User.countDocuments({ email: 'new@settings-api.com' })).toBe(0);
    });

    it('lets existing accounts sign in while closed', async () => {
      await set('registration_enabled', false);
      const res = await call('post', '/api/auth/login', undefined, { email: user.email, password: PASSWORD });
      expect(res.status).toBe(200);
    });

    it('refuses a new account through a sign-in provider while closed, not an existing one', async () => {
      await set('registration_enabled', false);
      await expect(googleSignIn('stranger@settings-api.com')).rejects.toMatchObject({
        statusCode: 403,
        code: 'REGISTRATION_CLOSED',
      });
      expect(await User.countDocuments({ email: 'stranger@settings-api.com' })).toBe(0);

      const { user: existing } = await googleSignIn(user.email);
      expect(String(existing._id)).toBe(user.id);
    });

    it('opens again when the setting is switched back or removed', async () => {
      await set('registration_enabled', false);
      expect((await register()).status).toBe(403);
      await call('delete', '/api/admin/config/registration_enabled', superAdmin);
      expect((await register()).status).toBe(201);
      await expect(googleSignIn('stranger@settings-api.com')).resolves.toMatchObject({
        user: { email: 'stranger@settings-api.com' },
      });
    });
  });

  describe('GET /api/settings/public', () => {
    it('tells anyone what the interface needs to know, and nothing else', async () => {
      const res = await call('get', '/api/settings/public');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        success: true,
        data: { maintenanceMode: false, registrationEnabled: true, announcement: '' },
      });
    });

    it('carries the announcement and the switches as they are now', async () => {
      await set('announcement', 'Maintenance on Sunday <b>02:00</b> UTC');
      await set('registration_enabled', false);
      await set('max_webhooks_per_user', 3);
      expect((await call('get', '/api/settings/public')).body.data).toEqual({
        maintenanceMode: false,
        registrationEnabled: false,
        announcement: 'Maintenance on Sunday <b>02:00</b> UTC',
      });

      await set('announcement', '');
      expect((await call('get', '/api/settings/public')).body.data.announcement).toBe('');
    });
  });

  describe('the number of webhooks per account', () => {
    const webhook = (name: string) => ({ name, url: 'https://hooks.example.com/in', events: ['link.created'] });
    const create = (name: string) => call('post', '/api/webhooks', user, webhook(name));
    const fill = (count: number) =>
      Webhook.insertMany(
        Array.from({ length: count }, (_, i) => ({ userId: user.id, secret: `s${i}`, ...webhook(`w${i}`) }))
      );

    it('is ten unless set', async () => {
      await fill(9);
      expect((await create('tenth')).status).toBe(201);
      const res = await create('eleventh');
      expect(res.status).toBe(400);
      expect(res.body.error).toEqual({
        code: 'WEBHOOK_LIMIT_REACHED',
        message: 'Maximum number of webhooks (10) reached',
      });
    });

    it('follows the setting, up and down', async () => {
      await set('max_webhooks_per_user', 2);
      expect((await create('one')).status).toBe(201);
      expect((await create('two')).status).toBe(201);
      const third = await create('three');
      expect(third.status).toBe(400);
      expect(third.body.error.message).toBe('Maximum number of webhooks (2) reached');

      await set('max_webhooks_per_user', 3);
      expect((await create('three')).status).toBe(201);
    });

    it('keeps the webhooks that exist when it is lowered, and allows none at 0', async () => {
      await fill(4);
      await set('max_webhooks_per_user', 0);
      expect((await create('more')).status).toBe(400);
      const list = await call('get', '/api/webhooks', user);
      expect(list.body.data.webhooks).toHaveLength(4);
    });

    it('counts each account on its own', async () => {
      await set('max_webhooks_per_user', 1);
      await fill(1);
      expect((await call('post', '/api/webhooks', admin, webhook('theirs'))).status).toBe(201);
    });
  });
});
