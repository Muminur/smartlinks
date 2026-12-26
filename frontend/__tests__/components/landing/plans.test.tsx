import { render, screen, within } from '@testing-library/react';
import { Pricing } from '@/components/landing/Pricing';
import { PLANS } from '@/lib/constants';
import { stubBrowserApis } from './browser';

beforeAll(stubBrowserApis);

/** The server's rules: backend/src/services/planSeed.service.ts. -1 is unlimited. */
const SERVER_RULES = {
  FREE: { price: 0, links: 50, clicks: 1000, domains: 0, historyDays: 30, passwords: false },
  PRO: { price: 9, links: 1000, clicks: 50000, domains: 1, historyDays: 90, passwords: true },
  BUSINESS: {
    price: 29,
    links: 10000,
    clicks: 500000,
    domains: 10,
    historyDays: 365,
    passwords: true,
  },
  ENTERPRISE: { price: 99, links: -1, clicks: -1, domains: -1, historyDays: 730, passwords: true },
} as const;

describe('PLANS', () => {
  it.each(Object.entries(SERVER_RULES))('gives %s what the server gives', (key, rules) => {
    const plan = PLANS[key as keyof typeof PLANS];
    expect(plan.price).toBe(rules.price);
    expect(plan.features).toEqual({
      maxLinks: rules.links,
      maxClicksPerMonth: rules.clicks,
      customDomains: rules.domains,
      analyticsHistoryDays: rules.historyDays,
      qrCodes: true,
      customSlug: true,
      linkExpiration: true,
      passwordProtection: rules.passwords,
    });
  });
});

describe('Pricing', () => {
  const included = ['QR codes', 'Custom slugs and link expiry'];
  const rows = (plan: string) =>
    within(screen.getByRole('list', { name: `${plan} plan` }))
      .getAllByRole('listitem')
      .map((item) => item.textContent);

  beforeEach(() => {
    render(<Pricing />);
  });

  it('shows the price of every plan', () => {
    const prices = screen
      .getAllByRole('heading', { level: 3 })
      .map((heading) => `${heading.textContent} ${heading.nextElementSibling?.textContent}`);

    expect(prices).toEqual([
      'Free $0/month',
      'Pro $9/month',
      'Business $29/month',
      'Enterprise $99/month',
    ]);
  });

  it('lists exactly what each plan includes', () => {
    expect(rows('Free')).toEqual([
      '50 active links',
      '1,000 tracked clicks per month',
      'No custom domains',
      '30 days of analytics history',
      ...included,
      'Not included: Password-protected links',
    ]);
    expect(rows('Pro')).toEqual([
      '1,000 active links',
      '50,000 tracked clicks per month',
      '1 custom domain',
      '90 days of analytics history',
      ...included,
      'Password-protected links',
    ]);
    expect(rows('Business')).toEqual([
      '10,000 active links',
      '500,000 tracked clicks per month',
      '10 custom domains',
      '365 days of analytics history',
      ...included,
      'Password-protected links',
    ]);
    expect(rows('Enterprise')).toEqual([
      'Unlimited active links',
      'Unlimited tracked clicks per month',
      'Unlimited custom domains',
      '730 days of analytics history',
      ...included,
      'Password-protected links',
    ]);
  });

  it('explains the click limit and promises nothing else', () => {
    const section = screen.getByRole('region', { name: /pricing/i });

    expect(section).toHaveTextContent(/counted across all of your links/i);
    expect(section).toHaveTextContent(/existing links keep redirecting/i);
    expect(section).not.toHaveTextContent(
      /team|api|clicks per link|basic|advanced|trial|most popular|hidden fees/i
    );
  });

  it('sends every plan to sign-up', () => {
    const links = within(screen.getByRole('region', { name: /pricing/i })).getAllByRole('link');

    expect(links.map((link) => link.textContent)).toEqual([
      'Get Started Free',
      'Get Started',
      'Get Started',
      'Get Started',
    ]);
    links.forEach((link) => expect(link).toHaveAttribute('href', '/register'));
  });
});
