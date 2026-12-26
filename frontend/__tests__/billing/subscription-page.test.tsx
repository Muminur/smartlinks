import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SubscriptionPage from '@/app/dashboard/subscription/page';
import api, { navigation } from '@/lib/axios';
import type { Plan, Subscription } from '@/lib/api/billing';
import {
  checkout,
  makeEndedSubscription,
  makePlan,
  makeSubscription,
  ok,
  renderWithClient,
  stubResizeObserver,
  usage,
} from './fixtures';

const mockReplace = jest.fn();
const mockRouter = { replace: mockReplace, push: jest.fn() };
let mockParams = new URLSearchParams();
jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => mockParams,
}));

const proration = {
  currentPlan: 'free',
  targetPlan: 'pro',
  currency: 'USD',
  daysRemaining: 0,
  daysInCycle: 30,
  currentPlanCredit: 0,
  newPlanCost: 9,
  amountDue: 9,
  creditAmount: 0,
  totalDue: 9,
};

let subscription: Subscription;
let plans: Plan[];
let prorationFails: boolean;
let post: jest.SpyInstance;
let assign: jest.SpyInstance;

beforeEach(() => {
  stubResizeObserver();
  mockParams = new URLSearchParams('tab=plans');
  mockReplace.mockClear();
  subscription = makeSubscription('free');
  plans = [makePlan('free'), makePlan('pro'), makePlan('business')];
  prorationFails = false;
  assign = jest.spyOn(navigation, 'assign').mockImplementation(() => {});
  post = jest.spyOn(api, 'post');
  jest.spyOn(api, 'get').mockImplementation(async (url) => {
    switch (url) {
      case '/subscriptions/current':
        return ok({ subscription });
      case '/subscriptions/plans':
        return ok({ plans });
      case '/subscriptions/usage':
        return ok({ usage });
      case '/subscriptions/quota-warnings':
        return ok({ warnings: [], hasWarnings: false });
      case '/subscriptions/proration':
        if (prorationFails) throw { status: 500, message: 'No preview' };
        return ok({ proration });
      default:
        throw new Error(`Unexpected GET ${url}`);
    }
  });
});

afterEach(() => jest.restoreAllMocks());

const pay = () => screen.findByRole('button', { name: /continue to secure payment/i });

describe('upgrading', () => {
  it('goes to the hosted checkout and claims no success when payment is required', async () => {
    prorationFails = true;
    post.mockResolvedValue(ok({ requiresPayment: true, message: 'Complete the payment', ...checkout }));
    const user = userEvent.setup();
    renderWithClient(<SubscriptionPage />);

    await user.click(await screen.findByRole('button', { name: 'Upgrade to Pro' }));
    await user.click(await pay());

    await waitFor(() => expect(assign).toHaveBeenCalledWith(checkout.checkoutUrl));
    expect(post).toHaveBeenCalledWith('/subscriptions/upgrade', { targetTier: 'pro' });
    expect(screen.queryByText(/success/i)).not.toBeInTheDocument();
    // Still leaving: a second click must not start a second payment
    expect(await pay()).toBeDisabled();
  });

  it('reports success when the server says no payment is needed', async () => {
    prorationFails = true;
    post.mockResolvedValue(
      ok({ requiresPayment: false, newPlan: 'pro', message: 'Successfully upgraded to Pro' })
    );
    const user = userEvent.setup();
    const { invalidate } = renderWithClient(<SubscriptionPage />);

    await user.click(await screen.findByRole('button', { name: 'Upgrade to Pro' }));
    await user.click(await pay());

    expect(await screen.findByText('Successfully upgraded to Pro')).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
    for (const key of ['subscription', 'usage', 'quota-warnings', 'history']) {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['billing', key] });
    }
  });

  it('sends the billing details to the checkout and redirects', async () => {
    post.mockResolvedValue(ok(checkout));
    const user = userEvent.setup();
    renderWithClient(<SubscriptionPage />);

    await user.click(await screen.findByRole('button', { name: 'Upgrade to Pro' }));
    await user.type(await screen.findByLabelText('Name'), 'Ada');
    await user.selectOptions(screen.getByLabelText('Country'), 'BD');
    await user.click(await pay());

    await waitFor(() => expect(assign).toHaveBeenCalledWith(checkout.checkoutUrl));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/payments/checkout', {
      planId: 'plan-pro',
      billingDetails: { name: 'Ada', address: { country: 'BD' } },
      cancelUrl: 'http://localhost/dashboard/billing?payment=cancelled',
    });
    expect(screen.queryByText(/success/i)).not.toBeInTheDocument();
  });

  it.each(['javascript:alert(1)', 'http://example.com/pay', ''])(
    'refuses to navigate to %p',
    async (checkoutUrl) => {
      post.mockResolvedValue(ok({ ...checkout, checkoutUrl }));
      const user = userEvent.setup();
      renderWithClient(<SubscriptionPage />);

      await user.click(await screen.findByRole('button', { name: 'Upgrade to Pro' }));
      await user.click(await pay());

      expect(await screen.findByText(/address is not valid/i)).toBeInTheDocument();
      expect(assign).not.toHaveBeenCalled();
    }
  );

  it('explains that the gateway is not configured, without repeating the request', async () => {
    post.mockRejectedValue({ status: 503, code: 'GatewayNotConfiguredError', message: 'x' });
    const user = userEvent.setup();
    renderWithClient(<SubscriptionPage />);

    await user.click(await screen.findByRole('button', { name: 'Upgrade to Pro' }));
    await user.click(await pay());
    expect(
      await within(screen.getByRole('dialog')).findByText(/gateway is not configured/i)
    ).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('Payments are not available on this server')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Usage' }));
    expect(screen.getByText('5 of 50')).toBeInTheDocument();
  });

  it('says when to try again after the payment rate limit', async () => {
    post.mockRejectedValue({ status: 429, code: 'PAYMENT_LIMIT_EXCEEDED', message: 'x' });
    const user = userEvent.setup();
    renderWithClient(<SubscriptionPage />);

    await user.click(await screen.findByRole('button', { name: 'Upgrade to Pro' }));
    await user.click(await pay());

    expect(await screen.findByText(/wait 15 minutes/i)).toBeInTheDocument();
  });
});

it('schedules a downgrade and shows the message of the server', async () => {
  subscription = makeSubscription('business');
  const message = 'Your current plan ends on 2027-01-15. You can then subscribe to Pro.';
  post.mockResolvedValue(
    ok({
      success: true,
      scheduledPlan: 'pro',
      effectiveDate: subscription.endDate,
      requiresCheckout: true,
      message,
    })
  );
  const user = userEvent.setup();
  renderWithClient(<SubscriptionPage />);

  await user.click(await screen.findByRole('button', { name: 'Downgrade to Pro' }));
  await user.click(await screen.findByRole('button', { name: 'Schedule downgrade' }));

  expect(await screen.findByText(message)).toBeInTheDocument();
  expect(post).toHaveBeenCalledWith('/subscriptions/downgrade', { targetTier: 'pro' });
});

describe('auto-renew', () => {
  it('cancels only after a confirmation that says so, and follows the server', async () => {
    mockParams = new URLSearchParams('tab=settings');
    subscription = makeSubscription('pro');
    post.mockImplementation(async () => {
      subscription = { ...subscription, autoRenew: false, cancelledAt: '2026-12-24T00:00:00Z' };
      return ok({
        success: true,
        accessUntil: subscription.endDate,
        gracePeriodDays: 0,
        message: 'Cancelled. You have access until 2027-01-15.',
      });
    });
    const user = userEvent.setup();
    renderWithClient(<SubscriptionPage />);

    const toggle = await screen.findByRole('switch', { name: 'Auto-renew' });
    await user.click(toggle);
    expect(toggle).toBeChecked();
    expect(post).not.toHaveBeenCalled();
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent(/cancels your Pro subscription.*access until January 15, 2027/);

    await user.click(within(dialog).getByRole('button', { name: 'Turn off and cancel' }));

    expect(await screen.findByText(/You have access until 2027-01-15/)).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/subscriptions/cancel', { immediate: false });
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Auto-renew' })).not.toBeChecked()
    );
  });

  it('reactivates through the API', async () => {
    mockParams = new URLSearchParams('tab=settings');
    subscription = makeSubscription('pro', { autoRenew: false, cancelledAt: '2026-12-24T00:00:00Z' });
    post.mockResolvedValue(
      ok({ success: true, plan: 'pro', endDate: subscription.endDate, message: 'Reactivated now' })
    );
    const user = userEvent.setup();
    renderWithClient(<SubscriptionPage />);

    await user.click(await screen.findByRole('switch', { name: 'Auto-renew' }));
    await user.click(await screen.findByRole('button', { name: 'Reactivate subscription' }));

    expect(await screen.findByText('Reactivated now')).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/subscriptions/reactivate', {});
  });
});

describe('a paid plan that has ended', () => {
  beforeEach(() => {
    mockParams = new URLSearchParams();
    subscription = makeEndedSubscription();
  });

  it('says which plan ended, when, and which plan applies now', async () => {
    renderWithClient(<SubscriptionPage />);

    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent(
      'Your Pro plan ended on December 10, 2026. You are on the Free plan now.'
    );
    expect(screen.queryByText('Inactive')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reactivate' })).not.toBeInTheDocument();
  });

  it('leads from the notice to the plans', async () => {
    const user = userEvent.setup();
    renderWithClient(<SubscriptionPage />);

    await user.click(within(await screen.findByRole('status')).getByRole('button', { name: 'See plans' }));

    expect(screen.getByRole('tab', { name: 'Plans' })).toHaveAttribute('aria-selected', 'true');
  });

  it('calls a trial a trial', async () => {
    subscription = makeEndedSubscription(true);
    renderWithClient(<SubscriptionPage />);

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Your Pro trial ended on December 10, 2026. You are on the Free plan now.'
    );
  });

  it('says so on the settings tab as well', async () => {
    mockParams = new URLSearchParams('tab=settings');
    renderWithClient(<SubscriptionPage />);

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Your Pro plan ended on December 10, 2026. You are on the Free plan now.'
    );
  });

  it('shows no such notice for an ordinary free account or a running plan', async () => {
    subscription = makeSubscription('pro');
    renderWithClient(<SubscriptionPage />);

    expect(await screen.findByText(/Auto-renews on January 15, 2027/)).toBeInTheDocument();
    expect(screen.queryByText(/ended on/)).not.toBeInTheDocument();
  });
});

describe('degraded data', () => {
  it('handles an empty list of plans', async () => {
    plans = [];
    renderWithClient(<SubscriptionPage />);
    expect(await screen.findByText('No plans are available right now')).toBeInTheDocument();
  });

  it('renders a free plan without dates', async () => {
    mockParams = new URLSearchParams();
    subscription = makeSubscription('free', { planDetails: null });
    const { container } = renderWithClient(<SubscriptionPage />);
    expect(await screen.findByText(/No renewal date/)).toBeInTheDocument();
    expect(await screen.findByText('Unlimited')).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/NaN|Invalid Date/);
  });

  it('opens the plans for ?action=upgrade and cleans the URL', async () => {
    mockParams = new URLSearchParams('action=upgrade&tier=business');
    renderWithClient(<SubscriptionPage />);
    expect(await screen.findByText('Choose the business plan below to continue.')).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Plans' })).toHaveAttribute('aria-selected', 'true');
    expect(mockReplace).toHaveBeenCalledWith('/dashboard/subscription', { scroll: false });
  });
});
