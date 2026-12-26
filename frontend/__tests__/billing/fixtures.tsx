import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import type { Payment, Plan, Subscription, Tier, Usage } from '@/lib/api/billing';

export function makePlan(tier: Tier, overrides: Partial<Plan> = {}): Plan {
  const price = { free: 0, pro: 9, business: 29, enterprise: 99 }[tier];
  return {
    _id: `plan-${tier}`,
    id: `plan-${tier}`,
    name: tier.charAt(0).toUpperCase() + tier.slice(1),
    tier,
    price,
    currency: 'USD',
    billingCycle: 'monthly',
    isActive: true,
    displayOrder: 0,
    monthlyPrice: price,
    yearlyDiscount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    features: {
      linksLimit: tier === 'enterprise' ? -1 : 50,
      clicksLimit: 1000,
      customDomains: 0,
      analyticsRetention: 30,
      teamMembers: 1,
      customSlugs: true,
      qrCodes: true,
      passwordProtection: false,
      linkExpiration: false,
      bulkOperations: false,
      apiAccess: false,
      advancedAnalytics: false,
      whiteLabel: false,
      prioritySupport: false,
    },
    ...overrides,
  };
}

export function makeSubscription(tier: Tier, overrides: Partial<Subscription> = {}): Subscription {
  const isPaid = tier !== 'free';
  return {
    plan: tier,
    currentPlan: tier,
    planDetails: makePlan(tier),
    isActive: true,
    isTrial: false,
    trialEndsAt: null,
    autoRenew: isPaid,
    startDate: '2026-12-01T12:00:00.000Z',
    endDate: isPaid ? '2027-01-15T12:00:00.000Z' : null,
    cancelledAt: null,
    scheduledPlan: null,
    daysRemaining: isPaid ? 22 : 0,
    isExpiringSoon: false,
    endedPlan: null,
    ...overrides,
  };
}

/**
 * What the server reports once access to a paid plan is over: the free plan
 * in force, with the plan that ended beside it.
 */
export function makeEndedSubscription(wasTrial = false): Subscription {
  return makeSubscription('free', {
    startDate: '2026-12-10T12:00:00.000Z',
    endedPlan: { plan: 'pro', name: 'Pro', endedAt: '2026-12-10T12:00:00.000Z', wasTrial },
  });
}

export const usage: Usage = {
  links: { used: 5, limit: 50, percentage: 10 },
  clicks: { used: 1234, limit: -1, percentage: 0 },
  domains: { used: 0, limit: 0, percentage: Number.NaN },
  plan: 'free',
  periodStart: '2026-12-01T12:00:00.000Z',
  periodEnd: null,
  nextBillingDate: null,
  daysRemaining: 0,
};

export function makePayment(overrides: Partial<Payment> = {}): Payment {
  return {
    _id: 'pay1',
    id: 'pay1',
    userId: 'user1',
    planId: 'plan-pro',
    transactionId: 'TXN_1',
    amount: 9,
    currency: 'EUR',
    status: 'completed',
    invoiceNumber: 'INV-1',
    isSuccessful: true,
    formattedAmount: '€9.00',
    createdAt: '2026-12-20T12:00:00.000Z',
    updatedAt: '2026-12-20T12:00:00.000Z',
    ...overrides,
  };
}

export const ok = (data: unknown) => ({ data: { success: true, data } });

export const checkout = {
  checkoutUrl: 'https://secure.2checkout.com/checkout/buy?x=1',
  paymentId: 'pay2',
  transactionId: 'TXN_2',
  amount: 9,
  currency: 'USD',
  expiresAt: '2026-12-25T00:00:00.000Z',
};

/** Same mutation default as the app's QueryProvider, which would repeat a failed POST */
export function renderWithClient(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { retry: 1, retryDelay: 0, gcTime: Infinity },
    },
  });
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  return {
    ...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>),
    invalidate,
  };
}

/** Radix measures switches; jsdom has no ResizeObserver */
export function stubResizeObserver() {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

/** Fails if the document has any field that could take a card number or security code */
export function expectNoCardInputs() {
  const fields = Array.from(document.querySelectorAll('input, select, textarea'));
  for (const field of fields) {
    const id = field.getAttribute('id');
    const label = id ? (document.querySelector(`label[for="${id}"]`)?.textContent ?? '') : '';
    const text = [
      label,
      ...['id', 'name', 'placeholder', 'aria-label'].map((name) => field.getAttribute(name) ?? ''),
    ].join(' ');
    expect(text).not.toMatch(/card.?number|number on card|cvv|cvc|security code/i);
    expect(field.getAttribute('autocomplete') ?? '').not.toMatch(/^cc-/);
  }
}
