import { Request, Response, NextFunction, RequestHandler } from 'express';
import User from '../models/user.model';
import { IPlan } from '../models/plan.model';
import { getEffectivePlan, getPlanFeatures } from '../services/planSeed.service';
import { subscriptionService, QuotaType, QuotaDecision } from '../services/subscription.service';
import { logger } from '../utils/logger';
import { AuthRequest } from './auth.middleware';

const UPGRADE_URL = '/pricing';
const TIER_RANK: Record<IPlan['tier'], number> = { free: 0, pro: 1, business: 2, enterprise: 3 };

/** Boolean plan features that can be required on a route */
export type PlanFeature = {
  [K in keyof IPlan['features']]: IPlan['features'][K] extends boolean ? K : never;
}[keyof IPlan['features']];

export interface QuotaRequest extends AuthRequest {
  /** Set by checkClicksQuota when the click should not be tracked in detail */
  quotaExceeded?: boolean;
}

const getUserId = (req: Request): string | undefined => (req as AuthRequest).user?.id;

const sendUnauthorized = (res: Response): void => {
  res.status(401).json({
    success: false,
    error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
  });
};

/** 402 response shared by every plan restriction */
const sendUpgradeRequired = (res: Response, error: Record<string, unknown>): void => {
  res.status(402).json({ success: false, error: { ...error, upgradeUrl: UPGRADE_URL } });
};

const sendQuotaExceeded = async (
  res: Response,
  userId: string,
  type: QuotaType,
  decision: QuotaDecision
): Promise<void> => {
  const usage = await subscriptionService.getUsageStatistics(userId);
  const { used, limit, percentage } = usage[type];
  sendUpgradeRequired(res, {
    code: 'QUOTA_EXCEEDED',
    type,
    message: decision.reason || `Your ${type} quota has been exceeded`,
    usage: { used, limit, percentage },
  });
};

/**
 * Reject link creation when the link quota is used up.
 * Guests pass through; they are limited by the guest rate limiter.
 */
export const checkLinksQuota = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const userId = getUserId(req);
  if (!userId) {
    return next();
  }
  try {
    const decision = await subscriptionService.canCreateLink(userId);
    if (!decision.allowed) {
      await sendQuotaExceeded(res, userId, 'links', decision);
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Flag requests over the click quota. Never blocks: links keep working, the
 * handler decides what to do with `req.quotaExceeded`.
 */
export const checkClicksQuota = async (
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  const userId = getUserId(req);
  if (userId) {
    try {
      const decision = await subscriptionService.canTrackClick(userId);
      if (!decision.allowed) {
        (req as QuotaRequest).quotaExceeded = true;
        logger.warn(`Click quota exceeded for user ${userId}`);
      }
    } catch (error) {
      logger.error('Clicks quota check error:', error);
    }
  }
  next();
};

/**
 * Reject adding a custom domain when the domain quota is used up
 */
export const checkDomainsQuota = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const userId = getUserId(req);
  if (!userId) {
    sendUnauthorized(res);
    return;
  }
  try {
    const decision = await subscriptionService.canAddDomain(userId);
    if (!decision.allowed) {
      await sendQuotaExceeded(res, userId, 'domains', decision);
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Add X-Quota-* headers for every quota at 80% or more
 */
export const quotaWarningHeaders = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const userId = getUserId(req);
  if (userId) {
    try {
      const usage = await subscriptionService.checkQuotaUsage(userId);
      const names = { links: 'Links', clicks: 'Clicks', domains: 'Domains' } as const;
      for (const type of ['links', 'clicks', 'domains'] as const) {
        const { used, limit, warningLevel } = usage[type];
        if (warningLevel !== 'normal') {
          res.setHeader(`X-Quota-${names[type]}-Warning`, warningLevel);
          res.setHeader(`X-Quota-${names[type]}-Used`, String(used));
          res.setHeader(`X-Quota-${names[type]}-Limit`, String(limit));
        }
      }
    } catch (error) {
      logger.error('Quota warning headers error:', error);
    }
  }
  next();
};

/**
 * Require a feature of the plan that the user has right now, as the plan table defines it
 *
 * @example
 * router.post('/bulk', authenticateToken, requireFeature('bulkOperations'), handler);
 */
export const requireFeature = (feature: PlanFeature): RequestHandler => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const userId = getUserId(req);
    if (!userId) {
      sendUnauthorized(res);
      return;
    }
    try {
      const user = await User.findById(userId);
      if (!user || getPlanFeatures(getEffectivePlan(user).tier)[feature] !== true) {
        sendUpgradeRequired(res, {
          code: 'FEATURE_NOT_AVAILABLE',
          feature,
          message: `The feature "${feature}" is not available on your plan. Please upgrade.`,
        });
        return;
      }
      next();
    } catch (error) {
      next(error);
    }
  };
};

/**
 * Reject users whose paid subscription has expired; free users pass
 */
export const requireActiveSubscription = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const userId = getUserId(req);
  if (!userId) {
    sendUnauthorized(res);
    return;
  }
  try {
    // The service reports a lapsed paid plan as the free plan, with the plan that ended
    const { endedPlan } = await subscriptionService.getCurrentSubscription(userId);
    if (endedPlan) {
      sendUpgradeRequired(res, {
        code: 'SUBSCRIPTION_EXPIRED',
        message: 'Your subscription has expired. Please renew it to continue.',
      });
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Require a minimum plan tier; an expired subscription counts as free
 *
 * @example
 * router.post('/domains', authenticateToken, requirePlanTier('business'), handler);
 */
export const requirePlanTier = (requiredTier: IPlan['tier']): RequestHandler => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const userId = getUserId(req);
    if (!userId) {
      sendUnauthorized(res);
      return;
    }
    try {
      // The plan in force: the service reports a lapsed paid plan as the free plan
      const { plan: currentPlan } = await subscriptionService.getCurrentSubscription(userId);
      if (TIER_RANK[currentPlan] < TIER_RANK[requiredTier]) {
        sendUpgradeRequired(res, {
          code: 'PLAN_TIER_REQUIRED',
          message: `This feature requires the ${requiredTier} plan or higher`,
          currentPlan,
          requiredPlan: requiredTier,
        });
        return;
      }
      next();
    } catch (error) {
      next(error);
    }
  };
};
