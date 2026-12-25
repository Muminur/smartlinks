import Plan from '../../../src/models/plan.model';
import {
  DEFAULT_PLANS,
  ensureDefaultPlans,
  getEffectivePlan,
  getPlanLimits,
} from '../../../src/services/planSeed.service';
import { logger } from '../../../src/utils/logger';

const DAY_MS = 24 * 60 * 60 * 1000;
const daysFromNow = (days: number): Date => new Date(Date.now() + days * DAY_MS);

describe('Default plans', () => {
  beforeEach(async () => {
    await Plan.deleteMany({});
  });

  // Other test files create their own plans in the same database
  afterAll(async () => {
    await Plan.deleteMany({});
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

    it('creates only what is missing and never changes existing plans', async () => {
      await ensureDefaultPlans();
      await Plan.deleteOne({ tier: 'business' });
      await Plan.updateOne(
        { tier: 'pro' },
        { price: 12.5, isActive: false, 'features.linksLimit': 2000 }
      );
      const before = await Plan.findOne({ tier: 'pro' }).lean();

      await expect(ensureDefaultPlans()).resolves.toEqual(['business']);
      await expect(ensureDefaultPlans()).resolves.toEqual([]);

      expect(await Plan.findOne({ tier: 'pro' }).lean()).toEqual(before);
      expect(await Plan.countDocuments()).toBe(4);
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
    it('returns what the link and domain services enforce', () => {
      expect(getPlanLimits('free')).toEqual({
        linksLimit: 50,
        clicksLimit: 1000,
        customDomains: 0,
        customDomain: false,
        customSlug: true,
        passwordProtection: false,
        analytics: false,
        qrCode: false,
      });
      expect(getPlanLimits('pro')).toMatchObject({ linksLimit: 1000, customDomain: false, qrCode: true });
      expect(getPlanLimits('business')).toMatchObject({ linksLimit: 10000, customDomain: true });
      expect(getPlanLimits('enterprise')).toMatchObject({
        linksLimit: Infinity,
        clicksLimit: Infinity,
        customDomains: Infinity,
      });
    });

    it('treats an unknown tier as free and hands out copies', () => {
      expect(getPlanLimits('constructor')).toEqual(getPlanLimits('free'));
      getPlanLimits('free').linksLimit = 1;
      expect(getPlanLimits('free').linksLimit).toBe(50);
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
});
