import { Types } from 'mongoose';
import Analytics from '../models/analytics.model';
import Plan, { IPlan } from '../models/plan.model';
import { logger } from '../utils/logger';

/**
 * The plan table: what each plan allows, the helpers that apply it to a user, and
 * the seed that keeps the Plan collection in step with it.
 *
 * Every decision about a plan is taken from this table. A Plan document adds what
 * may differ per installation: name, price, currency, billing cycle, whether the
 * plan is on sale, and its product at the payment gateway. The features stored in
 * the document are a copy that nothing reads to decide or to display.
 *
 * This module only depends on models, so any service can use it without pulling in
 * the billing code.
 */

type PlanTier = IPlan['tier'];

export type DefaultPlan = Pick<
  IPlan,
  'name' | 'tier' | 'price' | 'currency' | 'billingCycle' | 'features' | 'limits' | 'displayOrder'
>;

export interface PlanLimits {
  /** Infinity for enterprise */
  linksLimit: number;
  /** Clicks per billing period; Infinity for enterprise */
  clicksLimit: number;
  /** Number of custom domains; Infinity for enterprise */
  customDomains: number;
  /** Days of click history the plan may query */
  analyticsRetentionDays: number;
  customDomain: boolean;
  customSlug: boolean;
  passwordProtection: boolean;
  analytics: boolean;
  qrCode: boolean;
}

/** The part of a user that decides which plan applies; lean objects are fine */
export interface PlanHolder {
  plan?: {
    type?: string;
    startDate?: Date | null;
    endDate?: Date | null;
    autoRenew?: boolean;
  } | null;
}

export interface EffectivePlan {
  tier: PlanTier;
  /** The stored plan is a paid one whose access period is over */
  isExpired: boolean;
  limits: PlanLimits;
}

/** The limits of a plan in the form that is kept on a user document */
export interface StoredLimits {
  linksLimit: number;
  clicksLimit: number;
  domainsLimit: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DUPLICATE_KEY = 11000;
const USAGE_QUERY_TIMEOUT_MS = 5000;

/** Days of continued access after a renewal is due or a plan is cancelled immediately */
export const GRACE_PERIOD_DAYS = 7;

/** What stands for "unlimited" in API responses, because JSON has no Infinity */
export const UNLIMITED = -1;

/** Analytics are deleted after two years for everyone (TTL index), whatever the plan says */
const MAX_ANALYTICS_RETENTION_DAYS = 730;

/** Part of every plan */
const COMMON_FEATURES = {
  customSlugs: true,
  qrCodes: true,
  linkExpiration: true,
  bulkOperations: true,
};

/** Not offered by any plan, because the application does not have them yet */
const MISSING_FEATURES = {
  apiAccess: false,
  whiteLabel: false,
  prioritySupport: false,
  teamMembers: 1,
};

const PREMIUM_FEATURES = { passwordProtection: true, advancedAnalytics: true };

/**
 * Prices are the ones advertised on the landing page. Features are what the API
 * enforces, so that a plan never promises more than the server allows. The
 * `limits` are required by the Plan model; nothing enforces or shows them.
 */
export const DEFAULT_PLANS: readonly DefaultPlan[] = [
  {
    name: 'Free',
    tier: 'free',
    price: 0,
    currency: 'USD',
    billingCycle: 'monthly',
    features: {
      ...COMMON_FEATURES,
      ...MISSING_FEATURES,
      passwordProtection: false,
      advancedAnalytics: false,
      linksLimit: 50,
      clicksLimit: 1000,
      customDomains: 0,
      analyticsRetention: 30,
    },
    limits: { maxLinksPerDay: 10, maxApiCalls: 100, maxTeamSize: 1 },
    displayOrder: 1,
  },
  {
    name: 'Pro',
    tier: 'pro',
    price: 9,
    currency: 'USD',
    billingCycle: 'monthly',
    features: {
      ...COMMON_FEATURES,
      ...MISSING_FEATURES,
      ...PREMIUM_FEATURES,
      linksLimit: 1000,
      clicksLimit: 50000,
      customDomains: 1,
      analyticsRetention: 90,
    },
    limits: { maxLinksPerDay: 100, maxApiCalls: 10000, maxTeamSize: 1 },
    displayOrder: 2,
  },
  {
    name: 'Business',
    tier: 'business',
    price: 29,
    currency: 'USD',
    billingCycle: 'monthly',
    features: {
      ...COMMON_FEATURES,
      ...MISSING_FEATURES,
      ...PREMIUM_FEATURES,
      linksLimit: 10000,
      clicksLimit: 500000,
      customDomains: 10,
      analyticsRetention: 365,
    },
    limits: { maxLinksPerDay: 1000, maxApiCalls: 100000, maxTeamSize: 1 },
    displayOrder: 3,
  },
  {
    name: 'Enterprise',
    tier: 'enterprise',
    price: 99,
    currency: 'USD',
    billingCycle: 'monthly',
    features: {
      ...COMMON_FEATURES,
      ...MISSING_FEATURES,
      ...PREMIUM_FEATURES,
      // Unlimited: JSON has no Infinity, so the stored value is a very large number
      linksLimit: 999999,
      clicksLimit: 999999999,
      customDomains: 9999,
      analyticsRetention: MAX_ANALYTICS_RETENTION_DAYS,
    },
    limits: { maxLinksPerDay: 999999, maxApiCalls: 999999999, maxTeamSize: 1 },
    displayOrder: 4,
  },
];

const toLimits = ({ tier, features }: DefaultPlan): PlanLimits => {
  const orUnlimited = (value: number): number => (tier === 'enterprise' ? Infinity : value);
  return {
    linksLimit: orUnlimited(features.linksLimit),
    clicksLimit: orUnlimited(features.clicksLimit),
    customDomains: orUnlimited(features.customDomains),
    analyticsRetentionDays: features.analyticsRetention,
    customDomain: features.customDomains > 0,
    customSlug: features.customSlugs,
    passwordProtection: features.passwordProtection,
    analytics: features.advancedAnalytics,
    qrCode: features.qrCodes,
  };
};

const FREE_PLAN = DEFAULT_PLANS[0];
const PLANS_BY_TIER = new Map<string, DefaultPlan>(DEFAULT_PLANS.map((plan) => [plan.tier, plan]));
const LIMITS_BY_TIER = new Map<string, PlanLimits>(
  DEFAULT_PLANS.map((plan) => [plan.tier, toLimits(plan)])
);
const FREE_LIMITS = toLimits(FREE_PLAN);

/** What a plan allows; an unknown tier gets the limits of the free plan */
export const getPlanLimits = (tier: string): PlanLimits => ({
  ...(LIMITS_BY_TIER.get(tier) ?? FREE_LIMITS),
});

/** A limit as the API shows it */
export const toApiLimit = (limit: number): number => (Number.isFinite(limit) ? limit : UNLIMITED);

/**
 * The features of a plan as the API shows them. They come from the table and not
 * from the stored document, so what is shown is always what is enforced.
 */
export const getPlanFeatures = (tier: string): IPlan['features'] => {
  const { features } = PLANS_BY_TIER.get(tier) ?? FREE_PLAN;
  const limits = getPlanLimits(tier);
  return {
    ...features,
    linksLimit: toApiLimit(limits.linksLimit),
    clicksLimit: toApiLimit(limits.clicksLimit),
    customDomains: toApiLimit(limits.customDomains),
  };
};

/**
 * The limits of a plan as the finite numbers kept on a user document. They record
 * which plan the user was given; decisions are taken with getEffectivePlan.
 */
export const getStoredLimits = (tier: string): StoredLimits => {
  const { features } = PLANS_BY_TIER.get(tier) ?? FREE_PLAN;
  return {
    linksLimit: features.linksLimit,
    clicksLimit: features.clicksLimit,
    domainsLimit: features.customDomains,
  };
};

/** Advice that names the cheapest plan that allows what was refused */
export const getUpgradeHint = (isAllowed: (limits: PlanLimits) => boolean): string => {
  const plan = DEFAULT_PLANS.find(({ tier }) => isAllowed(getPlanLimits(tier)));
  return plan ? `Please upgrade to ${plan.name} or higher.` : 'Please upgrade your plan.';
};

/**
 * When access to a paid plan ends; null means never. A renewal may be confirmed
 * a little late, so renewing subscriptions keep access during the grace period.
 */
export const getAccessEnd = (endDate?: Date | null, autoRenew = false): Date | null => {
  if (!endDate) return null;
  return autoRenew ? new Date(endDate.getTime() + GRACE_PERIOD_DAYS * DAY_MS) : endDate;
};

/**
 * The plan that applies to a user right now. An expired paid plan counts as
 * free, even before the expiry job has updated the user.
 */
export const getEffectivePlan = (user: PlanHolder, now: Date = new Date()): EffectivePlan => {
  const { type = 'free', endDate, autoRenew } = user.plan ?? {};
  const tier = LIMITS_BY_TIER.has(type) ? (type as PlanTier) : 'free';
  const accessEnd = getAccessEnd(endDate, autoRenew);
  const isExpired = tier !== 'free' && accessEnd !== null && accessEnd.getTime() <= now.getTime();
  const effectiveTier = isExpired ? 'free' : tier;
  return { tier: effectiveTier, isExpired, limits: getPlanLimits(effectiveTier) };
};

/** The latest moment up to `now` that is a whole number of months after `anchor` */
const getMonthlyPeriodStart = (anchor: Date, now: Date): Date => {
  const monthsLater = (months: number): Date => {
    const date = new Date(anchor);
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + months);
    const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0));
    date.setUTCDate(Math.min(anchor.getUTCDate(), lastDay.getUTCDate()));
    return date;
  };
  const months =
    (now.getUTCFullYear() - anchor.getUTCFullYear()) * 12 +
    now.getUTCMonth() -
    anchor.getUTCMonth();
  const start = monthsLater(months);
  return start <= now ? start : monthsLater(months - 1);
};

/**
 * Start of the period in which clicks count towards the plan's click limit. A
 * running paid period is counted from its start. Everything else has no end date
 * to go by and is counted in months: a free plan from the day it began, a paid
 * plan that is over from the moment its access ended (it is a free plan since
 * then), and a paid period that was paid for in advance from its future start.
 */
export const getUsagePeriodStart = (user: PlanHolder, now: Date = new Date()): Date => {
  const { startDate, endDate, autoRenew } = user.plan ?? {};
  const { tier, isExpired } = getEffectivePlan(user, now);
  const anchor = isExpired ? getAccessEnd(endDate, autoRenew) : startDate;
  if (!anchor) {
    return new Date(now.getTime() - 30 * DAY_MS);
  }
  if (tier !== 'free' && endDate && anchor <= now) {
    return anchor;
  }
  return getMonthlyPeriodStart(anchor, now);
};

/**
 * Clicks recorded on the links of a user from `since` on, read from the click
 * data itself. Counting stops at `bound`, so the cost of a request does not grow
 * with the traffic.
 */
export const countClicksSince = (
  userId: Types.ObjectId | string,
  since: Date,
  bound: number
): Promise<number> =>
  Analytics.countDocuments({ userId, timestamp: { $gte: since } })
    .limit(bound)
    .maxTimeMS(USAGE_QUERY_TIMEOUT_MS)
    .exec();

const createIfMissing = async (plan: DefaultPlan): Promise<boolean> => {
  try {
    await Plan.create({ ...plan, isActive: true });
    return true;
  } catch (error) {
    if ((error as { code?: number }).code !== DUPLICATE_KEY) {
      throw error;
    }
    // Either another node was faster, or an operator uses the name for another tier
    if (!(await Plan.exists({ tier: plan.tier }))) {
      logger.warn(
        `Could not create the default ${plan.tier} plan: the name "${plan.name}" is already in use`
      );
    }
    return false;
  }
};

/**
 * Rewrite the stored features that differ from the table, as they do in a
 * database that an earlier version seeded. Only those fields are written.
 */
const alignStoredFeatures = async (): Promise<void> => {
  const stored = await Plan.find({}, 'tier features').lean();
  const aligned: PlanTier[] = [];

  for (const { tier, features } of DEFAULT_PLANS) {
    const plan = stored.find((candidate) => candidate.tier === tier);
    if (!plan) continue;

    const current: Record<string, unknown> = plan.features ?? {};
    const corrections = Object.fromEntries(
      Object.entries(features)
        .filter(([name, value]) => current[name] !== value)
        .map(([name, value]) => [`features.${name}`, value])
    );
    if (Object.keys(corrections).length > 0) {
      await Plan.updateOne({ _id: plan._id }, { $set: corrections });
      aligned.push(tier);
    }
  }

  if (aligned.length > 0) {
    logger.info(`Brought the stored features in line with the plan table: ${aligned.join(', ')}`);
  }
};

/**
 * Create the default plans that do not exist yet, and bring the stored features
 * of the others in line with the table. What an operator may have changed about
 * an existing plan is kept: name, price, currency, billing cycle, whether it is
 * active, display order and gateway product. Safe to run on several nodes at
 * once. Never throws; returns the tiers that were created.
 */
export async function ensureDefaultPlans(): Promise<PlanTier[]> {
  const created: PlanTier[] = [];
  try {
    const existing = new Set<string>(await Plan.distinct('tier'));
    const missing = DEFAULT_PLANS.filter((plan) => !existing.has(plan.tier));

    if (missing.length > 0) {
      // Concurrent inserts are only safe once the unique index on tier exists
      await Plan.createIndexes();
      for (const plan of missing) {
        if (await createIfMissing(plan)) {
          created.push(plan.tier);
        }
      }
    }
    if (created.length > 0) {
      logger.info(`Created default plans: ${created.join(', ')}`);
    }
    if (existing.size > 0) {
      await alignStoredFeatures();
    }
  } catch (error) {
    logger.error('Failed to prepare the default plans:', error);
  }
  return created;
}
