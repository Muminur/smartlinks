import { Request, Response, NextFunction } from 'express';
import { paymentService, PaymentHistoryOptions, CheckoutOptions } from '../services/payment.service';
import { IPaymentDocument } from '../models/payment.model';
import { AuthRequest } from '../middleware/auth.middleware';
import {
  paymentHistoryQuerySchema,
  paymentStatsQuerySchema,
} from '../middleware/payment.validation';
import { ApiResponse, UserRole } from '../types';
import { UnauthorizedError } from '../utils/errorHandler';
import { logger } from '../utils/logger';
import { getRequiredParam } from '../utils/requestParams';

const getAuthUser = (req: Request): { id: string; isAdmin: boolean } => {
  const user = (req as AuthRequest).user;
  if (!user) {
    throw new UnauthorizedError('User not authenticated');
  }
  return { id: String(user.id), isAdmin: user.role === UserRole.ADMIN };
};

/** Request details stored with a checkout */
export const getClientInfo = (req: Request): Pick<CheckoutOptions, 'ipAddress' | 'userAgent'> => ({
  ipAddress: req.ip,
  userAgent: req.get('user-agent'),
});

/** Payment without internal data (client IP, gateway bookkeeping, internal notes) */
const toPublicPayment = (payment: IPaymentDocument): Record<string, unknown> => {
  const plain: Record<string, unknown> = {
    ...(typeof payment.toJSON === 'function' ? payment.toJSON() : payment),
  };
  delete plain.metadata;
  delete plain.notes;
  delete plain.__v;
  return plain;
};

/** The route has validated the query already; this applies defaults and types */
const getHistory = async (
  req: Request
): ReturnType<typeof paymentService.getUserPaymentHistory> => {
  const options = paymentHistoryQuerySchema.validate(req.query, { stripUnknown: true })
    .value as PaymentHistoryOptions;
  return paymentService.getUserPaymentHistory(getAuthUser(req).id, options);
};

/**
 * Start a checkout for a plan
 * POST /api/payments/checkout
 */
export const createCheckoutController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { planId, billingDetails, successUrl, cancelUrl } = req.body;
    const session = await paymentService.createCheckoutSession(getAuthUser(req).id, planId, {
      billingDetails,
      successUrl,
      cancelUrl,
      ...getClientInfo(req),
    });
    const response: ApiResponse = { success: true, data: session };
    res.status(201).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Ask the gateway for the state of a payment
 * POST /api/payments/verify
 */
export const verifyPaymentController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const payment = await paymentService.processPayment(
      req.body.transactionId,
      getAuthUser(req).id
    );
    const response: ApiResponse = { success: true, data: { payment: toPublicPayment(payment) } };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * 2Checkout IPN endpoint
 * POST /api/payments/webhook
 */
export const paymentWebhookController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const result = await paymentService.handleWebhook(req.body || {}, req.ip);
    if (!result.success) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'WEBHOOK_REJECTED', message: result.message },
      };
      res.status(result.statusCode || 400).json(response);
      return;
    }
    // 2Checkout looks for its read receipt in the body
    res.status(200).type('text/html').send(result.ipnResponse || '');
  } catch (error) {
    next(error);
  }
};

/**
 * Payment history
 * GET /api/payments
 */
export const getPaymentsController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { data, pagination } = await getHistory(req);
    const response: ApiResponse = {
      success: true,
      data: { data: data.map(toPublicPayment), pagination },
    };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Payment history in the shape used by the billing page
 * GET /api/payments/history
 */
export const getBillingHistoryController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { data, pagination } = await getHistory(req);
    const response: ApiResponse = {
      success: true,
      data: { payments: data.map(toPublicPayment), pagination },
    };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Revenue statistics (admin)
 * GET /api/payments/stats
 */
export const getPaymentStatsController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { startDate, endDate } = paymentStatsQuerySchema.validate(req.query, {
      stripUnknown: true,
    }).value as { startDate?: Date; endDate?: Date };
    const stats = await paymentService.getPaymentStats(startDate, endDate);
    const response: ApiResponse = { success: true, data: { stats } };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get one payment
 * GET /api/payments/:id
 */
export const getPaymentByIdController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id, isAdmin } = getAuthUser(req);
    const payment = await paymentService.getPaymentById(getRequiredParam(req, 'id'), id, isAdmin);
    const response: ApiResponse = { success: true, data: { payment: toPublicPayment(payment) } };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get the invoice of a paid payment
 * GET /api/payments/:id/invoice and GET /api/payments/invoice/:id
 */
export const getInvoiceController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { id, isAdmin } = getAuthUser(req);
    const invoice = await paymentService.generateInvoice(getRequiredParam(req, 'id'), id, isAdmin);
    const response: ApiResponse = { success: true, data: { invoice } };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Start a new checkout for a failed payment
 * POST /api/payments/:id/retry
 */
export const retryPaymentController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const session = await paymentService.retryFailedPayment(
      getRequiredParam(req, 'id'),
      getAuthUser(req).id,
      getClientInfo(req)
    );
    const response: ApiResponse = { success: true, data: session };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Refund a payment (admin)
 * POST /api/payments/:id/refund
 */
export const refundPaymentController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const paymentId = getRequiredParam(req, 'id');
    const { amount, reason } = req.body;
    const payment = await paymentService.processRefund(paymentId, { amount, reason });
    logger.info(`Payment ${paymentId} refunded by admin ${getAuthUser(req).id}`);
    const response: ApiResponse = {
      success: true,
      data: { payment: toPublicPayment(payment) },
      message: 'Payment refunded successfully',
    };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};
