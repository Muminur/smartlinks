import { Types } from 'mongoose';
import Analytics from '../../../src/models/analytics.model';
import Domain from '../../../src/models/domain.model';
import PaymentLog from '../../../src/models/paymentLog.model';
import User, { IUserDocument } from '../../../src/models/user.model';
import { paymentService } from '../../../src/services/payment.service';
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

  it('counts the clicks and domains of the user, and ignores the stale counters', async () => {
    const user = await createUser(
      { type: 'business', startDate: daysFromNow(-10), endDate: daysFromNow(20), autoRenew: true },
      { linksCreated: 3, linksLimit: 10, clicksTracked: 99, clicksLimit: 4, domainsUsed: 9, domainsLimit: 10 }
    );
    const other = await createUser();
    await addClicks(user._id, [daysFromNow(-1), daysFromNow(-9), daysFromNow(-11)]);
    await addClicks(other._id, [daysFromNow(-1)]);
    await addDomain(user._id, true);
    await addDomain(user._id, false);
    await addDomain(other._id, true);

    const usage = await subscriptionService.getUsageStatistics(String(user._id));

    expect(usage).toMatchObject({
      links: { used: 3, limit: 10, percentage: 30 },
      clicks: { used: 2, limit: 4, percentage: 50 },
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

  it('applies the free limits to an expired plan before the expiry job has run', async () => {
    const user = await createUser(
      { type: 'pro', startDate: daysFromNow(-31), endDate: daysFromNow(-1), autoRenew: false },
      { linksCreated: 60, linksLimit: 1000, clicksLimit: 50000 }
    );
    const usage = await subscriptionService.getUsageStatistics(String(user._id));
    expect(usage.plan).toBe('free');
    expect(usage.links.limit).toBe(50);
    await expect(subscriptionService.canCreateLink(String(user._id))).resolves.toMatchObject({
      allowed: false,
    });
  });

  it('decides on clicks and domains by actual usage', async () => {
    const user = await createUser({}, { clicksLimit: 2, domainsLimit: 1 });
    const id = String(user._id);
    expect((await subscriptionService.canTrackClick(id)).allowed).toBe(true);
    expect((await subscriptionService.canAddDomain(id)).allowed).toBe(true);

    await addClicks(user._id, [new Date(), new Date()]);
    await addDomain(user._id, false);

    expect((await subscriptionService.canTrackClick(id)).allowed).toBe(false);
    expect((await subscriptionService.canAddDomain(id)).allowed).toBe(false);
    const warnings = await subscriptionService.getQuotaWarnings(id);
    expect(warnings.map(({ type, level }) => [type, level])).toEqual([
      ['clicks', 'exceeded'],
      ['domains', 'exceeded'],
    ]);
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
