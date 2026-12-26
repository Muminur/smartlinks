import { Router } from 'express';
import {
  createCheckoutController,
  verifyPaymentController,
  paymentWebhookController,
  getPaymentsController,
  getBillingHistoryController,
  getPaymentStatsController,
  getPaymentByIdController,
  getInvoiceController,
  retryPaymentController,
  refundPaymentController,
} from '../controllers/payment.controller';
import { authenticateToken, authorizeRoles } from '../middleware/auth.middleware';
import { REFUND_PERMISSION, loadAdmin, requirePermission } from '../middleware/admin.validation';
import { validateRequest, validateQuery, validateParams } from '../middleware/validateRequest';
import {
  checkWebhookIp,
  createCheckoutSchema,
  gatewayLimiter,
  paymentHistoryQuerySchema,
  paymentIdSchema,
  paymentStatsQuerySchema,
  refundSchema,
  verifyPaymentSchema,
} from '../middleware/payment.validation';
import { UserRole } from '../types';

const router = Router();

/**
 * @route   POST /api/payments/webhook
 * @desc    2Checkout Instant Payment Notification
 * @access  Public (authenticated by the payload signature)
 */
router.post('/webhook', checkWebhookIp, paymentWebhookController);

// Everything below requires authentication
router.use(authenticateToken);

/**
 * @route   POST /api/payments/checkout
 * @desc    Start a checkout for a plan
 * @access  Private
 * @body    planId, billingDetails, successUrl, cancelUrl
 */
router.post(
  '/checkout',
  gatewayLimiter,
  validateRequest({ body: createCheckoutSchema }),
  createCheckoutController
);

/**
 * @route   POST /api/payments/verify
 * @desc    Confirm a payment with the gateway
 * @access  Private (owner)
 * @body    transactionId
 */
router.post(
  '/verify',
  gatewayLimiter,
  validateRequest({ body: verifyPaymentSchema }),
  verifyPaymentController
);

/**
 * @route   GET /api/payments
 * @desc    Payment history of the authenticated user
 * @access  Private
 * @query   page, limit, status, startDate, endDate
 */
router.get('/', validateQuery(paymentHistoryQuerySchema), getPaymentsController);

/**
 * @route   GET /api/payments/history
 * @desc    Same as GET /api/payments, as { payments, pagination }
 * @access  Private
 * @query   page, limit, status, startDate, endDate
 */
router.get('/history', validateQuery(paymentHistoryQuerySchema), getBillingHistoryController);

/**
 * @route   GET /api/payments/stats
 * @desc    Revenue statistics
 * @access  Private (admin)
 * @query   startDate, endDate
 */
router.get(
  '/stats',
  authorizeRoles(UserRole.ADMIN),
  validateQuery(paymentStatsQuerySchema),
  getPaymentStatsController
);

/**
 * @route   GET /api/payments/invoice/:id
 * @desc    Alias of GET /api/payments/:id/invoice
 * @access  Private (owner or admin)
 */
router.get('/invoice/:id', validateParams(paymentIdSchema), getInvoiceController);

/**
 * @route   GET /api/payments/:id
 * @desc    Get one payment
 * @access  Private (owner or admin)
 */
router.get('/:id', validateParams(paymentIdSchema), getPaymentByIdController);

/**
 * @route   GET /api/payments/:id/invoice
 * @desc    Get the invoice of a paid payment
 * @access  Private (owner or admin)
 */
router.get('/:id/invoice', validateParams(paymentIdSchema), getInvoiceController);

/**
 * @route   POST /api/payments/:id/retry
 * @desc    Start a new checkout for a failed payment
 * @access  Private (owner)
 */
router.post('/:id/retry', gatewayLimiter, validateParams(paymentIdSchema), retryPaymentController);

/**
 * @route   POST /api/payments/:id/refund
 * @desc    Refund a completed payment, fully or partially
 * @access  Private (admins with the permission to refund, read from the database)
 * @body    amount, reason
 */
router.post(
  '/:id/refund',
  loadAdmin,
  requirePermission(REFUND_PERMISSION),
  validateRequest({ params: paymentIdSchema, body: refundSchema }),
  refundPaymentController
);

export default router;
