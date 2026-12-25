import { Router } from 'express';
import {
  getPlansController,
  getCurrentSubscriptionController,
  getUsageController,
  getQuotaWarningsController,
  getProrationController,
  upgradePlanController,
  downgradePlanController,
  cancelSubscriptionController,
  reactivateSubscriptionController,
  updatePaymentMethodController,
} from '../controllers/subscription.controller';
import { authenticateToken } from '../middleware/auth.middleware';
import { validateRequest, validateQuery } from '../middleware/validateRequest';
import { gatewayLimiter } from '../middleware/payment.validation';
import {
  cancelSchema,
  downgradeSchema,
  paymentMethodSchema,
  prorationQuerySchema,
  upgradeSchema,
} from '../middleware/subscription.validation';

const router = Router();

/**
 * All subscription routes require authentication
 */
router.use(authenticateToken);

/**
 * @route   GET /api/subscriptions/plans
 * @desc    List the available plans
 * @access  Private
 */
router.get('/plans', getPlansController);

/**
 * @route   GET /api/subscriptions/current
 * @desc    Get the subscription of the authenticated user
 * @access  Private
 */
router.get('/current', getCurrentSubscriptionController);

/**
 * @route   GET /api/subscriptions/usage
 * @desc    Get usage against the plan limits
 * @access  Private
 */
router.get('/usage', getUsageController);

/**
 * @route   GET /api/subscriptions/quota-warnings
 * @desc    Get warnings for quotas at 80% or more
 * @access  Private
 */
router.get('/quota-warnings', getQuotaWarningsController);

/**
 * @route   GET /api/subscriptions/proration
 * @desc    Preview the cost of an upgrade
 * @access  Private
 * @query   targetTier
 */
router.get('/proration', validateQuery(prorationQuerySchema), getProrationController);

/**
 * @route   POST /api/subscriptions/upgrade
 * @desc    Start a checkout, or confirm a finished one
 * @access  Private
 * @body    targetTier, transactionId
 */
router.post(
  '/upgrade',
  gatewayLimiter,
  validateRequest({ body: upgradeSchema }),
  upgradePlanController
);

/**
 * @route   POST /api/subscriptions/downgrade
 * @desc    Schedule a downgrade for the end of the billing period
 * @access  Private
 * @body    targetTier
 */
router.post(
  '/downgrade',
  gatewayLimiter,
  validateRequest({ body: downgradeSchema }),
  downgradePlanController
);

/**
 * @route   POST /api/subscriptions/cancel
 * @desc    Cancel the subscription
 * @access  Private
 * @body    reason, immediate
 */
router.post(
  '/cancel',
  gatewayLimiter,
  validateRequest({ body: cancelSchema }),
  cancelSubscriptionController
);

/**
 * @route   POST /api/subscriptions/reactivate
 * @desc    Undo a cancellation or scheduled downgrade
 * @access  Private
 */
router.post('/reactivate', gatewayLimiter, reactivateSubscriptionController);

/**
 * @route   PUT /api/subscriptions/payment-method
 * @desc    Save display details of the card (never full card data)
 * @access  Private
 * @body    type, last4, expiryMonth, expiryYear, brand
 */
router.put(
  '/payment-method',
  gatewayLimiter,
  validateRequest({ body: paymentMethodSchema }),
  updatePaymentMethodController
);

export default router;
