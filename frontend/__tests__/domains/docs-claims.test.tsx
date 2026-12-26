/**
 * The custom-domain guide says what the service really does about HTTPS and
 * about a domain that expires: one certificate, to which the operator adds each
 * customer's domain by hand, and no e-mails.
 */
import React from 'react';
import { render as renderBare, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import DomainDocsPage from '@/app/dashboard/domains/docs/page';
import * as billingApi from '@/lib/api/billing';
import { makePlan } from '../billing/fixtures';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
}));

jest.mock('@/lib/api/billing', () => ({
  ...jest.requireActual('@/lib/api/billing'),
  getPlans: jest.fn(),
}));

/** Custom domains per plan as the plans API reports them; -1 is no limit */
const plansWith = (domains: Record<billingApi.Tier, number>) =>
  (Object.keys(domains) as billingApi.Tier[]).flatMap((tier) => {
    const plan = makePlan(tier);
    const features = { ...plan.features, customDomains: domains[tier] };
    // The API lists a tier once per billing cycle
    return [
      { ...plan, features },
      { ...plan, _id: `${plan._id}-y`, id: `${plan.id}-y`, billingCycle: 'yearly' as const, features },
    ];
  });

function render(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderBare(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  jest
    .mocked(billingApi.getPlans)
    .mockResolvedValue(plansWith({ free: 0, pro: 1, business: 10, enterprise: -1 }));
});

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

/** Everything the page can say: each accordion item is opened in turn */
async function readAll(): Promise<string> {
  const user = userEvent.setup();
  const { container } = render(<DomainDocsPage />);
  let text = container.textContent ?? '';
  for (const trigger of within(container).getAllByRole('button', { expanded: false })) {
    await user.click(trigger);
    text += ` ${container.textContent}`;
  }
  return text;
}

describe('custom domain guide', () => {
  it('promises no certificate that nobody issues and no e-mail that nobody sends', async () => {
    const text = await readAll();

    for (const claim of [
      /automatically receive/i,
      /automatically (issued|provisioned)/i,
      /automatic provisioning/i,
      /auto-renew(?!al with your registrar)/i,
      /zero configuration/i,
      /no manual certificate management/i,
      /never\s+have to worry/i,
      /email notifications/i,
    ]) {
      expect(text).not.toMatch(claim);
    }
  });

  it('says that HTTPS for a custom domain is set up by the operator, on request', async () => {
    render(<DomainDocsPage />);

    const section = screen.getByRole('heading', { name: 'SSL Certificates' }).closest('div')!
      .parentElement!;
    expect(section).toHaveTextContent(
      'A certificate for your domain is not issued automatically'
    );
    expect(section).toHaveTextContent(/browsers show a certificate warning/i);
    expect(within(section).getByRole('link', { name: 'Support' })).toHaveAttribute(
      'href',
      '/dashboard/support'
    );
  });

  it('gives the custom domains of each plan as the plans API reports them', async () => {
    jest
      .mocked(billingApi.getPlans)
      .mockResolvedValue(plansWith({ free: 0, pro: 2, business: 25, enterprise: -1 }));
    const user = userEvent.setup();
    render(<DomainDocsPage />);

    await user.click(screen.getByRole('button', { name: 'Can I use multiple custom domains?' }));

    expect(
      await screen.findByText(
        /That depends on your plan \(Free: none, Pro: 2, Business: 25, Enterprise: unlimited\)\./
      )
    ).toBeVisible();
  });

  it('names no numbers of its own while the plans are not known', async () => {
    jest.mocked(billingApi.getPlans).mockRejectedValue({ status: 503, message: 'Unavailable' });
    const user = userEvent.setup();
    render(<DomainDocsPage />);

    await user.click(screen.getByRole('button', { name: 'Can I use multiple custom domains?' }));

    expect(screen.getByText(/That depends on your plan\./)).toBeVisible();
  });

  it('says that nobody is reminded when a domain registration runs out', async () => {
    const user = userEvent.setup();
    render(<DomainDocsPage />);

    await user.click(screen.getByRole('button', { name: 'What happens if my domain expires?' }));

    expect(
      screen.getByText(/does not watch your registration and sends no reminders/)
    ).toBeVisible();
  });

  it('describes the transfer that owners make themselves, not one through support', async () => {
    const user = userEvent.setup();
    render(<DomainDocsPage />);

    await user.click(
      screen.getByRole('button', { name: 'Can I transfer my domain to another user?' })
    );

    const answer = screen.getByText(/Transfer to another account/).closest('div')!;
    expect(answer).toBeVisible();
    expect(answer).toHaveTextContent(/email address of the receiving account/i);
    expect(answer).toHaveTextContent(/within 7 days/);
    expect(answer).toHaveTextContent(/the links you created on it move/i);
    expect(answer).not.toHaveTextContent(/support/i);
  });

  it('points to the certificate check on the Domains page', () => {
    render(<DomainDocsPage />);

    expect(screen.getByText(/choose .Check certificate. in the menu of the domain/i)).toBeInTheDocument();
  });

  it('names the three ways to verify a domain and says that an unverified one is not reserved', () => {
    render(<DomainDocsPage />);

    const step = screen.getByText('Verify your domain').closest('li')!;
    expect(step).toHaveTextContent(/a file or a meta tag/i);
    expect(step).toHaveTextContent(/not reserved/i);
  });
});
