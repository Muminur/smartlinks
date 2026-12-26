import { Request, Response, NextFunction } from 'express';
import { getPlanFeatures } from '../services/planSeed.service';
import { subscriptionService } from '../services/subscription.service';
import { twoCheckoutService, GatewayNotConfiguredError } from '../services/twocheckout.service';
import { PlanTier } from '../services/payment.service';
import { IPlanDocument } from '../models/plan.model';
import { AuthRequest } from '../middleware/auth.middleware';
import { ApiResponse } from '../types';
import { UnauthorizedError } from '../utils/errorHandler';
import { getClientInfo } from './payment.controller';

/** Customers replace the card that is charged in their 2Checkout account */
const CARD_MANAGEMENT_URL = 'https://secure.2checkout.com/myaccount/';

const getUserId = (req: Request): string => {
  const id = (req as AuthRequest).user?.id;
  if (!id) {
    throw new UnauthorizedError('User not authenticated');
  }
  return String(id);
};

/**
 * A plan as customers see it. Name and price come from the stored plan. The features are
 * those of the plan table that the server enforces (-1: no limit), so that what is shown
 * cannot differ from what applies. Gateway identifiers and the stored numbers that
 * nothing enforces are left out.
 */
const toPublicPlan = (plan: IPlanDocument): Record<string, unknown> => {
  const plain: Record<string, unknown> = { ...plan.toJSON() };
  delete plain.stripePriceId;
  delete plain.twoCheckoutPlanId;
  delete plain.limits;
  delete plain.__v;
  return { ...plain, features: getPlanFeatures(plan.tier) };
};

/**
 * List the available plans
 * GET /api/subscriptions/plans
 */
export const getPlansController = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const plans = await subscriptionService.getPlans();
    const response: ApiResponse = { success: true, data: { plans: plans.map(toPublicPlan) } };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get the subscription of the authenticated user
 * GET /api/subscriptions/current
 */
export const getCurrentSubscriptionController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const subscription = await subscriptionService.getCurrentSubscription(getUserId(req));
    const { planDetails } = subscription;
    const response: ApiResponse = {
      success: true,
      data: {
        subscription: {
          ...subscription,
          planDetails: planDetails ? toPublicPlan(planDetails) : null,
        },
      },
    };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get usage against the plan limits
 * GET /api/subscriptions/usage
 */
export const getUsageController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const usage = await subscriptionService.getUsageStatistics(getUserId(req));
    const response: ApiResponse = { success: true, data: { usage } };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get warnings for quotas at 80% or more
 * GET /api/subscriptions/quota-warnings
 */
export const getQuotaWarningsController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const warnings = await subscriptionService.getQuotaWarnings(getUserId(req));
    const response: ApiResponse = {
      success: true,
      data: { warnings, hasWarnings: warnings.length > 0 },
    };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Preview the cost of an upgrade
 * GET /api/subscriptions/proration?targetTier=
 */
export const getProrationController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const result = await subscriptionService.calculateProration(
      getUserId(req),
      String(req.query.targetTier) as PlanTier
    );
    const response: ApiResponse = {
      success: true,
      data: {
        proration: {
          ...result,
          // Names used by the payment form
          creditAmount: result.currentPlanCredit,
          totalDue: result.amountDue,
        },
      },
    };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Start or confirm an upgrade
 * POST /api/subscriptions/upgrade
 */
export const upgradePlanController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { targetTier, transactionId } = req.body;
    const result = await subscriptionService.requestUpgrade(
      getUserId(req),
      targetTier,
      transactionId,
      getClientInfo(req)
    );
    const response: ApiResponse = { success: true, data: result, message: result.message };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Schedule a downgrade for the end of the billing period
 * POST /api/subscriptions/downgrade
 */
export const downgradePlanController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const result = await subscriptionService.downgradePlan(getUserId(req), req.body.targetTier);
    const response: ApiResponse = { success: true, data: result, message: result.message };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Cancel the subscription
 * POST /api/subscriptions/cancel
 */
export const cancelSubscriptionController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { reason, immediate } = req.body;
    const result = await subscriptionService.cancelSubscription(getUserId(req), reason, immediate);
    const response: ApiResponse = { success: true, data: result, message: result.message };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Undo a cancellation or scheduled downgrade
 * POST /api/subscriptions/reactivate
 */
export const reactivateSubscriptionController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const result = await subscriptionService.reactivateSubscription(getUserId(req));
    const response: ApiResponse = { success: true, data: result, message: result.message };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Save display details of the card
 * PUT /api/subscriptions/payment-method
 */
export const updatePaymentMethodController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!twoCheckoutService.isConfigured()) {
      throw new GatewayNotConfiguredError();
    }
    const { type, last4, expiryMonth, expiryYear, brand } = req.body;
    const { success } = await subscriptionService.updatePaymentMethod(getUserId(req), {
      type,
      last4,
      expiryMonth,
      expiryYear,
      brand,
      paymentGateway: '2checkout',
    });
    const message =
      'Card details saved. To change the card that is charged for renewals, update it in your 2Checkout account.';
    const response: ApiResponse = {
      success: true,
      data: { success, requiresGatewayUpdate: true, manageUrl: CARD_MANAGEMENT_URL, message },
      message,
    };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};
