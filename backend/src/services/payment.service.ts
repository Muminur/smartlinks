import crypto from 'crypto';
import { Types } from 'mongoose';
import Payment, { IPayment, IPaymentDocument } from '../models/payment.model';
import PaymentLog, { IPaymentLog, PaymentLogAction } from '../models/paymentLog.model';
import Plan, { IPlan, IPlanDocument } from '../models/plan.model';
import User, { IUserDocument } from '../models/user.model';
import { config } from '../config/env';
import { twoCheckoutService, IPNPayload } from './twocheckout.service';
import { emailService } from './email.service';
import { getStoredLimits, GRACE_PERIOD_DAYS } from './planSeed.service';
import { hashIp } from '../utils/analytics.utils';
import { logger } from '../utils/logger';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../utils/errorHandler';

export type PlanTier = IPlan['tier'];
export type PaymentStatus = IPayment['status'];

const DAY_MS = 24 * 60 * 60 * 1000;
const REFUND_CLAIM_MS = 5 * 60 * 1000;
const MAX_PAGE_SIZE = 100;
const EXPIRY_BATCH_SIZE = 500;

/** Rejected notifications written to the audit trail per minute; the rest is only logged */
const MAX_REJECTION_LOGS_PER_MINUTE = 20;

export const TIER_ORDER: PlanTier[] = ['free', 'pro', 'business', 'enterprise'];

/** Log actions that change the derived subscription state; the latest one wins */
const STATE_ACTIONS: PaymentLogAction[] = [
  'SUBSCRIPTION_ACTIVATED',
  'SUBSCRIPTION_CANCELLED',
  'SUBSCRIPTION_REACTIVATED',
  'SUBSCRIPTION_EXPIRED',
  'DOWNGRADE_SCHEDULED',
  'TRIAL_STARTED',
];

export interface CheckoutOptions {
  billingDetails?: IPayment['billingDetails'];
  successUrl?: string;
  cancelUrl?: string;
  /** As received from the client; the records keep a hash of it */
  ipAddress?: string;
  userAgent?: string;
}

export interface CheckoutSession {
  checkoutUrl: string;
  paymentId: string;
  transactionId: string;
  amount: number;
  currency: string;
  expiresAt: Date;
}

export interface WebhookResult {
  success: boolean;
  message: string;
  statusCode?: number;
  ipnResponse?: string;
}

export interface PaymentHistoryOptions {
  page?: number;
  limit?: number;
  status?: PaymentStatus;
  startDate?: Date;
  endDate?: Date;
}

export interface Invoice {
  invoiceNumber: string;
  invoiceDate: Date;
  dueDate: Date;
  customer: {
    name: string;
    email: string;
    address?: IPayment['billingDetails']['address'];
  };
  items: { description: string; quantity: number; unitPrice: number; total: number }[];
  subtotal: number;
  tax: number;
  total: number;
  currency: string;
  status: 'paid' | 'refunded';
  refundAmount?: number;
  transactionId: string;
}

export interface PaymentStats {
  totalRevenue: number;
  totalRefunded: number;
  totalPayments: number;
  completedPayments: number;
  failedPayments: number;
  refundedPayments: number;
  successRate: number;
  averageOrderValue: number;
  revenueByPlan: Record<string, number>;
  revenueByMonth: { year: number; month: number; revenue: number }[];
}

export interface CreatePaymentLogData {
  paymentId?: string;
  userId?: string;
  action: PaymentLogAction;
  details?: Record<string, unknown>;
  /** As received from the client; the entry keeps a hash of it */
  ipAddress?: string;
  userAgent?: string;
}

/**
 * An address as the billing records keep it: hashed like the addresses of visitors, so
 * that records from one address can be told to belong together without naming it.
 */
const toStoredIp = (ipAddress?: string): string | undefined =>
  ipAddress ? hashIp(ipAddress) : undefined;

/** Subscription facts that are not stored on the user document */
export interface SubscriptionState {
  isTrial: boolean;
  cancelledAt: Date | null;
  scheduledPlan: PlanTier | null;
  details: Record<string, unknown>;
}

export const roundMoney = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;

/** Add one billing cycle; the 31st becomes the last day of a shorter month */
export const addBillingCycle = (start: Date, cycle: IPlan['billingCycle']): Date => {
  const end = new Date(start);
  const day = end.getDate();
  if (cycle === 'yearly') {
    end.setFullYear(end.getFullYear() + 1);
  } else {
    end.setMonth(end.getMonth() + 1);
  }
  if (end.getDate() !== day) {
    end.setDate(0);
  }
  return end;
};

export const getDaysRemaining = (endDate?: Date | null, now: Date = new Date()): number =>
  endDate ? Math.max(0, Math.ceil((endDate.getTime() - now.getTime()) / DAY_MS)) : 0;

/** Value of the unused part of the current period */
export const calculateUnusedCredit = (
  price: number,
  startDate?: Date | null,
  endDate?: Date | null
): { daysRemaining: number; daysInCycle: number; credit: number } => {
  const cycle =
    startDate && endDate ? Math.round((endDate.getTime() - startDate.getTime()) / DAY_MS) : 0;
  const daysInCycle = cycle > 0 ? cycle : 30;
  const daysRemaining = Math.min(getDaysRemaining(endDate), daysInCycle);
  return {
    daysRemaining,
    daysInCycle,
    credit: roundMoney((price * daysRemaining) / daysInCycle),
  };
};

const isExpired = (endDate?: Date | null): boolean =>
  Boolean(endDate && endDate.getTime() <= Date.now());

const firstString = (value: unknown): string => {
  const item = Array.isArray(value) ? value[0] : value;
  return typeof item === 'string' || typeof item === 'number' ? String(item).trim() : '';
};

/** Why a gateway call failed, for the log */
const getReason = (error: unknown): string => {
  const source = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  return source instanceof Error ? source.message : String(source);
};

/**
 * Payment Service
 * Handles checkout, gateway notifications, refunds and the billing audit trail
 */
class PaymentService {
  private rejectionLogs = { windowStart: 0, count: 0 };

  /**
   * Start a purchase. An upgrade in the middle of a paid period starts a new
   * full period and is charged the plan price minus the unused credit.
   */
  async createCheckoutSession(
    userId: string,
    planId: string,
    options: CheckoutOptions = {}
  ): Promise<CheckoutSession> {
    const user = await User.findById(userId);
    if (!user) {
      throw new NotFoundError('User not found');
    }

    const plan = await Plan.findById(planId);
    if (!plan) {
      throw new NotFoundError('Plan not found');
    }
    if (!plan.isActive) {
      throw new ValidationError('This plan is no longer available');
    }
    if (plan.tier === 'free' || plan.price <= 0) {
      throw new ValidationError('The free plan does not require payment');
    }

    const amount = roundMoney(plan.price - (await this.getUpgradeCredit(user, plan)));
    if (amount <= 0) {
      throw new ValidationError(
        'Your remaining credit covers this plan. Please contact support to complete the change.'
      );
    }

    const transactionId = this.generateTransactionId();
    const returnUrl =
      options.successUrl ||
      `${config.FRONTEND_URL}/dashboard/billing?payment=success&transactionId=${transactionId}`;

    // Fails with 503 when the gateway is not configured, before anything is stored
    const checkout = await twoCheckoutService.generateCheckoutUrl({
      transactionId,
      productCode: plan.twoCheckoutPlanId || undefined,
      tier: plan.tier,
      billingCycle: plan.billingCycle,
      amount,
      currency: plan.currency,
      customerId: userId,
      customerEmail: options.billingDetails?.email || user.email,
      customerName: options.billingDetails?.name || user.name,
      returnUrl,
      cancelUrl: options.cancelUrl || `${config.FRONTEND_URL}/dashboard/subscription`,
    });

    const payment = await Payment.create({
      userId: new Types.ObjectId(userId),
      planId: plan._id,
      transactionId,
      amount,
      currency: plan.currency,
      status: 'pending',
      paymentMethod: 'credit_card',
      paymentGateway: '2checkout',
      billingDetails: {
        ...options.billingDetails,
        name: options.billingDetails?.name || user.name,
        email: options.billingDetails?.email || user.email,
      },
      metadata: { ipAddress: toStoredIp(options.ipAddress), userAgent: options.userAgent },
    });

    const paymentId = String(payment._id);
    await this.logSafely({
      paymentId,
      userId,
      action: 'CHECKOUT_INITIATED',
      details: { amount, currency: plan.currency, tier: plan.tier },
      ipAddress: options.ipAddress,
      userAgent: options.userAgent,
    });

    return {
      checkoutUrl: checkout.url,
      paymentId,
      transactionId,
      amount,
      currency: plan.currency,
      expiresAt: checkout.expiresAt,
    };
  }

  /**
   * Ask the gateway for the state of a payment and apply the outcome.
   * With `userId`, only that user's payment can be processed.
   */
  async processPayment(transactionId: string, userId?: string): Promise<IPaymentDocument> {
    const payment = await Payment.findOne({ transactionId });
    if (!payment) {
      throw new NotFoundError('Payment not found');
    }
    if (userId && payment.userId.toString() !== userId) {
      throw new ForbiddenError('You do not have permission to access this payment');
    }
    if (payment.status !== 'pending') {
      return payment;
    }

    const result = await twoCheckoutService.verifyPayment(transactionId);

    if (result.verified && result.status === 'completed') {
      const problem = this.findAmountProblem(payment, result.amount, result.currency);
      if (problem) {
        await this.flagForReview(payment, problem);
        return payment;
      }
      return this.completePayment(payment, result.gatewayReference, result.subscriptionId);
    }

    if (result.status === 'failed') {
      return this.failPayment(payment, result.error || 'Payment verification failed');
    }

    // Still being processed by the gateway
    return payment;
  }

  /**
   * Handle a 2Checkout IPN. Nothing in the payload is trusted before its
   * signature is verified, and replays do not change anything.
   */
  async handleWebhook(payload: IPNPayload, ipAddress?: string): Promise<WebhookResult> {
    if (!twoCheckoutService.validateIPNSignature(payload)) {
      await this.logRejectedWebhook('invalid_signature', payload, ipAddress);
      const error = new ValidationError('Invalid webhook signature');
      error.logContext = { event: 'payment_webhook_signature_invalid' };
      throw error;
    }

    const status = firstString(payload.ORDERSTATUS).toUpperCase();
    const gatewayReference = firstString(payload.REFNO);

    const acknowledge = (message: string): WebhookResult => ({
      success: true,
      message,
      ipnResponse: twoCheckoutService.generateIPNResponse(payload),
    });

    if (firstString(payload.TEST_ORDER) === '1' && !twoCheckoutService.isSandbox()) {
      logger.warn(`Ignored test order ${gatewayReference}: sandbox mode is off`);
      await this.logRejectedWebhook('test_order', payload, ipAddress);
      return acknowledge('Test order ignored');
    }

    const payment = await this.findWebhookPayment(payload, status);
    if (!payment) {
      logger.warn(`Payment webhook for unknown order ${gatewayReference} (status ${status})`);
      return { success: false, statusCode: 404, message: 'Payment not found' };
    }

    await this.logSafely({
      paymentId: String(payment._id),
      userId: payment.userId.toString(),
      action: 'WEBHOOK_RECEIVED',
      details: { status, gatewayReference },
      ipAddress,
    });

    switch (status) {
      case 'COMPLETE': {
        if (payment.status === 'completed' || payment.status === 'refunded') {
          return this.acknowledgeDuplicate(payment, status, acknowledge);
        }
        const total = Number(firstString(payload.IPN_TOTALGENERAL) || NaN);
        const problem = this.findAmountProblem(
          payment,
          Number.isFinite(total) ? total : undefined,
          firstString(payload.CURRENCY) || undefined
        );
        if (problem) {
          await this.flagForReview(payment, problem);
          return acknowledge('Payment requires manual review');
        }
        await this.completePayment(
          payment,
          gatewayReference,
          firstString(payload.IPN_LICENSE_REF) || undefined
        );
        return acknowledge('Payment completed');
      }

      case 'REFUND':
      case 'REVERSED': {
        if (payment.status === 'pending') {
          await this.failPayment(payment, 'Payment reversed by the gateway');
          return acknowledge('Payment reversed');
        }
        if (payment.status !== 'completed') {
          return this.acknowledgeDuplicate(payment, status, acknowledge);
        }
        const isPartial = firstString(payload.REFUND_TYPE).toUpperCase() === 'PARTIAL';
        const reported = Math.abs(Number(firstString(payload.IPN_TOTALGENERAL)) || 0);
        const amount = isPartial ? Math.min(reported, payment.amount) : payment.amount;
        if (!isPartial) {
          await this.revokeSubscription(payment);
        }
        await payment.processRefund(amount, 'Refunded by the payment gateway');
        await this.logSafely({
          paymentId: String(payment._id),
          userId: payment.userId.toString(),
          action: 'REFUND_PROCESSED',
          details: { amount, source: 'webhook', partial: isPartial },
          ipAddress,
        });
        return acknowledge('Refund processed');
      }

      case 'FAILED':
      case 'CANCELED':
      case 'INVALID': {
        if (payment.status !== 'pending') {
          return this.acknowledgeDuplicate(payment, status, acknowledge);
        }
        await this.failPayment(payment, `Order status: ${status}`);
        return acknowledge('Payment failure recorded');
      }

      default:
        // PENDING, PAYMENT_AUTHORIZED, SUSPECT, ... : COMPLETE follows once it is paid
        return acknowledge('Notification recorded');
    }
  }

  /**
   * Refund a completed payment. A full refund also ends the subscription it paid for.
   */
  async processRefund(
    paymentId: string,
    data: { amount?: number; reason: string }
  ): Promise<IPaymentDocument> {
    const payment = await Payment.findById(paymentId);
    if (!payment) {
      throw new NotFoundError('Payment not found');
    }
    if (payment.status !== 'completed') {
      throw new ValidationError('Only completed payments can be refunded');
    }

    const amount = roundMoney(data.amount ?? payment.amount);
    if (!(amount > 0)) {
      throw new ValidationError('Refund amount must be greater than zero');
    }
    if (amount > payment.amount) {
      throw new ValidationError('Refund amount cannot exceed the payment amount');
    }
    const isFullRefund = amount === roundMoney(payment.amount);

    await this.claimRefund(paymentId);

    const userId = payment.userId.toString();
    const gatewayReference = firstString(payment.metadata?.gatewayReference);
    let refundId: string | undefined;
    try {
      const result = await twoCheckoutService.processRefund({
        reference: gatewayReference || payment.transactionId,
        amount,
        isFullRefund,
        reason: data.reason,
      });
      if (!result.success) {
        throw new ConflictError('The payment gateway rejected the refund');
      }
      refundId = result.refundId;
    } catch (error) {
      // After a 502 the refund may still have gone through, so the claim is left
      // to expire on its own; every other failure is safe to retry right away.
      if ((error as { statusCode?: number }).statusCode !== 502) {
        await Payment.updateOne(
          { _id: paymentId },
          { $unset: { 'metadata.refundRequestedAt': 1 } }
        );
      }
      await this.logSafely({ paymentId, userId, action: 'REFUND_FAILED', details: { amount } });
      throw error;
    }

    payment.status = 'refunded';
    payment.refundAmount = amount;
    payment.refundReason = data.reason;
    payment.refundedAt = new Date();
    await payment.save();

    await this.logSafely({
      paymentId,
      userId,
      action: 'REFUND_PROCESSED',
      details: { amount, reason: data.reason, refundId, partial: !isFullRefund },
    });

    if (isFullRefund) {
      await this.revokeSubscription(payment);
    }

    logger.info(`Refunded ${amount} ${payment.currency} for payment ${paymentId}`);
    return payment;
  }

  /**
   * Paginated payment history of one user
   */
  async getUserPaymentHistory(
    userId: string,
    options: PaymentHistoryOptions = {}
  ): Promise<{
    data: IPaymentDocument[];
    pagination: { page: number; limit: number; total: number; pages: number };
  }> {
    const page = Math.max(1, options.page || 1);
    const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, options.limit || 10));

    const query: Record<string, unknown> = { userId: new Types.ObjectId(userId) };
    if (options.status) {
      query.status = options.status;
    }
    if (options.startDate || options.endDate) {
      query.createdAt = this.buildDateRange(options.startDate, options.endDate);
    }

    const [data, total] = await Promise.all([
      Payment.find(query)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('planId', 'name tier price currency billingCycle'),
      Payment.countDocuments(query),
    ]);

    return { data, pagination: { page, limit, total, pages: Math.ceil(total / limit) } };
  }

  /**
   * Get one payment; only its owner or an admin may see it
   */
  async getPaymentById(
    paymentId: string,
    userId: string,
    isAdmin = false
  ): Promise<IPaymentDocument> {
    const payment = await Payment.findById(paymentId).populate(
      'planId',
      'name tier price currency billingCycle'
    );
    if (!payment) {
      throw new NotFoundError('Payment not found');
    }
    if (!isAdmin && payment.userId.toString() !== userId) {
      throw new ForbiddenError('You do not have permission to access this payment');
    }
    return payment;
  }

  /**
   * Invoice data for a paid (or since refunded) payment
   */
  async generateInvoice(paymentId: string, userId: string, isAdmin = false): Promise<Invoice> {
    const payment = await Payment.findById(paymentId)
      .populate('userId', 'name email')
      .populate('planId', 'name billingCycle');
    if (!payment) {
      throw new NotFoundError('Payment not found');
    }

    // Both references are populated above; either is null if the document was deleted
    const customer = payment.userId as unknown as Pick<IUserDocument, '_id' | 'name' | 'email'> | null;
    const plan = payment.planId as unknown as Pick<IPlanDocument, 'name' | 'billingCycle'> | null;

    if (!isAdmin && String(customer?._id) !== userId) {
      throw new ForbiddenError('You do not have permission to access this invoice');
    }
    if (payment.status !== 'completed' && payment.status !== 'refunded') {
      throw new ValidationError('Invoices are only available for completed payments');
    }

    const issuedAt = payment.createdAt || new Date();
    const cycle = plan?.billingCycle === 'yearly' ? 'Yearly' : 'Monthly';

    return {
      invoiceNumber: payment.invoiceNumber || payment.transactionId,
      invoiceDate: issuedAt,
      dueDate: issuedAt,
      customer: {
        name: payment.billingDetails?.name || customer?.name || '',
        email: payment.billingDetails?.email || customer?.email || '',
        address: payment.billingDetails?.address,
      },
      items: [
        {
          description: `${plan?.name || 'Subscription'} - ${cycle}`,
          quantity: 1,
          unitPrice: payment.amount,
          total: payment.amount,
        },
      ],
      subtotal: payment.amount,
      // Taxes are calculated, collected and documented by 2Checkout
      tax: 0,
      total: payment.amount,
      currency: payment.currency,
      status: payment.status === 'refunded' ? 'refunded' : 'paid',
      refundAmount: payment.refundAmount ?? undefined,
      transactionId: payment.transactionId,
    };
  }

  /**
   * Start a new checkout for a failed payment.
   * With `userId`, only that user's payment can be retried.
   */
  async retryFailedPayment(
    paymentId: string,
    userId?: string,
    options: CheckoutOptions = {}
  ): Promise<CheckoutSession> {
    const payment = await Payment.findById(paymentId);
    if (!payment) {
      throw new NotFoundError('Payment not found');
    }
    const ownerId = payment.userId.toString();
    if (userId && ownerId !== userId) {
      throw new ForbiddenError('You do not have permission to access this payment');
    }
    if (payment.status !== 'failed') {
      throw new ValidationError('Only failed payments can be retried');
    }

    const session = await this.createCheckoutSession(ownerId, payment.planId.toString(), options);
    await this.logSafely({
      paymentId,
      userId: ownerId,
      action: 'PAYMENT_RETRIED',
      details: { newPaymentId: session.paymentId },
      ipAddress: options.ipAddress,
      userAgent: options.userAgent,
    });
    return session;
  }

  /**
   * Revenue figures. Refunded payments count as completed sales whose refund
   * is subtracted from the revenue.
   */
  async getPaymentStats(startDate?: Date, endDate?: Date): Promise<PaymentStats> {
    const match: Record<string, unknown> = {};
    if (startDate || endDate) {
      match.createdAt = this.buildDateRange(startDate, endDate);
    }
    const paid = { $in: ['$status', ['completed', 'refunded']] };
    const refunded = { $ifNull: ['$refundAmount', 0] };
    const countIf = (condition: object): { $sum: object } => ({
      $sum: { $cond: [condition, 1, 0] },
    });
    const paidMatch = { ...match, status: { $in: ['completed', 'refunded'] } };
    const netRevenue = { $sum: { $subtract: ['$amount', refunded] } };

    const [totals, byPlan, byMonth] = await Promise.all([
      Payment.aggregate<{
        totalRevenue: number;
        totalRefunded: number;
        totalPayments: number;
        completedPayments: number;
        failedPayments: number;
        refundedPayments: number;
      }>([
        { $match: match },
        {
          $group: {
            _id: null,
            totalRevenue: { $sum: { $cond: [paid, '$amount', 0] } },
            totalRefunded: { $sum: { $cond: [paid, refunded, 0] } },
            totalPayments: { $sum: 1 },
            completedPayments: countIf(paid),
            failedPayments: countIf({ $eq: ['$status', 'failed'] }),
            refundedPayments: countIf({ $eq: ['$status', 'refunded'] }),
          },
        },
      ]),
      Payment.aggregate<{ _id: unknown; revenue: number; plan?: { tier?: string } }>([
        { $match: paidMatch },
        { $group: { _id: '$planId', revenue: netRevenue } },
        { $lookup: { from: 'plans', localField: '_id', foreignField: '_id', as: 'plan' } },
        { $unwind: { path: '$plan', preserveNullAndEmptyArrays: true } },
        { $project: { revenue: 1, 'plan.tier': 1 } },
      ]),
      Payment.aggregate<{ _id: { year: number; month: number }; revenue: number }>([
        { $match: paidMatch },
        {
          $group: {
            _id: { year: { $year: '$createdAt' }, month: { $month: '$createdAt' } },
            revenue: netRevenue,
          },
        },
        { $sort: { '_id.year': -1, '_id.month': -1 } },
        { $limit: 24 },
        { $sort: { '_id.year': 1, '_id.month': 1 } },
      ]),
    ]);

    const total = totals[0] ?? {
      totalRevenue: 0,
      totalRefunded: 0,
      totalPayments: 0,
      completedPayments: 0,
      failedPayments: 0,
      refundedPayments: 0,
    };
    const totalRevenue = roundMoney(total.totalRevenue - total.totalRefunded);

    const revenueByPlan: Record<string, number> = {};
    for (const entry of byPlan) {
      const tier = entry.plan?.tier || 'unknown';
      revenueByPlan[tier] = roundMoney((revenueByPlan[tier] || 0) + entry.revenue);
    }

    return {
      totalRevenue,
      totalRefunded: roundMoney(total.totalRefunded),
      totalPayments: total.totalPayments,
      completedPayments: total.completedPayments,
      failedPayments: total.failedPayments,
      refundedPayments: total.refundedPayments,
      successRate: total.totalPayments
        ? roundMoney((total.completedPayments / total.totalPayments) * 100)
        : 0,
      averageOrderValue: total.completedPayments
        ? roundMoney(totalRevenue / total.completedPayments)
        : 0,
      revenueByPlan,
      revenueByMonth: byMonth.map((entry) => ({
        year: entry._id.year,
        month: entry._id.month,
        revenue: roundMoney(entry.revenue),
      })),
    };
  }

  /**
   * Append an entry to the billing audit trail
   */
  async createPaymentLog(data: CreatePaymentLogData): Promise<IPaymentLog & { id: string }> {
    const entry: IPaymentLog = {
      paymentId: data.paymentId ? new Types.ObjectId(data.paymentId) : undefined,
      userId: data.userId ? new Types.ObjectId(data.userId) : undefined,
      action: data.action,
      details: data.details || {},
      ipAddress: toStoredIp(data.ipAddress),
      userAgent: data.userAgent?.slice(0, 500),
      timestamp: new Date(),
    };
    const log = await PaymentLog.create(entry);
    return { ...entry, id: String(log._id) };
  }

  /**
   * Audit trail of one payment, newest first
   */
  async getPaymentLogs(
    paymentId: string,
    options: { limit?: number } = {}
  ): Promise<IPaymentLog[]> {
    const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, options.limit || 50));
    return PaymentLog.find({ paymentId: new Types.ObjectId(paymentId) })
      .sort({ timestamp: -1 })
      .limit(limit)
      .lean<IPaymentLog[]>();
  }

  /**
   * Move users whose paid period is over to the free plan.
   * Renewing subscriptions are given the grace period first, so a late IPN does
   * not interrupt the service. Returns the number of users moved.
   */
  async checkExpiredSubscriptions(): Promise<number> {
    const now = Date.now();
    const users = await User.find(
      {
        'plan.type': { $ne: 'free' },
        $or: [
          { 'plan.autoRenew': false, 'plan.endDate': { $ne: null, $lte: new Date(now) } },
          {
            'plan.autoRenew': true,
            'plan.endDate': { $ne: null, $lte: new Date(now - GRACE_PERIOD_DAYS * DAY_MS) },
          },
        ],
      },
      'plan',
      { limit: EXPIRY_BATCH_SIZE }
    );

    let downgraded = 0;
    for (const user of users) {
      try {
        if (user.plan.endDate && (await this.expireSubscription(String(user._id), user.plan.endDate))) {
          downgraded++;
        }
      } catch (error) {
        logger.error(`Failed to expire the subscription of user ${String(user._id)}:`, error);
      }
    }
    if (downgraded > 0) {
      logger.info(`Moved ${downgraded} expired subscriptions to the free plan`);
    }
    return downgraded;
  }

  /**
   * Move one user to the free plan, unless the period was renewed in the meantime
   */
  async expireSubscription(userId: string, endDate: Date): Promise<boolean> {
    const limits = getStoredLimits('free');
    const result = await User.updateOne(
      { _id: userId, 'plan.type': { $ne: 'free' }, 'plan.endDate': endDate },
      {
        $set: {
          'plan.type': 'free',
          'plan.startDate': new Date(),
          'plan.endDate': null,
          'plan.autoRenew': false,
          'quota.linksLimit': limits.linksLimit,
          'quota.clicksLimit': limits.clicksLimit,
          'quota.domainsLimit': limits.domainsLimit,
        },
      }
    );
    if (!result?.modifiedCount) {
      return false;
    }
    await this.logSafely({ userId, action: 'SUBSCRIPTION_EXPIRED', details: { endDate } });
    return true;
  }

  /**
   * Trial, cancellation and scheduled-change state, derived from the audit trail
   * because the user document has no fields for it
   */
  async getSubscriptionState(userId: string): Promise<SubscriptionState> {
    const latest = await PaymentLog.findOne(
      { userId: new Types.ObjectId(userId), action: { $in: STATE_ACTIONS } },
      null,
      { sort: { timestamp: -1, _id: -1 }, lean: true }
    );
    const details = latest?.details || {};
    return {
      isTrial: latest?.action === 'TRIAL_STARTED' || details.isTrial === true,
      cancelledAt: latest?.action === 'SUBSCRIPTION_CANCELLED' ? latest.timestamp : null,
      scheduledPlan:
        latest?.action === 'DOWNGRADE_SCHEDULED' ? (details.targetTier as PlanTier) : null,
      details,
    };
  }

  /** Whether the account has ever started a trial */
  async hasUsedTrial(userId: string): Promise<boolean> {
    return Boolean(
      await PaymentLog.exists({ userId: new Types.ObjectId(userId), action: 'TRIAL_STARTED' })
    );
  }

  /**
   * Turn recurring billing on or off at the gateway for the user's latest order.
   * Does nothing when the subscription was never billed through the gateway.
   */
  async setRecurringBilling(userId: string, enabled: boolean): Promise<void> {
    const payment = await Payment.findOne(
      { userId: new Types.ObjectId(userId), status: { $in: ['completed', 'refunded'] } },
      null,
      { sort: { createdAt: -1 } }
    );
    const reference = payment ? await this.resolveSubscriptionReference(payment) : undefined;
    if (reference) {
      await twoCheckoutService.setRecurringBilling(reference, enabled);
    }
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private generateTransactionId(): string {
    return `TXN_${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;
  }

  private buildDateRange(startDate?: Date, endDate?: Date): { $gte?: Date; $lte?: Date } {
    return { ...(startDate && { $gte: startDate }), ...(endDate && { $lte: endDate }) };
  }

  /** Validates the plan change and returns the credit for the unused period */
  private async getUpgradeCredit(user: IUserDocument, target: IPlanDocument): Promise<number> {
    const current = user.plan.type;
    if (current === 'free' || isExpired(user.plan.endDate)) {
      return 0;
    }

    const { isTrial } = await this.getSubscriptionState(String(user._id));
    if (isTrial) {
      return 0; // nothing was paid for the current period
    }
    if (current === target.tier) {
      throw new ValidationError('You are already subscribed to this plan');
    }
    if (TIER_ORDER.indexOf(target.tier) < TIER_ORDER.indexOf(current)) {
      throw new ValidationError(
        'You have an active subscription to a higher plan. Schedule a downgrade first and subscribe to the lower plan once the current period ends.'
      );
    }

    const currentPlan = await Plan.findOne({ tier: current });
    return currentPlan
      ? calculateUnusedCredit(currentPlan.price, user.plan.startDate, user.plan.endDate).credit
      : 0;
  }

  /** Describes why the paid amount cannot be accepted, if so */
  private findAmountProblem(
    payment: IPaymentDocument,
    amount?: number,
    currency?: string
  ): string | undefined {
    if (currency && currency.toUpperCase() !== payment.currency.toUpperCase()) {
      return `Currency mismatch: expected ${payment.currency}, received ${currency}`;
    }
    // More than expected is fine: the gateway adds taxes
    if (amount !== undefined && amount < payment.amount - 0.01) {
      return `Amount mismatch: expected ${payment.amount}, received ${amount}`;
    }
    return undefined;
  }

  private async flagForReview(payment: IPaymentDocument, problem: string): Promise<void> {
    logger.error(`Payment ${String(payment._id)} requires manual review: ${problem}`);
    await this.logSafely({
      paymentId: String(payment._id),
      userId: payment.userId.toString(),
      action: 'PAYMENT_REVIEW_REQUIRED',
      details: { problem },
    });
  }

  /**
   * Activate the plan, then mark the payment completed. In this order, a crash in
   * between is repaired by the gateway's next notification. Activation is safe to
   * repeat because the period does not depend on the user's current end date.
   */
  private async completePayment(
    payment: IPaymentDocument,
    gatewayReference?: string,
    subscriptionId?: string
  ): Promise<IPaymentDocument> {
    if (gatewayReference) {
      payment.metadata = { ...(payment.metadata || {}), gatewayReference };
    }
    if (subscriptionId) {
      payment.subscriptionId = subscriptionId;
    }

    await this.activateSubscription(payment);
    const completed = await payment.markAsCompleted();
    await this.logSafely({
      paymentId: String(payment._id),
      userId: payment.userId.toString(),
      action: 'PAYMENT_COMPLETED',
      details: { amount: payment.amount, currency: payment.currency, gatewayReference },
    });
    return completed;
  }

  private async failPayment(payment: IPaymentDocument, reason: string): Promise<IPaymentDocument> {
    const failed = await payment.markAsFailed(reason);
    await this.logSafely({
      paymentId: String(payment._id),
      userId: payment.userId.toString(),
      action: 'PAYMENT_FAILED',
      details: { reason },
    });
    return failed;
  }

  private async activateSubscription(payment: IPaymentDocument): Promise<void> {
    const [user, plan] = [
      await User.findById(payment.userId),
      await Plan.findById(payment.planId),
    ];
    if (!user || !plan) {
      await this.flagForReview(payment, 'Paid, but the user or plan no longer exists');
      return;
    }

    const isActive = user.plan.type !== 'free' && !isExpired(user.plan.endDate);
    const isRenewal = Boolean(payment.metadata?.renewalOf);
    const isLower = TIER_ORDER.indexOf(plan.tier) < TIER_ORDER.indexOf(user.plan.type);
    if (isActive && (isLower || (isRenewal && plan.tier !== user.plan.type))) {
      await this.flagForReview(
        payment,
        `Paid for ${plan.tier}, but the user has an active ${user.plan.type} plan`
      );
      return;
    }

    const periodStart = payment.metadata?.periodStart;
    const startDate = periodStart instanceof Date ? periodStart : new Date();

    user.plan.type = plan.tier;
    user.plan.startDate = startDate;
    user.plan.endDate = addBillingCycle(startDate, plan.billingCycle);
    user.plan.autoRenew = true;
    // A record of the tier's limits; decisions read the plan table
    Object.assign(user.quota, getStoredLimits(plan.tier));
    await user.save();

    await this.logSafely({
      paymentId: String(payment._id),
      userId: String(user._id),
      action: 'SUBSCRIPTION_ACTIVATED',
      details: { tier: plan.tier, endDate: user.plan.endDate, renewal: isRenewal },
    });

    if (!isRenewal) {
      await this.stopPreviousSubscriptions(payment);
      try {
        await emailService.sendSubscriptionUpgradeEmail(user, {
          name: plan.name,
          price: plan.price,
        });
      } catch (error) {
        logger.error('Failed to send the subscription email:', error);
      }
    }
  }

  /** The new purchase replaces older ones, which must not be billed again */
  private async stopPreviousSubscriptions(payment: IPaymentDocument): Promise<void> {
    const previous =
      (await Payment.find(
        { userId: payment.userId, status: 'completed', _id: { $ne: payment._id } },
        null,
        { sort: { createdAt: -1 }, limit: 5 }
      )) || [];

    const stopped = new Set<string>();
    for (const old of previous) {
      try {
        const reference = await this.resolveSubscriptionReference(old);
        if (!reference || reference === payment.subscriptionId || stopped.has(reference)) {
          continue;
        }
        await twoCheckoutService.setRecurringBilling(reference, false);
        stopped.add(reference);
        await this.logSafely({
          paymentId: String(old._id),
          userId: old.userId.toString(),
          action: 'RECURRING_BILLING_DISABLED',
          details: { replacedBy: String(payment._id) },
        });
      } catch (error) {
        logger.error(
          `Could not stop recurring billing for payment ${String(old._id)}; stop it in the 2Checkout control panel (${getReason(error)})`
        );
        await this.logSafely({
          paymentId: String(old._id),
          userId: old.userId.toString(),
          action: 'RECURRING_BILLING_DISABLE_FAILED',
          details: { replacedBy: String(payment._id) },
        });
      }
    }
  }

  private async resolveSubscriptionReference(
    payment: IPaymentDocument
  ): Promise<string | undefined> {
    if (payment.subscriptionId) {
      return payment.subscriptionId;
    }
    const reference = firstString(payment.metadata?.gatewayReference);
    return reference
      ? (await twoCheckoutService.getOrderDetails(reference)).subscriptionId
      : undefined;
  }

  /** Ends the subscription that a fully refunded payment paid for */
  private async revokeSubscription(payment: IPaymentDocument): Promise<void> {
    try {
      const reference = await this.resolveSubscriptionReference(payment);
      if (reference) {
        await twoCheckoutService.setRecurringBilling(reference, false);
      }
    } catch (error) {
      logger.error(
        `Could not stop recurring billing for refunded payment ${String(payment._id)}; stop it in the 2Checkout control panel (${getReason(error)})`
      );
      await this.logSafely({
        paymentId: String(payment._id),
        userId: payment.userId.toString(),
        action: 'RECURRING_BILLING_DISABLE_FAILED',
      });
    }

    const user = await User.findById(payment.userId);
    if (!user) {
      return;
    }

    // Leave the user alone if the plan in use was paid for by something else
    const plan = await Plan.findById(payment.planId);
    if (plan && user.plan.type !== 'free' && plan.tier !== user.plan.type) {
      return;
    }
    const newerPayment = await Payment.exists({
      userId: payment.userId,
      planId: payment.planId,
      status: 'completed',
      _id: { $ne: payment._id },
      createdAt: { $gt: payment.createdAt || new Date() },
    });
    if (newerPayment) {
      return;
    }

    user.plan.type = 'free';
    user.plan.startDate = new Date();
    user.plan.endDate = undefined;
    user.plan.autoRenew = false;
    Object.assign(user.quota, getStoredLimits('free'));
    await user.save();

    await this.logSafely({
      paymentId: String(payment._id),
      userId: String(user._id),
      action: 'SUBSCRIPTION_EXPIRED',
      details: { reason: 'refund' },
    });
  }

  /** Atomically reserves the refund so two admins cannot issue it twice */
  private async claimRefund(paymentId: string): Promise<void> {
    const claimed = await Payment.findOneAndUpdate(
      {
        _id: paymentId,
        status: 'completed',
        $or: [
          { 'metadata.refundRequestedAt': { $exists: false } },
          { 'metadata.refundRequestedAt': { $lt: new Date(Date.now() - REFUND_CLAIM_MS) } },
        ],
      },
      { $set: { 'metadata.refundRequestedAt': new Date() } }
    );
    if (claimed === null) {
      throw new ConflictError('A refund for this payment is already being processed');
    }
  }

  private async acknowledgeDuplicate(
    payment: IPaymentDocument,
    status: string,
    acknowledge: (message: string) => WebhookResult
  ): Promise<WebhookResult> {
    await this.logSafely({
      paymentId: String(payment._id),
      userId: payment.userId.toString(),
      action: 'WEBHOOK_DUPLICATE',
      details: { status, paymentStatus: payment.status },
    });
    return acknowledge('Notification already processed');
  }

  /**
   * Find the payment a notification is about. Automatic renewals are new orders
   * at the gateway, so they get their own payment on first sight.
   */
  private async findWebhookPayment(
    payload: IPNPayload,
    status: string
  ): Promise<IPaymentDocument | null> {
    const reference = firstString(payload.REFNO);
    const originalReference = firstString(payload.ORIGINAL_REFNOEXT);
    const externalReference = firstString(payload.REFNOEXT);

    if (originalReference && reference) {
      const renewal = await Payment.findOne({ transactionId: reference });
      if (renewal || status !== 'COMPLETE') {
        return renewal;
      }
      return this.createRenewalPayment(payload, reference, originalReference);
    }

    const transactionId = externalReference || reference;
    return transactionId ? Payment.findOne({ transactionId }) : null;
  }

  private async createRenewalPayment(
    payload: IPNPayload,
    reference: string,
    originalReference: string
  ): Promise<IPaymentDocument | null> {
    const original = await Payment.findOne({ transactionId: originalReference });
    if (!original) {
      return null;
    }
    const [user, plan] = [
      await User.findById(original.userId),
      await Plan.findById(original.planId),
    ];

    // The period is fixed here, once: transactionId is unique, so concurrent
    // notifications end up with the same payment and the same period.
    const now = new Date();
    const currentEnd = user?.plan.endDate;
    const graceStart = now.getTime() - GRACE_PERIOD_DAYS * DAY_MS;
    const periodStart = currentEnd && currentEnd.getTime() > graceStart ? currentEnd : now;

    try {
      return await Payment.create({
        userId: original.userId,
        planId: original.planId,
        transactionId: reference,
        amount: plan?.price ?? original.amount,
        currency: original.currency,
        status: 'pending',
        paymentMethod: original.paymentMethod,
        paymentGateway: '2checkout',
        billingDetails: original.billingDetails,
        subscriptionId:
          firstString(payload.IPN_LICENSE_REF) || original.subscriptionId || undefined,
        metadata: { gatewayReference: reference, renewalOf: String(original._id), periodStart },
      });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        return Payment.findOne({ transactionId: reference });
      }
      throw error;
    }
  }

  /**
   * Record a notification that was not acted upon. Anyone can send one, so its
   * references are cut short and stored as claims, not linked to a payment, and
   * the number of entries is limited.
   */
  private async logRejectedWebhook(
    reason: 'invalid_signature' | 'test_order',
    payload: IPNPayload,
    ipAddress?: string
  ): Promise<void> {
    const now = Date.now();
    if (now - this.rejectionLogs.windowStart >= 60 * 1000) {
      this.rejectionLogs = { windowStart: now, count: 0 };
    }
    if (++this.rejectionLogs.count > MAX_REJECTION_LOGS_PER_MINUTE) {
      return;
    }
    const claimed = (field: string): string =>
      firstString(payload[field]).replace(/[^\w-]/g, '').slice(0, 64);
    await this.logSafely({
      action: 'WEBHOOK_REJECTED',
      details: {
        reason,
        claimedReference: claimed('REFNO'),
        claimedTransactionId: claimed('REFNOEXT'),
      },
      ipAddress,
    });
  }

  /** The money flow must not fail because the audit trail is unavailable */
  private async logSafely(data: CreatePaymentLogData): Promise<void> {
    try {
      await this.createPaymentLog(data);
    } catch (error) {
      logger.error(`Failed to write payment log ${data.action}:`, error);
    }
  }
}

export const paymentService = new PaymentService();
