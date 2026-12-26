import { Types } from 'mongoose';
import Analytics from '../../../src/models/analytics.model';
import Plan from '../../../src/models/plan.model';
import {
  DEFAULT_PLANS,
  countClicksSince,
  ensureDefaultPlans,
  getEffectivePlan,
  getPlanFeatures,
  getPlanLimits,
  getStoredLimits,
  getUpgradeHint,
  getUsagePeriodStart,
} from '../../../src/services/planSeed.service';
import { logger } from '../../../src/utils/logger';

const DAY_MS = 24 * 60 * 60 * 1000;
const daysFromNow = (days: number): Date => new Date(Date.now() + days * DAY_MS);

const TIERS = ['free', 'pro', 'business', 'enterprise'] as const;

describe('Default plans', () => {
  beforeEach(async () => {
    await Plan.deleteMany({});
  });

  // Other test files create their own plans in the same database
  afterAll(async () => {
    await Plan.deleteMany({});
    await Analytics.deleteMany({});
  });

  describe('ensureDefaultPlans', () => {
    it('creates the four plans on an empty database', async () => {
      await expect(ensureDefaultPlans()).resolves.toEqual(['free', 'pro', 'business', 'enterprise']);

      const plans = await Plan.getActivePlans();
      expect(plans.map(({ tier, price }) => [tier, price])).toEqual([
        ['free', 0],
        ['pro', 9],
        ['business', 29],
        ['enterprise', 99],
      ]);
      expect(plans[1].toObject()).toMatchObject(DEFAULT_PLANS[1]);
    });

    it('creates only what is missing and keeps what an operator changed about a plan', async () => {
      await ensureDefaultPlans();
      await Plan.deleteOne({ tier: 'business' });
      const changed = {
        name: 'Professional',
        price: 12.5,
        currency: 'EUR',
        billingCycle: 'yearly',
        isActive: false,
        displayOrder: 7,
        twoCheckoutPlanId: 'PRO_SPECIAL',
        limits: { maxLinksPerDay: 5, maxApiCalls: 6, maxTeamSize: 7 },
      };
      await Plan.updateOne({ tier: 'pro' }, changed);
      const before = await Plan.findOne({ tier: 'pro' }).lean();

      await expect(ensureDefaultPlans()).resolves.toEqual(['business']);
      await expect(ensureDefaultPlans()).resolves.toEqual([]);

      expect(await Plan.findOne({ tier: 'pro' }).lean()).toEqual(before);
      expect(before).toMatchObject(changed);
      expect(await Plan.countDocuments()).toBe(4);
    });

    it('brings the stored features of an earlier database in line with the table', async () => {
      await ensureDefaultPlans();
      // What a database seeded by an earlier version holds, plus a manual edit
      await Plan.updateOne({ tier: 'free' }, { 'features.qrCodes': false });
      await Plan.updateOne(
        { tier: 'pro' },
        { price: 12.5, 'features.customDomains': 0, 'features.linksLimit': 2000 }
      );
      const untouched = await Plan.findOne({ tier: 'business' }).lean();

      await expect(ensureDefaultPlans()).resolves.toEqual([]);

      for (const expected of DEFAULT_PLANS) {
        const stored = await Plan.findOne({ tier: expected.tier }).lean();
        expect(stored?.features).toEqual(expected.features);
      }
      expect((await Plan.findOne({ tier: 'pro' }).lean())?.price).toBe(12.5);
      // A plan that was current is not written at all
      expect(await Plan.findOne({ tier: 'business' }).lean()).toEqual(untouched);
      expect(logger.info).toHaveBeenCalledWith(expect.stringMatching(/stored features.*: free, pro$/));
    });

    it('writes nothing when every plan is current', async () => {
      await ensureDefaultPlans();
      const update = jest.spyOn(Plan, 'updateOne');

      await ensureDefaultPlans();

      expect(update).not.toHaveBeenCalled();
    });

    it('creates each plan once when several nodes start together, even without indexes', async () => {
      await Plan.collection.dropIndexes();

      const results = await Promise.all(Array.from({ length: 6 }, () => ensureDefaultPlans()));

      expect(results.flat().sort()).toEqual(['business', 'enterprise', 'free', 'pro']);
      expect(await Plan.countDocuments()).toBe(4);
    });

    it('skips a tier whose name an operator uses for another plan', async () => {
      await ensureDefaultPlans();
      await Plan.deleteMany({ tier: { $in: ['pro', 'business'] } });
      await Plan.updateOne({ tier: 'enterprise' }, { name: 'Pro' });

      await expect(ensureDefaultPlans()).resolves.toEqual(['business']);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('default pro plan'));
    });

    it('never throws', async () => {
      jest.spyOn(Plan, 'distinct').mockImplementation(() => {
        throw new Error('database unavailable');
      });
      await expect(ensureDefaultPlans()).resolves.toEqual([]);
      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe('getPlanLimits', () => {
    it('is the one table of what each plan allows', () => {
      expect(Object.fromEntries(TIERS.map((tier) => [tier, getPlanLimits(tier)]))).toEqual({
        free: {
          linksLimit: 50,
          clicksLimit: 1000,
          customDomains: 0,
          analyticsRetentionDays: 30,
          customDomain: false,
          customSlug: true,
          passwordProtection: false,
          analytics: false,
          qrCode: true,
        },
        pro: {
          linksLimit: 1000,
          clicksLimit: 50000,
          customDomains: 1,
          analyticsRetentionDays: 90,
          customDomain: true,
          customSlug: true,
          passwordProtection: true,
          analytics: true,
          qrCode: true,
        },
        business: {
          linksLimit: 10000,
          clicksLimit: 500000,
          customDomains: 10,
          analyticsRetentionDays: 365,
          customDomain: true,
          customSlug: true,
          passwordProtection: true,
          analytics: true,
          qrCode: true,
        },
        enterprise: {
          linksLimit: Infinity,
          clicksLimit: Infinity,
          customDomains: Infinity,
          analyticsRetentionDays: 730,
          customDomain: true,
          customSlug: true,
          passwordProtection: true,
          analytics: true,
          qrCode: true,
        },
      });
    });

    it('treats an unknown tier as free and hands out copies', () => {
      expect(getPlanLimits('constructor')).toEqual(getPlanLimits('free'));
      getPlanLimits('free').linksLimit = 1;
      expect(getPlanLimits('free').linksLimit).toBe(50);
    });
  });

  describe('getPlanFeatures', () => {
    it.each(TIERS)('shows for %s what is enforced', (tier) => {
      const features = getPlanFeatures(tier);
      const limits = getPlanLimits(tier);
      const shown = (limit: number): number => (limit === Infinity ? -1 : limit);

      expect(features).toMatchObject({
        linksLimit: shown(limits.linksLimit),
        clicksLimit: shown(limits.clicksLimit),
        customDomains: shown(limits.customDomains),
        analyticsRetention: limits.analyticsRetentionDays,
        customSlugs: limits.customSlug,
        qrCodes: limits.qrCode,
        passwordProtection: limits.passwordProtection,
        advancedAnalytics: limits.analytics,
      });
      // Everything that can be sent as JSON survives it
      expect(JSON.parse(JSON.stringify(features))).toEqual(features);
    });

    it('lists every feature of the Plan model, and hands out copies', () => {
      expect(Object.keys(getPlanFeatures('pro')).sort()).toEqual(
        Object.keys(DEFAULT_PLANS[1].features).sort()
      );
      getPlanFeatures('free').qrCodes = false;
      expect(getPlanFeatures('free').qrCodes).toBe(true);
      expect(getPlanFeatures('unknown')).toEqual(getPlanFeatures('free'));
    });
  });

  describe('getStoredLimits', () => {
    it('gives the limits as finite numbers', () => {
      expect(getStoredLimits('pro')).toEqual({ linksLimit: 1000, clicksLimit: 50000, domainsLimit: 1 });
      expect(getStoredLimits('nonsense')).toEqual({ linksLimit: 50, clicksLimit: 1000, domainsLimit: 0 });
      const business = getStoredLimits('business');
      for (const [name, limit] of Object.entries(getStoredLimits('enterprise'))) {
        expect(Number.isFinite(limit)).toBe(true);
        expect(limit).toBeGreaterThan(business[name as keyof typeof business]);
      }
    });
  });

  describe('getUpgradeHint', () => {
    it('names the cheapest plan that has what is asked for', () => {
      expect(getUpgradeHint((limits) => limits.passwordProtection)).toBe(
        'Please upgrade to Pro or higher.'
      );
      expect(getUpgradeHint((limits) => limits.customDomains >= 2)).toBe(
        'Please upgrade to Business or higher.'
      );
      expect(getUpgradeHint(() => false)).toBe('Please upgrade your plan.');
    });
  });

  describe('getEffectivePlan', () => {
    it.each([
      ['no end date', { type: 'pro' }, 'pro'],
      ['running', { type: 'pro', endDate: daysFromNow(1), autoRenew: false }, 'pro'],
      ['cancelled and over', { type: 'pro', endDate: daysFromNow(-1), autoRenew: false }, 'free'],
      ['renewal is late', { type: 'pro', endDate: daysFromNow(-6), autoRenew: true }, 'pro'],
      ['renewal never came', { type: 'pro', endDate: daysFromNow(-8), autoRenew: true }, 'free'],
      ['free', { type: 'free', endDate: daysFromNow(-1) }, 'free'],
    ])('%s', (_name, plan, tier) => {
      const result = getEffectivePlan({ plan });
      expect(result.tier).toBe(tier);
      expect(result.isExpired).toBe(plan.type !== tier);
      expect(result.limits).toEqual(getPlanLimits(tier));
    });

    it('falls back to free without a plan', () => {
      expect(getEffectivePlan({}).tier).toBe('free');
    });
  });

  describe('getUsagePeriodStart', () => {
    const at = (iso: string): Date => new Date(iso);
    const now = at('2024-03-20T12:00:00Z');

    it.each([
      [
        'a running paid period starts when it was paid for',
        { type: 'pro', startDate: at('2024-03-05T08:00:00Z'), endDate: at('2024-04-05T08:00:00Z'), autoRenew: true },
        '2024-03-05T08:00:00.000Z',
      ],
      [
        'a renewal that is late still belongs to the period it should have ended',
        { type: 'pro', startDate: at('2024-02-17T08:00:00Z'), endDate: at('2024-03-17T08:00:00Z'), autoRenew: true },
        '2024-02-17T08:00:00.000Z',
      ],
      [
        'a free plan has months counted from the day it began',
        { type: 'free', startDate: at('2023-11-30T10:00:00Z') },
        '2024-02-29T10:00:00.000Z',
      ],
      [
        'an end date left on a free plan means nothing',
        { type: 'free', startDate: at('2023-11-30T10:00:00Z'), endDate: at('2023-12-30T10:00:00Z') },
        '2024-02-29T10:00:00.000Z',
      ],
      [
        'a paid plan without an end date has months too',
        { type: 'business', startDate: at('2024-01-25T10:00:00Z') },
        '2024-02-25T10:00:00.000Z',
      ],
      [
        'a period paid for in advance has not replaced the current one',
        { type: 'pro', startDate: at('2024-03-25T10:00:00Z'), endDate: at('2024-04-25T10:00:00Z'), autoRenew: true },
        '2024-02-25T10:00:00.000Z',
      ],
      [
        'a paid plan that is over became a free plan when the access ended',
        { type: 'pro', startDate: at('2024-02-18T08:00:00Z'), endDate: at('2024-03-18T08:00:00Z'), autoRenew: false },
        '2024-03-18T08:00:00.000Z',
      ],
      [
        'which for a renewal that never came is the end of the grace period',
        { type: 'pro', startDate: at('2024-02-10T08:00:00Z'), endDate: at('2024-03-10T08:00:00Z'), autoRenew: true },
        '2024-03-17T08:00:00.000Z',
      ],
    ])('%s', (_name, plan, expected) => {
      expect(getUsagePeriodStart({ plan }, now).toISOString()).toBe(expected);
    });

    it('covers the last 30 days when nothing is known about the plan', () => {
      expect(getUsagePeriodStart({}, now).toISOString()).toBe('2024-02-19T12:00:00.000Z');
    });
  });

  describe('countClicksSince', () => {
    it('counts the clicks on the links of one user from a moment on, up to a bound', async () => {
      const userId = new Types.ObjectId();
      const since = daysFromNow(-10);
      const click = (owner: Types.ObjectId, timestamp: Date) => ({
        userId: owner,
        linkId: new Types.ObjectId(),
        timestamp,
      });
      await Analytics.collection.insertMany([
        click(userId, daysFromNow(-11)),
        click(userId, since),
        click(userId, daysFromNow(-3)),
        click(userId, daysFromNow(-2)),
        click(userId, daysFromNow(-1)),
        click(new Types.ObjectId(), daysFromNow(-1)),
      ]);

      await expect(countClicksSince(userId, since, 100)).resolves.toBe(4);
      await expect(countClicksSince(String(userId), since, 3)).resolves.toBe(3);
    });
  });
});
