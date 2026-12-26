import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BillingSettings } from '@/components/billing/BillingSettings';
import { PaymentForm } from '@/components/billing/PaymentForm';
import { PlanSelector } from '@/components/billing/PlanSelector';
import { UsageQuota } from '@/components/billing/UsageQuota';
import api from '@/lib/axios';
import {
  formatBillingDate,
  formatMoney,
  listFeatures,
  updatePaymentMethod,
} from '@/lib/api/billing';
import {
  expectNoCardInputs,
  makePlan,
  makeSubscription,
  ok,
  stubResizeObserver,
  usage,
} from './fixtures';

beforeEach(stubResizeObserver);
afterEach(() => jest.restoreAllMocks());

describe('UsageQuota', () => {
  it('shows the limits the API sends: -1 as unlimited, any other number as a limit', () => {
    render(
      <UsageQuota
        usage={{
          ...usage,
          plan: 'enterprise',
          links: { used: 7, limit: -1, percentage: 0 },
          clicks: { used: 1234, limit: -1, percentage: 0 },
          domains: { used: 2, limit: 5, percentage: 40 },
        }}
      />
    );

    expect(screen.getAllByText('Unlimited')).toHaveLength(2);
    expect(screen.getByText('7 used')).toBeInTheDocument();
    expect(screen.getByText('2 of 5')).toBeInTheDocument();
    expect(screen.getAllByRole('progressbar')).toHaveLength(1);
  });

  it('names the meters after what is counted', () => {
    render(<UsageQuota usage={usage} />);

    expect(screen.getByText('Active links')).toBeInTheDocument();
    expect(screen.getByText('Tracked clicks')).toBeInTheDocument();
  });

  it('renders unlimited and zero limits without a percentage', () => {
    const { container } = render(<UsageQuota usage={usage} />);
    expect(screen.getByText('1,234 used')).toBeInTheDocument();
    expect(screen.getByText('Unlimited')).toBeInTheDocument();
    expect(screen.getByText('Not included in your plan')).toBeInTheDocument();
    // Only the limited metric has a meter
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '10');
    expect(container).not.toHaveTextContent(/NaN|-1|Invalid Date/);
  });

  it('names the warning level in words', () => {
    render(
      <UsageQuota
        usage={usage}
        warnings={[
          { type: 'links', level: 'exceeded', message: 'All links used', ...usage.links },
        ]}
      />
    );
    expect(screen.getByText('Limit reached')).toBeInTheDocument();
    expect(screen.getByText('All links used')).toBeInTheDocument();
  });
});

describe('listFeatures', () => {
  const describePlan = (plan: Parameters<typeof listFeatures>[0]) =>
    listFeatures(plan).map(({ label, value }) => `${label}: ${value}`);

  it('lists what the server enforces and leaves out features the product lacks', () => {
    expect(describePlan(makePlan('pro'))).toEqual([
      'Active links: 50',
      'Tracked clicks per month: 1,000',
      'Custom domains: Not included',
      'Analytics history: 30 days',
      'Custom slugs: Included',
      'QR codes: Included',
      'Password-protected links: Not included',
      'Link expiry: Not included',
      'Bulk operations: Not included',
    ]);
  });

  it('shows -1 as unlimited and every other number as the API sent it, on any plan', () => {
    const { features } = makePlan('enterprise');
    const unlimited = { ...features, linksLimit: -1, clicksLimit: -1, customDomains: -1 };
    const numbered = { ...features, linksLimit: 5000, clicksLimit: 250000, customDomains: 3 };

    expect(describePlan(makePlan('enterprise', { features: unlimited })).slice(0, 3)).toEqual([
      'Active links: Unlimited',
      'Tracked clicks per month: Unlimited',
      'Custom domains: Unlimited',
    ]);
    expect(describePlan(makePlan('enterprise', { features: numbered })).slice(0, 3)).toEqual([
      'Active links: 5,000',
      'Tracked clicks per month: 250,000',
      'Custom domains: 3',
    ]);
  });

  it('counts clicks over the year for a plan that is billed yearly', () => {
    expect(describePlan(makePlan('pro', { billingCycle: 'yearly' }))[1]).toBe(
      'Tracked clicks per year: 1,000'
    );
  });
});

describe('PlanSelector', () => {
  it('names no feature that the product does not have', () => {
    render(
      <PlanSelector
        plans={[makePlan('free'), makePlan('pro')]}
        currentPlanTier="free"
        onSelectPlan={jest.fn()}
      />
    );

    const features = screen.getByRole('list', { name: 'Pro features' });
    expect(features).toHaveTextContent('Active links: 50');
    expect(features).not.toHaveTextContent(/team|api|advanced|white label|priority/i);
  });

  it('selects a plan with the keyboard and disables the current one', async () => {
    const onSelectPlan = jest.fn();
    const pro = makePlan('pro');
    const user = userEvent.setup();
    render(
      <PlanSelector
        plans={[makePlan('free'), pro]}
        currentPlanTier="free"
        onSelectPlan={onSelectPlan}
      />
    );
    expect(screen.getByRole('button', { name: 'Current plan' })).toBeDisabled();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Upgrade to Pro' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onSelectPlan).toHaveBeenCalledWith(pro);
  });
});

describe('PaymentForm', () => {
  it('has no field for a card and says where the payment happens', () => {
    render(<PaymentForm plan={makePlan('pro')} onSubmit={jest.fn()} onCancel={jest.fn()} />);
    expect(screen.getAllByRole('textbox')).toHaveLength(2);
    expectNoCardInputs();
    expect(screen.getByText(/You pay on 2Checkout's secure page/)).toBeInTheDocument();
  });

  it('rejects an invalid email and shows the credit', async () => {
    const onSubmit = jest.fn();
    render(
      <PaymentForm
        plan={makePlan('business')}
        proration={{ currency: 'USD', creditAmount: 4.5, totalDue: 24.5 }}
        onSubmit={onSubmit}
        onCancel={jest.fn()}
      />
    );
    expect(screen.getByText('-$4.50')).toBeInTheDocument();
    expect(screen.getByText('$24.50')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Email'), 'nope');
    await userEvent.click(screen.getByRole('button', { name: /continue to secure payment/i }));
    expect(await screen.findByText('Enter a valid email address')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe('BillingSettings', () => {
  const saved = {
    success: true,
    requiresGatewayUpdate: true,
    manageUrl: 'https://secure.2checkout.com/myaccount/',
    message: 'Change the card in your 2Checkout account.',
  };

  function renderSettings() {
    render(
      <BillingSettings
        subscription={makeSubscription('pro')}
        onUpdatePaymentMethod={updatePaymentMethod}
        onCancelSubscription={jest.fn()}
        onToggleAutoRenew={jest.fn()}
      />
    );
  }

  it('sends display details only and links to the gateway', async () => {
    const put = jest.spyOn(api, 'put').mockResolvedValue(ok(saved));
    const year = new Date().getFullYear() + 2;
    renderSettings();
    expectNoCardInputs();

    const last4 = screen.getByLabelText('Last 4 digits only');
    await userEvent.selectOptions(screen.getByLabelText('Card brand'), 'Visa');
    await userEvent.type(last4, '4242424242424242');
    expect(last4).toHaveValue('4242');
    await userEvent.selectOptions(screen.getByLabelText('Expiry month'), '12');
    await userEvent.selectOptions(screen.getByLabelText('Expiry year'), String(year));
    await userEvent.click(screen.getByRole('button', { name: 'Save card details' }));

    const link = await screen.findByRole('link', { name: /change the card at 2checkout/i });
    expect(link).toHaveAttribute('href', saved.manageUrl);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText(saved.message)).toBeInTheDocument();
    expect(put).toHaveBeenCalledWith('/subscriptions/payment-method', {
      type: undefined,
      brand: 'Visa',
      last4: '4242',
      expiryMonth: 12,
      expiryYear: year,
    });
  });

  it('validates before sending', async () => {
    const put = jest.spyOn(api, 'put');
    renderSettings();
    await userEvent.type(screen.getByLabelText('Last 4 digits only'), '12a');
    await userEvent.click(screen.getByRole('button', { name: 'Save card details' }));
    expect(await screen.findByText('Enter exactly the last 4 digits')).toBeInTheDocument();
    expect(screen.getByText('Choose a card brand')).toBeInTheDocument();
    expect(screen.getByText('Choose a month')).toBeInTheDocument();
    expect(put).not.toHaveBeenCalled();
  });

  it('never forwards extra card fields', async () => {
    const put = jest.spyOn(api, 'put').mockResolvedValue(ok(saved));
    const input = {
      last4: '4242',
      expiryMonth: 1,
      expiryYear: 2030,
      cardNumber: '4242424242424242',
      cvv: '123',
    };
    await updatePaymentMethod(input);
    const body = put.mock.calls[0]?.[1];
    expect(body).not.toHaveProperty('cardNumber');
    expect(body).not.toHaveProperty('cvv');
  });
});

it('formats money and dates defensively', () => {
  expect(formatMoney(1234.5, 'EUR')).toBe('€1,234.50');
  expect(formatMoney(500, 'JPY')).toBe('¥500');
  expect(formatMoney(5, '??')).toBe('5 ??');
  expect(formatBillingDate(null)).toBeNull();
  expect(formatBillingDate('garbage')).toBeNull();
});
