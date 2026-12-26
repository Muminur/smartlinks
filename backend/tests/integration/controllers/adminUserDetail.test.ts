import request from 'supertest';
import mongoose, { Types } from 'mongoose';
import app from '../../../src/app';
import Analytics from '../../../src/models/analytics.model';
import Domain from '../../../src/models/domain.model';
import Link from '../../../src/models/link.model';
import User from '../../../src/models/user.model';
import { authService } from '../../../src/services/auth.service';
import { getPlanLimits } from '../../../src/services/planSeed.service';
import { subscriptionService } from '../../../src/services/subscription.service';
import { systemSettings } from '../../../src/services/systemSettings.service';
import { hashIp } from '../../../src/utils/analytics.utils';
import { clearDatabase } from '../../helpers/db.helper';

const DAY_MS = 24 * 60 * 60 * 1000;
const STALE = ['clicksTracked', 'domainsUsed', 'linksLimit', 'clicksLimit', 'domainsLimit'];

/** A plan limit as the API gives it: -1 for none */
const apiLimit = (limit: number) => (Number.isFinite(limit) ? limit : -1);

describe('GET /api/admin/users/:id', () => {
  let adminToken: string;
  let requestCount = 0;

  const createUser = async (name: string, fields: Record<string, unknown> = {}) =>
    User.create({ email: `${name}@user-detail.com`, password: 'Secret123!', name, emailVerified: true, ...fields });
  const detail = async (userId: unknown) => {
    requestCount += 1;
    const res = await request(app)
      .get(`/api/admin/users/${String(userId)}`)
      .set('X-Forwarded-For', `10.2.0.${(requestCount % 250) + 1}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    return res.body.data;
  };
  /** Stored copies that nothing keeps up to date, as old accounts have them */
  const leaveStaleCopies = (userId: unknown) =>
    User.collection.updateOne(
      { _id: userId as Types.ObjectId },
      {
        $set: {
          'quota.clicksTracked': 999,
          'quota.domainsUsed': 7,
          'quota.linksLimit': 5,
          'quota.clicksLimit': 5,
          'quota.domainsLimit': 5,
        },
      }
    );

  beforeEach(async () => {
    await clearDatabase();
    systemSettings.invalidate();
    const admin = await createUser('root', { role: 'admin', isSuperAdmin: true });
    adminToken = (await authService.startSession(admin)).accessToken;
  });

  it('reports what the account uses now, against the limits of its plan', async () => {
    const periodEnd = new Date(Date.now() + 20 * DAY_MS);
    const user = await createUser('pro', {
      plan: { type: 'pro', startDate: new Date(Date.now() - 10 * DAY_MS), endDate: periodEnd, autoRenew: true },
      quota: { linksCreated: 2 },
    });
    await leaveStaleCopies(user._id);
    const links = await Link.insertMany(
      ['one', 'two', 'old'].map((slug) => ({
        slug,
        originalUrl: `https://example.org/${slug}`,
        shortUrl: `http://localhost:5000/${slug}`,
        userId: user._id,
        clicks: slug === 'old' ? 40 : 1,
        isActive: slug !== 'old',
      }))
    );
    const click = (daysAgo: number) =>
      Analytics.create({
        linkId: links[0]._id,
        userId: user._id,
        ip: hashIp('8.8.8.8'),
        timestamp: new Date(Date.now() - daysAgo * DAY_MS),
        device: { type: 'desktop' },
      });
    await Promise.all([click(1), click(2), click(3), click(30)]);
    await Domain.create({ domain: 'go.user-detail.com', userId: user._id, verificationToken: 't1' });

    const data = await detail(user._id);
    const limits = getPlanLimits('pro');

    expect(data.usage).toEqual({
      links: { used: 2, limit: apiLimit(limits.linksLimit), percentage: expect.any(Number) },
      // Only the clicks of the running period count
      clicks: { used: 3, limit: apiLimit(limits.clicksLimit), percentage: expect.any(Number) },
      domains: { used: 1, limit: apiLimit(limits.customDomains), percentage: expect.any(Number) },
      periodStart: expect.any(String),
      periodEnd: periodEnd.toISOString(),
      nextBillingDate: periodEnd.toISOString(),
      daysRemaining: expect.any(Number),
    });
    expect(data.plan).toEqual({
      type: 'pro',
      storedType: 'pro',
      isExpired: false,
      startDate: expect.any(String),
      endDate: periodEnd.toISOString(),
      autoRenew: true,
    });
    // The totals over all time are still there
    expect(data.stats).toEqual({ links: 3, clicks: 42 });
  });

  it('is the same usage the account sees for itself', async () => {
    const user = await createUser('business', {
      plan: { type: 'business', endDate: new Date(Date.now() + 5 * DAY_MS) },
      quota: { linksCreated: 4 },
    });
    const { plan, ...own } = await subscriptionService.getUsageStatistics(String(user._id));
    const data = await detail(user._id);
    expect(data.usage).toEqual(JSON.parse(JSON.stringify(own)));
    expect(data.plan.type).toBe(plan);
  });

  it('no longer returns the stored copies that nothing keeps up to date', async () => {
    const user = await createUser('stale', { quota: { linksCreated: 1 } });
    await leaveStaleCopies(user._id);

    const { user: returned } = await detail(user._id);
    expect(returned.quota).toEqual({ linksCreated: 1 });
    for (const field of STALE) {
      expect(returned.quota).not.toHaveProperty(field);
    }
    expect(returned).toMatchObject({ _id: String(user._id), email: 'stale@user-detail.com', name: 'stale' });
    expect(returned.plan).toMatchObject({ type: 'free' });
  });

  it('shows a paid plan whose access has ended as Free, with the date it ended', async () => {
    const ended = new Date(Date.now() - 3 * DAY_MS);
    const user = await createUser('lapsed', {
      plan: { type: 'business', endDate: ended, autoRenew: false },
      quota: { linksCreated: 30 },
    });
    await Domain.create({ domain: 'kept.user-detail.com', userId: user._id, verificationToken: 't2' });

    const data = await detail(user._id);
    const free = getPlanLimits('free');
    expect(data.plan).toMatchObject({
      type: 'free',
      storedType: 'business',
      isExpired: true,
      endDate: ended.toISOString(),
      autoRenew: false,
    });
    expect(data.usage.links).toMatchObject({ used: 30, limit: apiLimit(free.linksLimit) });
    expect(data.usage.domains).toEqual({ used: 1, limit: 0, percentage: 100 });
    // What the account record says is untouched
    expect(data.user.plan.type).toBe('business');
  });

  it('keeps a renewing plan through the grace period after its end date', async () => {
    const user = await createUser('renewing', {
      plan: { type: 'pro', endDate: new Date(Date.now() - DAY_MS), autoRenew: true },
    });
    expect((await detail(user._id)).plan).toMatchObject({ type: 'pro', storedType: 'pro', isExpired: false });
  });

  it('gives -1 for limits a plan does not have', async () => {
    const user = await createUser('enterprise', { plan: { type: 'enterprise' } });
    const { usage, plan } = await detail(user._id);
    expect(plan).toMatchObject({ type: 'enterprise', isExpired: false, endDate: null });
    expect([usage.links.limit, usage.clicks.limit, usage.domains.limit]).toEqual([-1, -1, -1]);
    expect(usage.links.percentage).toBe(0);
  });

  it('never returns credentials, and answers 404 for an account that does not exist', async () => {
    const user = await createUser('plain', { refreshToken: 'refresh-token-value', twoFactorSecret: 'totp-value' });
    const text = JSON.stringify(await detail(user._id));
    expect(text).not.toMatch(/refresh-token-value|totp-value|"password"|\$2[aby]\$/);

    const res = await request(app)
      .get(`/api/admin/users/${String(new Types.ObjectId())}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(404);
  });
});

describe('GET /api/admin/users', () => {
  let adminToken: string;
  let requestCount = 0;

  const PLANS = ['free', 'pro', 'business', 'enterprise'] as const;
  const daysFromNow = (days: number) => new Date(Date.now() + days * DAY_MS);
  const createUser = async (name: string, plan?: Record<string, unknown>) =>
    User.create({
      email: `${name}@user-list.com`,
      password: 'Secret123!',
      name,
      emailVerified: true,
      ...(plan && { plan: { startDate: daysFromNow(-40), ...plan } }),
    });
  const get = async (path: string) => {
    requestCount += 1;
    const res = await request(app)
      .get(path)
      .set('X-Forwarded-For', `10.3.0.${(requestCount % 250) + 1}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    return res.body.data;
  };
  /** The answer holds the rows as `data` and the page as `pagination` */
  const list = (query = '') => get(`/api/admin/users?limit=50${query}`);
  const names = (rows: Array<{ name: string }>) => rows.map((row) => row.name).sort();

  /** Name, plan on record, plan in force */
  const ACCOUNTS: Array<[string, Record<string, unknown> | undefined, string, boolean]> = [
    ['never-paid', undefined, 'free', false],
    ['pro-running', { type: 'pro', endDate: daysFromNow(20), autoRenew: true }, 'pro', false],
    ['pro-ended', { type: 'pro', endDate: daysFromNow(-1), autoRenew: false }, 'free', true],
    // A renewal may be confirmed late: a renewing plan keeps its access for a week
    ['pro-in-grace', { type: 'pro', endDate: daysFromNow(-3), autoRenew: true }, 'pro', false],
    ['pro-past-grace', { type: 'pro', endDate: daysFromNow(-8), autoRenew: true }, 'free', true],
    ['business-open-ended', { type: 'business', endDate: null, autoRenew: false }, 'business', false],
    ['business-ended', { type: 'business', endDate: daysFromNow(-30), autoRenew: false }, 'free', true],
    ['enterprise-ends-today', { type: 'enterprise', endDate: new Date(Date.now() + 60_000), autoRenew: false }, 'enterprise', false],
    ['enterprise-just-ended', { type: 'enterprise', endDate: new Date(Date.now() - 60_000), autoRenew: false }, 'free', true],
  ];

  beforeEach(async () => {
    await clearDatabase();
    systemSettings.invalidate();
    const admin = await User.create({
      email: 'root@user-list.com',
      password: 'Secret123!',
      name: 'root',
      emailVerified: true,
      role: 'admin',
      isSuperAdmin: true,
    });
    adminToken = (await authService.startSession(admin)).accessToken;
    for (const [name, plan] of ACCOUNTS) {
      await createUser(name, plan);
    }
  });

  it('gives each row the plan in force, next to the plan on record', async () => {
    const { data, pagination } = await list();
    expect(pagination.totalItems).toBe(ACCOUNTS.length + 1);

    const rows = new Map<string, any>(data.map((row: any) => [row.name, row]));
    for (const [name, plan, inForce, isExpired] of ACCOUNTS) {
      const row = rows.get(name);
      expect([name, row.effectivePlan]).toEqual([name, { type: inForce, isExpired }]);
      // The plan on record is as it was
      expect([name, row.plan.type]).toEqual([name, plan?.type ?? 'free']);
    }
    expect(rows.get('root').effectivePlan).toEqual({ type: 'free', isExpired: false });

    // A row is the account as before, with one more field
    const row = rows.get('pro-ended');
    expect(row).toMatchObject({
      _id: expect.any(String),
      email: 'pro-ended@user-list.com',
      name: 'pro-ended',
      role: 'user',
      plan: { type: 'pro', autoRenew: false, endDate: expect.any(String), startDate: expect.any(String) },
      effectivePlan: { type: 'free', isExpired: true },
      createdAt: expect.any(String),
    });
    for (const secret of ['password', 'refreshToken', 'sessions', 'twoFactorSecret', 'resetPasswordToken']) {
      expect(row).not.toHaveProperty(secret);
    }
  });

  it('says what the page of the account says', async () => {
    const { data } = await list();
    for (const row of data) {
      const { plan } = await get(`/api/admin/users/${row._id}`);
      expect([row.name, row.effectivePlan]).toEqual([row.name, { type: plan.type, isExpired: plan.isExpired }]);
      expect(row.plan.type).toBe(plan.storedType);
    }
  });

  it('reads nothing more from the database for ten rows than for one', async () => {
    const operations: string[] = [];
    mongoose.set('debug', (collection: string, method: string) => operations.push(`${collection}.${method}`));
    try {
      const one = await get('/api/admin/users?limit=1');
      const forOne = operations.splice(0);
      const ten = await get('/api/admin/users?limit=10');
      const forTen = operations.splice(0);

      expect([one.data.length, ten.data.length]).toEqual([1, 10]);
      expect(forTen).toEqual(forOne);
      expect(forOne.filter((operation) => operation === 'users.find')).toHaveLength(1);
    } finally {
      mongoose.set('debug', false);
    }
  });

  it('filters by the plan in force, so that every row shows the plan that was asked for', async () => {
    const expected: Record<string, string[]> = { free: ['root'], pro: [], business: [], enterprise: [] };
    for (const [name, , inForce] of ACCOUNTS) expected[inForce].push(name);

    const listed: string[] = [];
    for (const plan of PLANS) {
      const { data, pagination } = await list(`&planType=${plan}`);
      expect([plan, names(data)]).toEqual([plan, expected[plan].sort()]);
      expect(pagination.totalItems).toBe(expected[plan].length);
      expect(new Set(data.map((row: any) => row.effectivePlan.type))).toEqual(new Set([plan]));
      listed.push(...names(data));
    }
    // Every account is under exactly one plan
    expect(listed.sort()).toEqual(['root', ...ACCOUNTS.map(([name]) => name)].sort());
  });

  it('combines the plan with the other filters', async () => {
    expect(names((await list('&planType=free&search=pro-')).data)).toEqual(['pro-ended', 'pro-past-grace']);
    expect(names((await list('&planType=pro&search=pro-')).data)).toEqual(['pro-in-grace', 'pro-running']);
    expect(names((await list('&planType=free&role=admin')).data)).toEqual(['root']);
    expect((await list('&planType=pro&role=admin')).data).toEqual([]);

    await User.updateOne({ name: 'pro-ended' }, { isBanned: true });
    expect(names((await list('&planType=free&isBanned=true')).data)).toEqual(['pro-ended']);
    expect((await list('&planType=pro&isBanned=true')).data).toEqual([]);
  });

  it('counts the users of each plan the way the list filters them', async () => {
    const { byPlan } = (await get('/api/admin/stats')).users;
    for (const plan of PLANS) {
      expect([plan, byPlan[plan]]).toEqual([plan, (await list(`&planType=${plan}`)).pagination.totalItems]);
    }
    expect(byPlan).toEqual({ free: 6, pro: 2, business: 1, enterprise: 1 });
  });
});
