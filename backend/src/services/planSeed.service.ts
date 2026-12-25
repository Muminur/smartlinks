import Plan, { IPlan } from '../models/plan.model';
import { logger } from '../utils/logger';

/**
 * Default plans, what each of them allows, and the seed that creates them.
 *
 * This module only depends on the Plan model, so any service can use the limit
 * helpers without pulling in the billing code.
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

const DAY_MS = 24 * 60 * 60 * 1000;
const DUPLICATE_KEY = 11000;

/** Days of continued access after a renewal is due or a plan is cancelled immediately */
export const GRACE_PERIOD_DAYS = 7;

/** Analytics are deleted after two years for everyone (TTL index), whatever the plan says */
const MAX_ANALYTICS_RETENTION_DAYS = 730;

/** Available on every plan, because nothing in the API restricts them */
const COMMON_FEATURES = { customSlugs: true, linkExpiration: true, bulkOperations: true };

/** Not offered by any plan, because the application does not have them yet */
const MISSING_FEATURES = {
  apiAccess: false,
  whiteLabel: false,
  prioritySupport: false,
  teamMembers: 1,
};

const PREMIUM_FEATURES = { qrCodes: true, passwordProtection: true, advancedAnalytics: true };

/**
 * Prices are the ones advertised on the landing page. Limits are what the API
 * enforces, so that a plan never promises more than the server allows.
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
      qrCodes: false,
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
      customDomains: 0,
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
    customDomain: features.customDomains > 0,
    customSlug: features.customSlugs,
    passwordProtection: features.passwordProtection,
    analytics: features.advancedAnalytics,
    qrCode: features.qrCodes,
  };
};

const LIMITS_BY_TIER = new Map<string, PlanLimits>(
  DEFAULT_PLANS.map((plan) => [plan.tier, toLimits(plan)])
);
const FREE_LIMITS = toLimits(DEFAULT_PLANS[0]);

/** What a plan allows; an unknown tier gets the limits of the free plan */
export const getPlanLimits = (tier: string): PlanLimits => ({
  ...(LIMITS_BY_TIER.get(tier) ?? FREE_LIMITS),
});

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
 * Create the default plans that do not exist yet. Existing plans, including
 * deactivated ones, are never changed. Safe to run on several nodes at once.
 * Never throws; returns the tiers that were created.
 */
export async function ensureDefaultPlans(): Promise<PlanTier[]> {
  const created: PlanTier[] = [];
  try {
    const existing = new Set<string>(await Plan.distinct('tier'));
    const missing = DEFAULT_PLANS.filter((plan) => !existing.has(plan.tier));
    if (missing.length === 0) {
      return created;
    }

    // Concurrent inserts are only safe once the unique index on tier exists
    await Plan.createIndexes();
    for (const plan of missing) {
      if (await createIfMissing(plan)) {
        created.push(plan.tier);
      }
    }
    if (created.length > 0) {
      logger.info(`Created default plans: ${created.join(', ')}`);
    }
  } catch (error) {
    logger.error('Failed to create the default plans:', error);
  }
  return created;
}
