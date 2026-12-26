import { Types } from 'mongoose';
import Analytics from '../../../src/models/analytics.model';
import Domain from '../../../src/models/domain.model';
import PaymentLog from '../../../src/models/paymentLog.model';
import Plan from '../../../src/models/plan.model';
import User, { IUserDocument } from '../../../src/models/user.model';
import { paymentService } from '../../../src/services/payment.service';
import { DEFAULT_PLANS } from '../../../src/services/planSeed.service';
import { subscriptionService } from '../../../src/services/subscription.service';
import { clearDatabase } from '../../helpers/db.helper';

const DAY_MS = 24 * 60 * 60 * 1000;
const daysFromNow = (days: number): Date => new Date(Date.now() + days * DAY_MS);

let sequence = 0;

const createUser = (plan: object = {}, quota: object = {}): Promise<IUserDocument> =>
  User.create({
    name: 'Usage User',
    email: `usage-${Date.now()}-${++sequence}@example.com`,
    password: 'Test123456',
    plan,
    quota,
  } as Partial<IUserDocument>) as Promise<IUserDocument>;

const addClicks = async (userId: unknown, timestamps: Date[]): Promise<void> => {
  await Analytics.collection.insertMany(
    timestamps.map((timestamp) => ({ userId, linkId: new Types.ObjectId(), timestamp }))
  );
};

const addDomain = (userId: unknown, isVerified: boolean): Promise<unknown> =>
  Domain.create({ domain: `usage-${++sequence}.example.com`, userId, isVerified });

describe('Subscription usage', () => {
  beforeEach(clearDatabase);
  afterAll(clearDatabase);

  it('counts the clicks and domains of the user, and ignores the counters and limits stored with them', async () => {
    const user = await createUser(
      { type: 'business', startDate: daysFromNow(-10), endDate: daysFromNow(20), autoRenew: true },
      { linksCreated: 3, linksLimit: 10, clicksTracked: 99, clicksLimit: 4, domainsUsed: 9, domainsLimit: 3 }
    );
    const other = await createUser();
    await addClicks(user._id, [daysFromNow(-1), daysFromNow(-9), daysFromNow(-11)]);
    await addClicks(other._id, [daysFromNow(-1)]);
    await addDomain(user._id, true);
    await addDomain(user._id, false);
    await addDomain(other._id, true);

    const usage = await subscriptionService.getUsageStatistics(String(user._id));

    // The limits are those of the plan table, which is what the server enforces
    expect(usage).toMatchObject({
      links: { used: 3, limit: 10000, percentage: 0 },
      clicks: { used: 2, limit: 500000, percentage: 0 },
      domains: { used: 2, limit: 10, percentage: 20 },
      plan: 'business',
      periodStart: user.plan.startDate,
    });
    expect(Object.keys(usage).sort()).toEqual(
      ['clicks', 'daysRemaining', 'domains', 'links', 'nextBillingDate', 'periodEnd', 'periodStart', 'plan']
    );
  });

  it.each([
    ['2024-01-31T10:00:00Z', '2024-03-15T00:00:00Z', '2024-02-29T10:00:00.000Z'],
    ['2024-01-31T10:00:00Z', '2024-03-31T11:00:00Z', '2024-03-31T10:00:00.000Z'],
    ['2023-06-20T10:00:00Z', '2024-01-05T00:00:00Z', '2023-12-20T10:00:00.000Z'],
    ['2024-05-01T10:00:00Z', '2024-05-01T10:00:00Z', '2024-05-01T10:00:00.000Z'],
  ])('starts a new month for a free plan begun %s when it is %s', async (startDate, now, expected) => {
    const user = await createUser({ type: 'free', startDate: new Date(startDate) });
    const start = new Date(expected).getTime();
    await addClicks(user._id, [new Date(start - 1), new Date(start)]);

    jest.useFakeTimers({ now: new Date(now), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'performance', 'hrtime'] });
    try {
      const usage = await subscriptionService.getUsageStatistics(String(user._id));
      expect(usage.periodStart.toISOString()).toBe(expected);
      expect(usage.clicks.used).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps counting when a renewal was paid before the current period ended', async () => {
    const user = await createUser({
      type: 'pro',
      startDate: daysFromNow(3),
      endDate: daysFromNow(33),
      autoRenew: true,
    });
    await addClicks(user._id, [daysFromNow(-1)]);
    const usage = await subscriptionService.getUsageStatistics(String(user._id));
    expect(usage.clicks.used).toBe(1);
    expect(usage.periodStart.getTime()).toBeLessThan(Date.now());
  });

  it('applies the free plan to an expired plan before the expiry job has run', async () => {
    const endDate = daysFromNow(-1);
    const user = await createUser(
      { type: 'pro', startDate: daysFromNow(-31), endDate, autoRenew: false },
      { linksCreated: 60, linksLimit: 1000, clicksLimit: 50000, domainsLimit: 1 }
    );
    // Only the clicks since the paid access ended count against the free plan
    await addClicks(user._id, [daysFromNow(-2), daysFromNow(-2), new Date()]);

    const usage = await subscriptionService.getUsageStatistics(String(user._id));

    expect(usage).toMatchObject({
      plan: 'free',
      periodStart: endDate,
      links: { used: 60, limit: 50, percentage: 120 },
      clicks: { used: 1, limit: 1000, percentage: 0 },
      domains: { used: 0, limit: 0, percentage: 0 },
    });
    await expect(subscriptionService.canCreateLink(String(user._id))).resolves.toMatchObject({
      allowed: false,
    });
  });

  it('reports a plan without limits as -1 and never as used up', async () => {
    const user = await createUser(
      { type: 'enterprise', startDate: daysFromNow(-1), endDate: daysFromNow(29), autoRenew: true },
      { linksCreated: 1200000, linksLimit: 5, clicksLimit: 5, domainsLimit: 5 }
    );
    const id = String(user._id);
    await addClicks(user._id, [new Date()]);
    await addDomain(user._id, true);

    const usage = await subscriptionService.getUsageStatistics(id);

    expect(usage).toMatchObject({
      plan: 'enterprise',
      links: { used: 1200000, limit: -1, percentage: 0 },
      clicks: { used: 1, limit: -1, percentage: 0 },
      domains: { used: 1, limit: -1, percentage: 0 },
    });
    expect(JSON.parse(JSON.stringify(usage)).links.limit).toBe(-1);
    expect(await subscriptionService.getQuotaWarnings(id)).toEqual([]);
    expect((await subscriptionService.canCreateLink(id)).allowed).toBe(true);
    expect((await subscriptionService.canTrackClick(id)).allowed).toBe(true);
    expect((await subscriptionService.canAddDomain(id)).allowed).toBe(true);
  });

  it('decides on clicks and domains by actual usage against the plan table', async () => {
    const free = await createUser({}, { clicksLimit: 5000, domainsLimit: 5 });
    const pro = await createUser(
      { type: 'pro', startDate: daysFromNow(-1), endDate: daysFromNow(29), autoRenew: true },
      { domainsLimit: 0 }
    );
    expect((await subscriptionService.canTrackClick(String(free._id))).allowed).toBe(true);
    // The free plan has no custom domains, whatever is stored with the user
    expect((await subscriptionService.canAddDomain(String(free._id))).allowed).toBe(false);
    // Pro has one
    expect((await subscriptionService.canAddDomain(String(pro._id))).allowed).toBe(true);

    await addClicks(free._id, Array.from({ length: 1000 }, () => new Date()));
    await addDomain(pro._id, false);

    expect((await subscriptionService.canTrackClick(String(free._id))).allowed).toBe(false);
    expect((await subscriptionService.canAddDomain(String(pro._id))).allowed).toBe(false);
    const levels = async (user: IUserDocument) =>
      (await subscriptionService.getQuotaWarnings(String(user._id))).map(({ type, level, limit }) => [
        type,
        level,
        limit,
      ]);
    expect(await levels(free)).toEqual([['clicks', 'exceeded', 1000]]);
    expect(await levels(pro)).toEqual([['domains', 'exceeded', 1]]);
  });

  it('writes the limits of the plan table to the user when a plan starts', async () => {
    await Plan.create(DEFAULT_PLANS.map((plan) => ({ ...plan })));
    // A plan document that was stored under earlier rules
    await Plan.updateOne({ tier: 'pro' }, { 'features.customDomains': 0, 'features.linksLimit': 7 });
    const user = await createUser();

    await subscriptionService.startTrial(String(user._id));

    expect((await User.findById(user._id))?.quota).toMatchObject({
      linksLimit: 1000,
      clicksLimit: 50000,
      domainsLimit: 1,
    });
  });

  it('answers both counts from an index', async () => {
    const user = await createUser();
    await Promise.all([Analytics.init(), Domain.init()]);
    await addClicks(user._id, [new Date()]);
    await addDomain(user._id, true);
    const plans = await Promise.all([
      Analytics.find({ userId: user._id, timestamp: { $gte: daysFromNow(-30) } }).explain(),
      Domain.find({ userId: user._id }).explain(),
    ]);
    for (const plan of plans) {
      expect(JSON.stringify(plan)).toContain('"IXSCAN"');
      expect(JSON.stringify(plan)).not.toContain('"COLLSCAN"');
    }
  });

  it('moves each expired user once when several nodes run the expiry together', async () => {
    const expired = { type: 'pro', endDate: daysFromNow(-1), autoRenew: false };
    const ids = (await Promise.all(Array.from({ length: 8 }, () => createUser(expired)))).map(
      (user) => user._id
    );
    const kept = await createUser({ type: 'pro', endDate: daysFromNow(-1), autoRenew: true });

    const counts = await Promise.all(
      Array.from({ length: 4 }, () => paymentService.checkExpiredSubscriptions())
    );

    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(8);
    expect(await User.countDocuments({ _id: { $in: ids }, 'plan.type': 'free' })).toBe(8);
    expect(await PaymentLog.countDocuments({ action: 'SUBSCRIPTION_EXPIRED' })).toBe(8);
    expect((await User.findById(kept._id))?.plan.type).toBe('pro');
  });
});
