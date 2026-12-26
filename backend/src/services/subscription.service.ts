import { Types } from 'mongoose';
import Domain from '../models/domain.model';
import Payment, { IPayment } from '../models/payment.model';
import Plan, { IPlan, IPlanDocument } from '../models/plan.model';
import User, { IUserDocument } from '../models/user.model';
import { emailService } from './email.service';
import {
  paymentService,
  addBillingCycle,
  calculateUnusedCredit,
  getDaysRemaining,
  roundMoney,
  CheckoutOptions,
  CheckoutSession,
  PlanTier,
  TIER_ORDER,
} from './payment.service';
import {
  DEFAULT_PLANS,
  countClicksSince,
  getAccessEnd,
  getEffectivePlan,
  getStoredLimits,
  getUsagePeriodStart,
  GRACE_PERIOD_DAYS,
  toApiLimit,
} from './planSeed.service';
import { ConflictError, NotFoundError, ValidationError } from '../utils/errorHandler';
import { logger } from '../utils/logger';

const DAY_MS = 24 * 60 * 60 * 1000;
const TRIAL_DAYS = 14;
const TRIAL_TIER: PlanTier = 'pro';
const YEARLY_DISCOUNT = 0.2;
const EXPIRING_SOON_DAYS = 7;
const RENEWAL_RETRY_DAYS = 3;
const USAGE_QUERY_TIMEOUT_MS = 5000;
/** Counting stops here, so the cost of a request does not grow with the traffic */
const MAX_COUNTED_CLICKS = 1000000;

// The limit helpers live in a module without billing dependencies; import them from there
// in services that must stay independent of the billing code
export { getEffectivePlan, getPlanLimits } from './planSeed.service';

export type WarningLevel = 'normal' | 'warning' | 'critical' | 'exceeded';
export type QuotaType = 'links' | 'clicks' | 'domains';

export interface UsageMetric {
  used: number;
  /** -1 means unlimited */
  limit: number;
  percentage: number;
}

export interface QuotaMetric extends UsageMetric {
  warningLevel: WarningLevel;
}

export interface UsageStatistics {
  links: UsageMetric;
  clicks: UsageMetric;
  domains: UsageMetric;
  plan: PlanTier;
  periodStart: Date;
  periodEnd: Date | null;
  /** Only set when the subscription renews automatically */
  nextBillingDate: Date | null;
  daysRemaining: number;
}

export interface QuotaWarning extends UsageMetric {
  type: QuotaType;
  level: Exclude<WarningLevel, 'normal'>;
  message: string;
}

/** A paid plan that the user no longer has */
export interface EndedPlan {
  plan: PlanTier;
  /** What the plan is called in this installation */
  name: string;
  /** When access to it ended; the free plan applies from then on */
  endedAt: Date;
  wasTrial: boolean;
}

export interface CurrentSubscription {
  /** The plan whose rules apply: the free plan as soon as access to a paid plan has ended */
  plan: PlanTier;
  /** Same value as `plan`, under the name the dashboard uses */
  currentPlan: PlanTier;
  planDetails: IPlanDocument | null;
  /** Always true, since `plan` is the plan in force; `endedPlan` tells about one that lapsed */
  isActive: boolean;
  isTrial: boolean;
  trialEndsAt: Date | null;
  autoRenew: boolean;
  startDate: Date;
  endDate: Date | null;
  cancelledAt: Date | null;
  scheduledPlan: PlanTier | null;
  daysRemaining: number;
  isExpiringSoon: boolean;
  /**
   * The paid plan whose access is over, for as long as the user is still stored with it:
   * the daily job moves such a user to the free plan, after which this is null
   */
  endedPlan: EndedPlan | null;
}

export interface Proration {
  currentPlan: PlanTier;
  targetPlan: PlanTier;
  currency: string;
  daysRemaining: number;
  daysInCycle: number;
  currentPlanCredit: number;
  newPlanCost: number;
  amountDue: number;
}

export interface PaymentInfo {
  transactionId: string;
  paymentMethod: IPayment['paymentMethod'];
  paymentGateway: IPayment['paymentGateway'];
}

export interface PaymentMethodInfo {
  type: IPayment['paymentMethod'];
  last4: string;
  expiryMonth: number;
  expiryYear: number;
  brand?: string;
  paymentGateway: IPayment['paymentGateway'];
}

export interface QuotaDecision {
  allowed: boolean;
  reason?: string;
}

export type UpgradeRequestResult =
  | ({ requiresPayment: true; message: string } & CheckoutSession)
  | { requiresPayment: false; newPlan: PlanTier; message: string };

const isExpired = (endDate?: Date | null): boolean =>
  Boolean(endDate && endDate.getTime() <= Date.now());

const addDays = (date: Date, days: number): Date => new Date(date.getTime() + days * DAY_MS);

/**
 * Subscription Service
 * Plan changes, trials, renewals and quotas
 *
 * State changes are single conditional updates instead of transactions, so they
 * are safe under concurrency on a standalone MongoDB as well as a replica set.
 */
class SubscriptionService {
  async getPlans(): Promise<IPlanDocument[]> {
    return Plan.getActivePlans();
  }

  /**
   * The subscription as it applies right now. A paid plan whose access has ended is
   * reported as the free plan from that moment on, with the plan that ended beside it,
   * although the user is stored with the paid plan until the daily job has run.
   */
  async getCurrentSubscription(userId: string): Promise<CurrentSubscription> {
    const user = await this.getUser(userId);
    const { type: storedTier, startDate, endDate, autoRenew } = user.plan;
    const { tier, isExpired: hasEnded } = getEffectivePlan(user);

    const [plans, state] = await Promise.all([
      Plan.find({ tier: { $in: [tier, storedTier] } }),
      storedTier !== 'free' ? paymentService.getSubscriptionState(userId) : null,
    ]);
    const planDetails = plans.find((plan) => plan.tier === tier) ?? null;
    const isTrial = state?.isTrial ?? false;

    const accessEnd = getAccessEnd(endDate, autoRenew);
    if (hasEnded && accessEnd) {
      return {
        plan: tier,
        currentPlan: tier,
        planDetails,
        isActive: true,
        isTrial: false,
        trialEndsAt: null,
        autoRenew: false,
        startDate: accessEnd,
        endDate: null,
        cancelledAt: null,
        scheduledPlan: null,
        daysRemaining: 0,
        isExpiringSoon: false,
        endedPlan: {
          plan: storedTier,
          name:
            plans.find((plan) => plan.tier === storedTier)?.name ??
            DEFAULT_PLANS.find((plan) => plan.tier === storedTier)?.name ??
            storedTier,
          endedAt: accessEnd,
          wasTrial: isTrial,
        },
      };
    }

    const daysRemaining = getDaysRemaining(endDate);
    return {
      plan: tier,
      currentPlan: tier,
      planDetails,
      isActive: true,
      isTrial,
      trialEndsAt: isTrial && endDate ? endDate : null,
      autoRenew,
      startDate,
      endDate: endDate ?? null,
      cancelledAt: state?.cancelledAt ?? null,
      scheduledPlan: state?.scheduledPlan ?? null,
      daysRemaining,
      isExpiringSoon: Boolean(tier !== 'free' && endDate) && daysRemaining <= EXPIRING_SOON_DAYS,
      endedPlan: null,
    };
  }

  /**
   * What an upgrade costs right now. An upgrade starts a new full billing period;
   * the unused part of the current one is credited. This is the amount checkout charges.
   */
  async calculateProration(userId: string, targetTier: PlanTier): Promise<Proration> {
    const user = await this.getUser(userId);
    const [currentPlan, targetPlan] = await Promise.all([
      Plan.findOne({ tier: user.plan.type }),
      this.getActivePlan(targetTier),
    ]);

    // Nothing was paid for a free plan or a trial
    const isPaid =
      user.plan.type !== 'free' && !(await paymentService.getSubscriptionState(userId)).isTrial;
    const { daysRemaining, daysInCycle, credit } = calculateUnusedCredit(
      isPaid && currentPlan ? currentPlan.price : 0,
      user.plan.startDate,
      user.plan.endDate
    );

    return {
      currentPlan: user.plan.type,
      targetPlan: targetPlan.tier,
      currency: targetPlan.currency,
      daysRemaining,
      daysInCycle,
      currentPlanCredit: credit,
      newPlanCost: targetPlan.price,
      amountDue: Math.max(0, roundMoney(targetPlan.price - credit)),
    };
  }

  /**
   * Upgrade requested by the user. Without a transaction this starts a checkout;
   * with one, the payment is verified at the gateway. Client input never upgrades
   * a plan on its own.
   */
  async requestUpgrade(
    userId: string,
    targetTier: PlanTier,
    transactionId?: string,
    options: CheckoutOptions = {}
  ): Promise<UpgradeRequestResult> {
    const plan = await this.getActivePlan(targetTier);

    if (!transactionId) {
      const session = await paymentService.createCheckoutSession(userId, String(plan._id), options);
      return {
        requiresPayment: true,
        ...session,
        message: `Complete the payment to activate the ${plan.name} plan`,
      };
    }

    const payment = await paymentService.processPayment(transactionId, userId);
    if (payment.status !== 'completed') {
      throw new ConflictError(
        payment.status === 'pending'
          ? 'The payment has not been confirmed yet. Please try again in a moment.'
          : `The payment was not successful (status: ${payment.status})`
      );
    }
    const user = await this.getUser(userId);
    if (String(payment.planId) !== String(plan._id) || user.plan.type !== targetTier) {
      throw new ValidationError(`This payment does not activate the ${plan.name} plan`);
    }
    return {
      requiresPayment: false,
      newPlan: targetTier,
      message: `Successfully upgraded to ${plan.name}`,
    };
  }

  /**
   * Apply an upgrade that has ALREADY been paid for.
   * Internal use only: `payment` must come from a verified source, never from a request.
   */
  async upgradePlan(
    userId: string,
    targetTier: PlanTier,
    payment: PaymentInfo
  ): Promise<{
    success: boolean;
    newPlan: PlanTier;
    prorationAmount: number;
    startDate: Date;
    endDate: Date;
    message: string;
  }> {
    const user = await this.getUser(userId);
    const currentTier = user.plan.type;
    if (TIER_ORDER.indexOf(targetTier) <= TIER_ORDER.indexOf(currentTier)) {
      throw new ValidationError('Cannot upgrade to same or lower tier');
    }

    const plan = await this.getActivePlan(targetTier);
    const { amountDue } = await this.calculateProration(userId, targetTier);
    const { startDate, endDate } = this.calculateBillingDates(new Date(), plan.billingCycle);

    // The unique transaction ID makes sure a payment is applied only once
    const record = await this.recordPayment(user, plan, amountDue, payment);
    const updated = await User.findOneAndUpdate(
      { _id: userId, 'plan.type': currentTier },
      { $set: this.planFields(plan, startDate, endDate, true) },
      { new: true }
    );
    if (!updated) {
      await record.markAsFailed('The subscription was changed by another request');
      throw new ConflictError('The subscription was changed by another request');
    }
    await record.markAsCompleted();

    await paymentService.createPaymentLog({
      userId,
      paymentId: String(record._id),
      action: 'SUBSCRIPTION_ACTIVATED',
      details: { tier: targetTier, previousTier: currentTier, endDate },
    });
    await this.notify(() =>
      emailService.sendSubscriptionUpgradeEmail(updated, { name: plan.name, price: plan.price })
    );

    return {
      success: true,
      newPlan: targetTier,
      prorationAmount: amountDue,
      startDate,
      endDate,
      message: `Successfully upgraded to ${plan.name}`,
    };
  }

  /**
   * Schedule a downgrade for the end of the paid period. No payment for the lower
   * plan exists at that point, so the account moves to Free; a lower paid plan can
   * be bought from there.
   */
  async downgradePlan(
    userId: string,
    targetTier: PlanTier
  ): Promise<{
    success: boolean;
    scheduledPlan: PlanTier;
    effectiveDate: Date;
    requiresCheckout: boolean;
    message: string;
  }> {
    const user = await this.getUser(userId);
    this.assertLowerTier(user.plan.type, targetTier);
    const plan = targetTier === 'free' ? null : await this.getActivePlan(targetTier);

    const effectiveDate = user.plan.endDate ?? addDays(new Date(), GRACE_PERIOD_DAYS);
    await this.stopRenewal(user, effectiveDate);
    await paymentService.createPaymentLog({
      userId,
      action: 'DOWNGRADE_SCHEDULED',
      details: { targetTier, currentTier: user.plan.type, effectiveDate },
    });
    await this.notify(() =>
      emailService.sendSubscriptionDowngradeEmail(user, targetTier, effectiveDate)
    );

    const date = effectiveDate.toISOString().slice(0, 10);
    return {
      success: true,
      scheduledPlan: targetTier,
      effectiveDate,
      requiresCheckout: plan !== null,
      message: plan
        ? `Your current plan ends on ${date}. You can then subscribe to ${plan.name}; until you do, your account will be on the Free plan.`
        : `Your plan will change to Free on ${date}.`,
    };
  }

  /**
   * Value of the unused period if the downgrade took effect now
   */
  async calculateDowngradeCredit(
    userId: string,
    targetTier: PlanTier
  ): Promise<{ daysRemaining: number; creditAmount: number }> {
    const user = await this.getUser(userId);
    this.assertLowerTier(user.plan.type, targetTier);

    const [plan, state] = await Promise.all([
      Plan.findOne({ tier: user.plan.type }),
      paymentService.getSubscriptionState(userId),
    ]);
    const { daysRemaining, credit } = calculateUnusedCredit(
      plan && !state.isTrial ? plan.price : 0,
      user.plan.startDate,
      user.plan.endDate
    );
    return { daysRemaining, creditAmount: credit };
  }

  /**
   * Cancel at the end of the paid period, or after a short grace period when
   * `immediate` is set or the plan has no end date
   */
  async cancelSubscription(
    userId: string,
    reason: string,
    immediate = false
  ): Promise<{ success: boolean; accessUntil: Date; gracePeriodDays: number; message: string }> {
    const user = await this.getUser(userId);
    if (user.plan.type === 'free') {
      throw new ValidationError('There is no paid subscription to cancel');
    }

    const currentEnd = user.plan.endDate ?? null;
    const graceEnd = addDays(new Date(), GRACE_PERIOD_DAYS);
    const usesGrace = !currentEnd || (immediate && graceEnd < currentEnd);
    const accessUntil = usesGrace ? graceEnd : currentEnd;

    const { isTrial } = await paymentService.getSubscriptionState(userId);
    await this.stopRenewal(user, accessUntil);
    await paymentService.createPaymentLog({
      userId,
      action: 'SUBSCRIPTION_CANCELLED',
      details: { reason, immediate, isTrial, accessUntil, previousEndDate: currentEnd },
    });
    await this.notify(() => emailService.sendSubscriptionCancelledEmail(user, accessUntil));

    return {
      success: true,
      accessUntil,
      gracePeriodDays: usesGrace ? GRACE_PERIOD_DAYS : 0,
      message: `Your subscription has been cancelled. You have access until ${accessUntil.toISOString().slice(0, 10)}.`,
    };
  }

  /**
   * Undo a cancellation or a scheduled downgrade before it takes effect
   */
  async reactivateSubscription(
    userId: string
  ): Promise<{ success: boolean; plan: PlanTier; endDate: Date | null; message: string }> {
    const user = await this.getUser(userId);
    if (user.plan.type === 'free') {
      throw new ValidationError('There is no subscription to reactivate');
    }
    if (user.plan.autoRenew) {
      throw new ValidationError('Your subscription is already active');
    }
    if (isExpired(user.plan.endDate)) {
      throw new ValidationError('Grace period has expired');
    }
    const state = await paymentService.getSubscriptionState(userId);
    if (state.isTrial) {
      throw new ValidationError('A trial cannot be renewed. Please upgrade to keep your plan.');
    }

    // An immediate cancellation shortened the paid period; give it back
    const previousEnd = state.cancelledAt ? state.details.previousEndDate : null;
    const endDate =
      previousEnd instanceof Date && user.plan.endDate && previousEnd > user.plan.endDate
        ? previousEnd
        : user.plan.endDate ?? null;

    await paymentService.setRecurringBilling(userId, true);
    await this.updatePlan(user, { 'plan.autoRenew': true, 'plan.endDate': endDate });
    await paymentService.createPaymentLog({
      userId,
      action: 'SUBSCRIPTION_REACTIVATED',
      details: { tier: user.plan.type, endDate },
    });

    return {
      success: true,
      plan: user.plan.type,
      endDate,
      message: 'Your subscription has been reactivated',
    };
  }

  /**
   * Start the 14-day Pro trial; once per account
   */
  async startTrial(
    userId: string,
    tier: PlanTier = TRIAL_TIER
  ): Promise<{ success: boolean; plan: PlanTier; trialEndDate: Date; message: string }> {
    if (tier !== TRIAL_TIER) {
      throw new ValidationError('A trial is only available for the Pro plan');
    }
    const user = await this.getUser(userId);
    if (user.plan.type !== 'free') {
      throw new ValidationError('Already on paid plan');
    }
    if (await paymentService.hasUsedTrial(userId)) {
      throw new ValidationError('Trial already used');
    }

    const plan = await this.getActivePlan(tier);
    const startDate = new Date();
    const trialEndDate = addDays(startDate, TRIAL_DAYS);

    // Recorded first: a failure in between must not allow a second trial
    await paymentService.createPaymentLog({
      userId,
      action: 'TRIAL_STARTED',
      details: { tier, trialEndDate },
    });
    const updated = await User.findOneAndUpdate(
      { _id: userId, 'plan.type': 'free' },
      { $set: this.planFields(plan, startDate, trialEndDate, false) },
      { new: true }
    );
    if (!updated) {
      throw new ConflictError('The subscription was changed by another request');
    }
    await this.notify(() =>
      emailService.sendTrialStartedEmail(updated, { name: plan.name }, trialEndDate)
    );

    return {
      success: true,
      plan: tier,
      trialEndDate,
      message: `Your ${TRIAL_DAYS}-day trial of ${plan.name} has started`,
    };
  }

  /**
   * Move a user whose trial or cancelled subscription is over to the free plan
   */
  async handleExpiredTrial(
    userId: string
  ): Promise<{ success: boolean; downgradedTo?: PlanTier; reason?: string }> {
    const user = await this.getUser(userId);
    const { type, endDate, autoRenew } = user.plan;
    if (type === 'free' || autoRenew || !endDate || !isExpired(endDate)) {
      return { success: false, reason: 'Subscription has not expired' };
    }
    const expired = await paymentService.expireSubscription(userId, endDate);
    return expired
      ? { success: true, downgradedTo: 'free' }
      : { success: false, reason: 'Subscription was changed by another request' };
  }

  /**
   * Extend a subscription whose renewal has ALREADY been paid for.
   * Internal use only, like upgradePlan. Gateway renewals arrive as webhooks and
   * are handled by the payment service.
   */
  async processAutoRenewal(
    userId: string,
    payment: PaymentInfo
  ): Promise<{ success: boolean; newEndDate?: Date; reason?: string }> {
    const user = await this.getUser(userId);
    if (user.plan.type === 'free') {
      return { success: false, reason: 'No paid subscription' };
    }
    if (!user.plan.autoRenew) {
      return { success: false, reason: 'Auto-renewal disabled' };
    }

    const plan = await this.getActivePlan(user.plan.type);
    const currentEnd = user.plan.endDate ?? null;
    const inGrace = currentEnd && !isExpired(addDays(currentEnd, GRACE_PERIOD_DAYS));
    const { startDate, endDate } = this.calculateBillingDates(
      inGrace ? currentEnd : new Date(),
      plan.billingCycle
    );

    const record = await this.recordPayment(user, plan, plan.price, payment);
    const updated = await User.updateOne(
      { _id: userId, 'plan.type': user.plan.type, 'plan.endDate': currentEnd },
      { $set: this.planFields(plan, startDate, endDate, true) }
    );
    if (updated.modifiedCount === 0) {
      await record.markAsFailed('The subscription was changed by another request');
      throw new ConflictError('The subscription was changed by another request');
    }
    await record.markAsCompleted();
    await paymentService.createPaymentLog({
      userId,
      paymentId: String(record._id),
      action: 'SUBSCRIPTION_ACTIVATED',
      details: { tier: plan.tier, endDate, renewal: true },
    });

    return { success: true, newEndDate: endDate };
  }

  /**
   * Record a failed renewal. Access continues during the grace period, after
   * which checkExpiredSubscriptions moves the user to the free plan.
   */
  async handleFailedRenewal(
    userId: string,
    reason: string
  ): Promise<{ success: boolean; gracePeriodDays: number; gracePeriodEnd: Date; nextRetryDate: Date }> {
    const user = await this.getUser(userId);
    const now = new Date();
    const gracePeriodEnd = addDays(user.plan.endDate ?? now, GRACE_PERIOD_DAYS);
    const nextRetryDate = addDays(now, RENEWAL_RETRY_DAYS);

    await paymentService.createPaymentLog({
      userId,
      action: 'RENEWAL_FAILED',
      details: { reason, gracePeriodEnd },
    });
    await this.notify(() => emailService.sendPaymentFailedEmail(user, reason, nextRetryDate));

    return {
      success: true,
      gracePeriodDays: getDaysRemaining(gracePeriodEnd, now),
      gracePeriodEnd,
      nextRetryDate,
    };
  }

  /**
   * Record display details of a card. The card that is charged lives at
   * 2Checkout and can only be replaced there.
   */
  async updatePaymentMethod(
    userId: string,
    method: PaymentMethodInfo
  ): Promise<{ success: boolean; message: string }> {
    // A card is valid through the last day of its expiry month
    if (new Date(method.expiryYear, method.expiryMonth, 1).getTime() <= Date.now()) {
      throw new ValidationError('Card is expired');
    }
    await this.getUser(userId);
    await paymentService.createPaymentLog({
      userId,
      action: 'PAYMENT_METHOD_UPDATED',
      details: {
        type: method.type,
        last4: method.last4,
        expiryMonth: method.expiryMonth,
        expiryYear: method.expiryYear,
        brand: method.brand,
        paymentGateway: method.paymentGateway,
      },
    });
    return { success: true, message: 'Payment method details saved' };
  }

  calculateBillingDates(
    startDate: Date,
    billingCycle: IPlan['billingCycle']
  ): { startDate: Date; endDate: Date } {
    return { startDate, endDate: addBillingCycle(startDate, billingCycle) };
  }

  /** Twelve months with the yearly discount */
  calculateYearlyPrice(monthlyPrice: number): number {
    return roundMoney(monthlyPrice * 12 * (1 - YEARLY_DISCOUNT));
  }

  async getUsageStatistics(userId: string): Promise<UsageStatistics> {
    const user = await this.getUser(userId);
    const { endDate, autoRenew } = user.plan;
    return {
      ...(await this.measureUsage(user)),
      plan: getEffectivePlan(user).tier,
      periodStart: getUsagePeriodStart(user),
      periodEnd: endDate ?? null,
      nextBillingDate: autoRenew && endDate ? endDate : null,
      daysRemaining: getDaysRemaining(endDate),
    };
  }

  async checkQuotaUsage(userId: string): Promise<Record<QuotaType, QuotaMetric>> {
    const { links, clicks, domains } = await this.measureUsage(
      await this.getUser(userId)
    );
    const withLevel = (metric: UsageMetric): QuotaMetric => ({
      ...metric,
      warningLevel: this.getWarningLevel(metric),
    });
    return { links: withLevel(links), clicks: withLevel(clicks), domains: withLevel(domains) };
  }

  async getQuotaWarnings(userId: string): Promise<QuotaWarning[]> {
    const usage = await this.checkQuotaUsage(userId);
    const types: QuotaType[] = ['links', 'clicks', 'domains'];
    return types.flatMap((type) => {
      const { warningLevel, ...metric } = usage[type];
      if (warningLevel === 'normal') {
        return [];
      }
      return [
        {
          type,
          level: warningLevel,
          ...metric,
          message:
            warningLevel === 'exceeded'
              ? `You have reached your ${type} limit (${metric.used} of ${metric.limit}).`
              : `You have used ${metric.percentage}% of your ${type} limit (${metric.used} of ${metric.limit}).`,
        },
      ];
    });
  }

  async canCreateLink(userId: string): Promise<QuotaDecision> {
    return this.decide(userId, 'links', 'Link');
  }

  async canTrackClick(userId: string): Promise<QuotaDecision> {
    return this.decide(userId, 'clicks', 'Click');
  }

  async canAddDomain(userId: string): Promise<QuotaDecision> {
    return this.decide(userId, 'domains', 'Domain');
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private async getUser(userId: string): Promise<IUserDocument> {
    const user = await User.findById(userId);
    if (!user) {
      throw new NotFoundError('User not found');
    }
    return user;
  }

  private async getActivePlan(tier: PlanTier): Promise<IPlanDocument> {
    const plan = await Plan.findByTier(tier);
    if (!plan) {
      throw new NotFoundError(`The ${tier} plan is not available`);
    }
    return plan;
  }

  private assertLowerTier(current: PlanTier, target: PlanTier): void {
    if (current === target) {
      throw new ValidationError('You are already on this plan');
    }
    if (TIER_ORDER.indexOf(target) > TIER_ORDER.indexOf(current)) {
      throw new ValidationError('Cannot downgrade to higher tier');
    }
  }

  private planFields(
    plan: IPlanDocument,
    startDate: Date,
    endDate: Date,
    autoRenew: boolean
  ): Record<string, unknown> {
    return {
      'plan.type': plan.tier,
      'plan.startDate': startDate,
      'plan.endDate': endDate,
      'plan.autoRenew': autoRenew,
      ...this.quotaFields(plan.tier),
    };
  }

  /** The limits of the tier, as a record on the user; decisions read the plan table */
  private quotaFields(tier: PlanTier): Record<string, number> {
    const { linksLimit, clicksLimit, domainsLimit } = getStoredLimits(tier);
    return {
      'quota.linksLimit': linksLimit,
      'quota.clicksLimit': clicksLimit,
      'quota.domainsLimit': domainsLimit,
    };
  }

  /** The gateway goes first: a customer must never be billed after we said "cancelled" */
  private async stopRenewal(user: IUserDocument, endDate: Date): Promise<void> {
    await paymentService.setRecurringBilling(String(user._id), false);
    await this.updatePlan(user, { 'plan.autoRenew': false, 'plan.endDate': endDate });
  }

  /** Update the plan only if it is still the one that was read */
  private async updatePlan(user: IUserDocument, fields: Record<string, unknown>): Promise<void> {
    const result = await User.updateOne(
      { _id: user._id, 'plan.type': user.plan.type, 'plan.endDate': user.plan.endDate ?? null },
      { $set: fields }
    );
    if (result.matchedCount === 0) {
      throw new ConflictError('The subscription was changed by another request');
    }
  }

  private async recordPayment(
    user: IUserDocument,
    plan: IPlanDocument,
    amount: number,
    payment: PaymentInfo
  ): Promise<InstanceType<typeof Payment>> {
    try {
      return await Payment.create({
        userId: user._id as Types.ObjectId,
        planId: plan._id,
        transactionId: payment.transactionId,
        amount,
        currency: plan.currency,
        status: 'pending',
        paymentMethod: payment.paymentMethod,
        paymentGateway: payment.paymentGateway,
        billingDetails: { name: user.name, email: user.email },
      });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        throw new ConflictError('This transaction has already been processed');
      }
      throw error;
    }
  }

  /**
   * Usage from the data itself. The number of active links is a counter that the link
   * service keeps up to date.
   */
  private async countUsage(user: IUserDocument, type: QuotaType): Promise<number> {
    if (type === 'links') {
      return user.quota.linksCreated;
    }
    // Every domain counts, verified or not: each one is reserved for its owner
    if (type === 'domains') {
      return Domain.countDocuments({ userId: user._id }).maxTimeMS(USAGE_QUERY_TIMEOUT_MS);
    }
    return countClicksSince(
      user._id as Types.ObjectId,
      getUsagePeriodStart(user),
      MAX_COUNTED_CLICKS
    );
  }

  /**
   * Usage against the limit that the server enforces: the one of the plan in force.
   * A limit of -1 means there is none.
   */
  private async measure(user: IUserDocument, type: QuotaType): Promise<UsageMetric> {
    const { limits } = getEffectivePlan(user);
    const limit = toApiLimit(
      { links: limits.linksLimit, clicks: limits.clicksLimit, domains: limits.customDomains }[type]
    );
    const used = await this.countUsage(user, type);
    return {
      used,
      limit,
      percentage:
        limit > 0 ? Math.round((used / limit) * 100) : limit === 0 && used > 0 ? 100 : 0,
    };
  }

  private async measureUsage(user: IUserDocument): Promise<Record<QuotaType, UsageMetric>> {
    const [links, clicks, domains] = await Promise.all([
      this.measure(user, 'links'),
      this.measure(user, 'clicks'),
      this.measure(user, 'domains'),
    ]);
    return { links, clicks, domains };
  }

  private getWarningLevel({ used, limit }: UsageMetric): WarningLevel {
    // "0 of 0" means the plan lacks the feature, which is not worth a warning
    if (limit < 0 || used === 0) return 'normal';
    if (used >= limit) return 'exceeded';
    const ratio = used / limit;
    if (ratio >= 0.9) return 'critical';
    return ratio >= 0.8 ? 'warning' : 'normal';
  }

  private async decide(userId: string, type: QuotaType, label: string): Promise<QuotaDecision> {
    const { used, limit } = await this.measure(await this.getUser(userId), type);
    if (limit < 0 || used < limit) {
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: `${label} quota exceeded: ${used} of ${limit} used. Please upgrade your plan.`,
    };
  }

  /** E-mails are best effort and never fail the operation */
  private async notify(send: () => Promise<void>): Promise<void> {
    try {
      await send();
    } catch (error) {
      logger.error('Failed to send subscription email:', error);
    }
  }
}

export const subscriptionService = new SubscriptionService();
