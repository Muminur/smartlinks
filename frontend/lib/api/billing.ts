import type { AxiosResponse } from 'axios';
import type { QueryClient } from '@tanstack/react-query';
import api, { navigation, type ApiError } from '../axios';
import type { ApiResponse } from '@/types';
import { currentUserKey } from './auth';
import { formatWait } from '../utils/format-wait';
import { UNLIMITED } from '../constants';

/**
 * Billing API Client
 *
 * Payments happen on 2Checkout's hosted page. Card numbers and security codes
 * must never be collected by this app or passed to any function in this file.
 */

export type Tier = 'free' | 'pro' | 'business' | 'enterprise';
export type PaidTier = Exclude<Tier, 'free'>;
export type BillingCycle = 'monthly' | 'yearly';

export const TIER_ORDER: readonly Tier[] = ['free', 'pro', 'business', 'enterprise'];

/**
 * What a plan allows, as the server enforces it. The three limits are -1 when
 * there is none.
 */
export interface PlanFeatures {
  linksLimit: number;
  clicksLimit: number;
  customDomains: number;
  /** Days of analytics history */
  analyticsRetention: number;
  teamMembers: number;
  customSlugs: boolean;
  qrCodes: boolean;
  passwordProtection: boolean;
  linkExpiration: boolean;
  bulkOperations: boolean;
  apiAccess: boolean;
  advancedAnalytics: boolean;
  whiteLabel: boolean;
  prioritySupport: boolean;
}

export interface Plan {
  _id: string;
  id: string;
  name: string;
  tier: Tier;
  price: number;
  currency: string;
  billingCycle: BillingCycle;
  isActive: boolean;
  displayOrder: number;
  monthlyPrice: number;
  yearlyDiscount: number;
  createdAt: string;
  updatedAt: string;
  features: PlanFeatures;
}

/** A paid plan or trial that the account no longer has */
export interface EndedPlan {
  plan: Tier;
  name: string;
  /** When access ended; the free plan applies from then on */
  endedAt: string;
  wasTrial: boolean;
}

export interface Subscription {
  /** The plan in force: the free plan as soon as access to a paid plan has ended */
  plan: Tier;
  currentPlan: Tier;
  planDetails: Plan | null;
  /** Always true, since `plan` is the plan in force; see `endedPlan` for one that lapsed */
  isActive: boolean;
  isTrial: boolean;
  trialEndsAt: string | null;
  autoRenew: boolean;
  startDate: string;
  endDate: string | null;
  cancelledAt: string | null;
  scheduledPlan: Tier | null;
  daysRemaining: number;
  isExpiringSoon: boolean;
  /** Set from the end of a paid plan until the server has moved the account to the free plan */
  endedPlan: EndedPlan | null;
}

export interface Metric {
  used: number;
  /** -1 means unlimited */
  limit: number;
  percentage: number;
}

export interface Usage {
  links: Metric;
  clicks: Metric;
  domains: Metric;
  plan: Tier;
  periodStart: string;
  periodEnd: string | null;
  nextBillingDate: string | null;
  daysRemaining: number;
}

export type QuotaWarning = Metric & {
  type: 'links' | 'clicks' | 'domains';
  level: 'warning' | 'critical' | 'exceeded';
  message: string;
};

export interface QuotaWarnings {
  warnings: QuotaWarning[];
  hasWarnings: boolean;
}

export interface Proration {
  currentPlan: Tier;
  targetPlan: Tier;
  currency: string;
  daysRemaining: number;
  daysInCycle: number;
  currentPlanCredit: number;
  newPlanCost: number;
  amountDue: number;
  creditAmount: number;
  totalDue: number;
}

export interface Checkout {
  checkoutUrl: string;
  paymentId: string;
  transactionId: string;
  amount: number;
  currency: string;
  expiresAt: string;
}

export type PaymentStatus = 'pending' | 'completed' | 'failed' | 'refunded' | 'cancelled';

export interface PaymentPlan {
  _id: string;
  id: string;
  name: string;
  tier: Tier;
  price: number;
  currency: string;
  billingCycle: string;
}

export interface Payment {
  _id: string;
  id: string;
  userId: string;
  planId: string | PaymentPlan;
  transactionId: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  paymentMethod?: string;
  paymentGateway?: string;
  billingDetails?: unknown;
  invoiceNumber?: string;
  invoiceUrl?: string;
  receiptUrl?: string;
  subscriptionId?: string;
  refundAmount?: number;
  refundReason?: string;
  refundedAt?: string;
  isSuccessful: boolean;
  formattedAmount: string;
  createdAt: string;
  updatedAt: string;
}

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  pages: number;
}

export interface BillingHistory {
  payments: Payment[];
  pagination: Pagination;
}

export interface BillingHistoryParams {
  page?: number;
  limit?: number;
  status?: PaymentStatus;
  startDate?: string;
  endDate?: string;
}

export interface Invoice {
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  customer: { name: string; email: string; address?: unknown };
  items: { description: string; quantity: number; unitPrice: number; total: number }[];
  subtotal: number;
  tax: number;
  total: number;
  currency: string;
  status: 'paid' | 'refunded';
  refundAmount?: number;
  transactionId: string;
}

export interface BillingDetails {
  name?: string;
  email?: string;
  address?: {
    line1?: string;
    line2?: string;
    city?: string;
    state?: string;
    postalCode?: string;
    /** ISO 3166-1 alpha-2 */
    country?: string;
  };
}

export interface CheckoutRequest {
  planId: string;
  billingDetails?: BillingDetails;
  /** Both URLs must be on this app's own origin */
  successUrl?: string;
  cancelUrl?: string;
}

export type UpgradeResult =
  | ({ requiresPayment: true; message: string } & Checkout)
  | { requiresPayment: false; newPlan: Tier; message: string };

export interface DowngradeResult {
  success: boolean;
  scheduledPlan: Tier;
  effectiveDate: string;
  requiresCheckout: boolean;
  message: string;
}

export interface CancelResult {
  success: boolean;
  accessUntil: string;
  gracePeriodDays: number;
  message: string;
}

export interface ReactivateResult {
  success: boolean;
  plan: Tier;
  endDate: string | null;
  message: string;
}

/** Details for display only; the card that is charged is stored at the gateway */
export interface PaymentMethodMeta {
  type?: 'credit_card' | 'debit_card';
  last4: string;
  expiryMonth: number;
  expiryYear: number;
  brand?: string;
}

export interface PaymentMethodResult {
  success: boolean;
  requiresGatewayUpdate: true;
  manageUrl: string;
  message: string;
}

/** Resolves to the `data` of a `{ success, data }` response */
async function unwrap<T>(request: Promise<AxiosResponse<ApiResponse<T>>>): Promise<T> {
  const { data: body } = await request;
  if (!body.success || body.data === undefined) {
    throw new Error(body.error?.message || body.message || 'Unexpected response from the server');
  }
  return body.data;
}

export async function getPlans(): Promise<Plan[]> {
  return (await unwrap(api.get<ApiResponse<{ plans: Plan[] }>>('/subscriptions/plans'))).plans;
}

export async function getCurrentSubscription(): Promise<Subscription> {
  const data = await unwrap(
    api.get<ApiResponse<{ subscription: Subscription }>>('/subscriptions/current')
  );
  return data.subscription;
}

export const getSubscription = getCurrentSubscription;

export async function getUsageStats(): Promise<Usage> {
  return (await unwrap(api.get<ApiResponse<{ usage: Usage }>>('/subscriptions/usage'))).usage;
}

export function getQuotaWarnings(): Promise<QuotaWarnings> {
  return unwrap(api.get<ApiResponse<QuotaWarnings>>('/subscriptions/quota-warnings'));
}

/** What moving to a plan costs right now */
export async function calculateProration(targetTier: PaidTier): Promise<Proration> {
  const data = await unwrap(
    api.get<ApiResponse<{ proration: Proration }>>('/subscriptions/proration', {
      params: { targetTier },
    })
  );
  return data.proration;
}

/** Without a transaction this only starts a checkout: nothing is upgraded until it is paid */
export function upgradePlan(data: {
  targetTier: PaidTier;
  transactionId?: string;
}): Promise<UpgradeResult> {
  return unwrap(api.post<ApiResponse<UpgradeResult>>('/subscriptions/upgrade', data));
}

/** Takes effect at the end of the paid period */
export function downgradePlan(targetTier: Tier): Promise<DowngradeResult> {
  return unwrap(
    api.post<ApiResponse<DowngradeResult>>('/subscriptions/downgrade', { targetTier })
  );
}

export function cancelSubscription(
  data: { reason?: string; immediate?: boolean } = {}
): Promise<CancelResult> {
  return unwrap(api.post<ApiResponse<CancelResult>>('/subscriptions/cancel', data));
}

export function reactivateSubscription(): Promise<ReactivateResult> {
  return unwrap(api.post<ApiResponse<ReactivateResult>>('/subscriptions/reactivate', {}));
}

/** Copies the allowed fields one by one so that nothing else can reach the request */
export function updatePaymentMethod({
  type,
  last4,
  expiryMonth,
  expiryYear,
  brand,
}: PaymentMethodMeta): Promise<PaymentMethodResult> {
  return unwrap(
    api.put<ApiResponse<PaymentMethodResult>>('/subscriptions/payment-method', {
      type,
      last4,
      expiryMonth,
      expiryYear,
      brand,
    })
  );
}

export function createCheckout(data: CheckoutRequest): Promise<Checkout> {
  return unwrap(api.post<ApiResponse<Checkout>>('/payments/checkout', data));
}

/** The returned payment may still be pending; the caller decides whether to ask again */
export async function verifyPayment(transactionId: string): Promise<Payment> {
  const data = await unwrap(
    api.post<ApiResponse<{ payment: Payment }>>('/payments/verify', { transactionId })
  );
  return data.payment;
}

export function getBillingHistory(params: BillingHistoryParams = {}): Promise<BillingHistory> {
  return unwrap(api.get<ApiResponse<BillingHistory>>('/payments/history', { params }));
}

export async function getInvoice(paymentId: string): Promise<Invoice> {
  const data = await unwrap(
    api.get<ApiResponse<{ invoice: Invoice }>>(
      `/payments/invoice/${encodeURIComponent(paymentId)}`
    )
  );
  return data.invoice;
}

/** Starts a checkout for a new payment that replaces a failed one */
export function retryPayment(paymentId: string): Promise<Checkout> {
  return unwrap(
    api.post<ApiResponse<Checkout>>(`/payments/${encodeURIComponent(paymentId)}/retry`, {})
  );
}

// -----------------------------------------------------------------------------
// React Query keys
// -----------------------------------------------------------------------------

export const billingKeys = {
  plans: ['billing', 'plans'] as const,
  subscription: ['billing', 'subscription'] as const,
  usage: ['billing', 'usage'] as const,
  warnings: ['billing', 'quota-warnings'] as const,
  history: ['billing', 'history'] as const,
  historyPage: (page: number) => ['billing', 'history', page] as const,
  verification: (transactionId: string) => ['billing', 'verification', transactionId] as const,
};

/** Refreshes everything a plan or payment change can affect */
export async function invalidateBilling(queryClient: QueryClient): Promise<void> {
  await Promise.all(
    [
      billingKeys.subscription,
      billingKeys.usage,
      billingKeys.warnings,
      billingKeys.history,
      // The plan shown in the header and settings comes from the user
      currentUserKey,
    ].map((queryKey) => queryClient.invalidateQueries({ queryKey }))
  );
}

// -----------------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------------

export interface BillingError {
  kind: 'gateway-unavailable' | 'rate-limited' | 'other';
  title: string;
  message: string;
}

/** Turns whatever a billing call rejected with into text for the user */
export function describeBillingError(error: unknown): BillingError {
  const { status, code, message, retryAfterSeconds } = (error ?? {}) as Partial<ApiError>;

  if (status === 503) {
    return {
      kind: 'gateway-unavailable',
      title: 'Payments are not available on this server',
      message:
        'The payment gateway is not configured, so plans cannot be bought or changed here. Everything else keeps working.',
    };
  }
  if (status === 429) {
    return {
      kind: 'rate-limited',
      title: 'Too many requests',
      message: retryAfterSeconds
        ? `You have made too many ${code === 'PAYMENT_LIMIT_EXCEEDED' ? 'payment ' : ''}requests. Please wait ${formatWait(retryAfterSeconds)}, then try again.`
        : code === 'PAYMENT_LIMIT_EXCEEDED'
          ? 'You have made too many payment requests. Please wait 15 minutes, then try again.'
          : 'You have made too many requests. Please wait a few minutes, then try again.',
    };
  }
  return {
    kind: 'other',
    title: status === 502 ? 'The payment provider could not be reached' : 'Something went wrong',
    message: message || 'An unexpected error occurred. Please try again.',
  };
}

// -----------------------------------------------------------------------------
// Redirects to the gateway
// -----------------------------------------------------------------------------

/** The URL if it is an absolute https URL, otherwise null */
export function toHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** Leaves the app for the gateway's payment page */
export function goToCheckout(checkoutUrl: unknown): void {
  const url = toHttpsUrl(checkoutUrl);
  if (!url) {
    throw new Error('The payment page address is not valid. You have not been charged.');
  }
  navigation.assign(url);
}

// -----------------------------------------------------------------------------
// Display
// -----------------------------------------------------------------------------

export function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount);
  } catch {
    // Not a valid currency code
    return `${amount} ${currency}`.trim();
  }
}

export function formatPlanPrice(plan: Pick<Plan, 'price' | 'currency' | 'billingCycle'>): string {
  if (plan.price === 0) return 'Free';
  const period = plan.billingCycle === 'yearly' ? 'year' : 'month';
  return `${formatMoney(plan.price, plan.currency)} / ${period}`;
}

/** Null for a missing or invalid date, so that callers must handle it */
export function formatBillingDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

/** A limit of the plans and usage APIs for display; they send -1 for "no limit" */
export function formatLimit(limit: number): string {
  return limit === UNLIMITED ? 'Unlimited' : limit.toLocaleString('en-US');
}

/**
 * The features a plan can really differ in, in display order. The API sends
 * more fields (team members, API access, advanced analytics, white label,
 * priority support), but the product has none of those, so they are not listed.
 */
export const FEATURE_LABELS = {
  linksLimit: 'Active links',
  clicksLimit: 'Tracked clicks per month',
  customDomains: 'Custom domains',
  analyticsRetention: 'Analytics history',
  customSlugs: 'Custom slugs',
  qrCodes: 'QR codes',
  passwordProtection: 'Password-protected links',
  linkExpiration: 'Link expiry',
  bulkOperations: 'Bulk operations',
} as const satisfies Partial<Record<keyof PlanFeatures, string>>;

export type ListedFeature = keyof typeof FEATURE_LABELS;

/** The plan's features in a fixed order, ready to display */
export function listFeatures({ billingCycle, features }: Pick<Plan, 'billingCycle' | 'features'>): {
  key: ListedFeature;
  label: string;
  value: string;
  included: boolean;
}[] {
  return (Object.keys(FEATURE_LABELS) as ListedFeature[])
    .filter((key) => features[key] !== undefined && features[key] !== null)
    .map((key) => {
      const value = features[key];
      const included = typeof value === 'number' ? value !== 0 : value;
      // Clicks are counted over the billing period
      const label =
        key === 'clicksLimit' && billingCycle === 'yearly'
          ? 'Tracked clicks per year'
          : FEATURE_LABELS[key];

      let text = included ? 'Included' : 'Not included';
      if (typeof value === 'number' && included) {
        text = key === 'analyticsRetention' ? `${formatLimit(value)} days` : formatLimit(value);
      }
      return { key, label, value: text, included };
    });
}
