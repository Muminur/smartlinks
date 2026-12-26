/**
 * When the server refuses something because of the plan, the interface shows
 * the server's message and a way to the plans, wherever links are created,
 * activated or imported.
 */
import React from 'react';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';
import api from '@/lib/axios';
import { CreateLinkModal } from '@/components/links/CreateLinkModal';
import { EditLinkModal } from '@/components/links/EditLinkModal';
import { ImportResults } from '@/components/links/ImportResults';
import { useBulkSetStatus, useToggleLinkStatus } from '@/hooks/useLinks';
import { importLinks } from '@/lib/import-links';
import { isPlanRefusal, PLANS_PATH } from '@/lib/plan-refusal';
import * as linksApi from '@/lib/api/links';
import * as domainsApi from '@/lib/api/domains';
import * as billingApi from '@/lib/api/billing';
import type { Link } from '@/types';
import { makePlan, usage } from '../billing/fixtures';

jest.mock('@/lib/api/links', () => ({
  ...jest.requireActual('@/lib/api/links'),
  createLink: jest.fn(),
  updateLink: jest.fn(),
  toggleLinkStatus: jest.fn(),
  bulkSetStatus: jest.fn(),
  getLinkPreview: jest.fn().mockResolvedValue({}),
}));

jest.mock('@/lib/api/domains', () => ({
  ...jest.requireActual('@/lib/api/domains'),
  getDomains: jest.fn(),
}));

jest.mock('@/lib/api/billing', () => ({
  ...jest.requireActual('@/lib/api/billing'),
  getUsageStats: jest.fn(),
  getPlans: jest.fn(),
}));

const PLANS = '/dashboard/subscription?tab=plans';

/** The server's own wording, from backend/src/services/link.service.ts */
const REFUSALS = [
  [
    'LINK_LIMIT_REACHED',
    'You have reached your plan limit of 50 links. Please upgrade your plan to create more links.',
  ],
  [
    'CLICK_LIMIT_REACHED',
    'Your links have reached your plan limit of 1000 tracked clicks for the current billing period, so new links cannot be created. Your existing links keep working. Please upgrade your plan or wait for the next period.',
  ],
  [
    'PASSWORD_PROTECTION_NOT_AVAILABLE',
    'Password protection is not available on your plan. Please upgrade to Pro or higher.',
  ],
  [
    'CUSTOM_DOMAIN_NOT_AVAILABLE',
    'Custom domains are not available on your plan. Please upgrade to Pro or higher.',
  ],
] as const;

const refusal = (code: string, message: string) => ({ status: 403, code, message });

const link = {
  _id: 'l1',
  slug: 'abc',
  originalUrl: 'https://example.com/page',
  shortUrl: 'http://localhost:5000/abc',
  title: 'Title',
  isActive: false,
  tags: [],
  clicks: 0,
} as unknown as Link;

function Wrapper({ children }: { children: React.ReactNode }) {
  const [client] = React.useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const plansLink = (container: HTMLElement) => within(container).getByRole('link', { name: 'See plans' });

beforeAll(() => {
  // Radix measures its controls; jsdom has no ResizeObserver
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => {
  jest.spyOn(toast, 'error').mockImplementation(() => '');
  jest.spyOn(toast, 'warning').mockImplementation(() => '');
  jest.spyOn(toast, 'success').mockImplementation(() => '');
  // A plan with custom domains, so that the dialog's only way to the plans is a refusal's
  jest
    .mocked(billingApi.getUsageStats)
    .mockResolvedValue({ ...usage, domains: { used: 0, limit: 10, percentage: 0 } });
  jest
    .mocked(domainsApi.getDomains)
    .mockResolvedValue({ data: [], total: 0, page: 1, limit: 100, totalPages: 0 });
  // The plans are not known, so the dialog holds nothing back
  jest.mocked(billingApi.getPlans).mockResolvedValue([]);
});

afterEach(() => jest.restoreAllMocks());

describe('plan refusal codes', () => {
  it('knows the codes with which the server refuses because of the plan', () => {
    for (const [code, message] of REFUSALS) expect(isPlanRefusal(refusal(code, message))).toBe(true);
    expect(isPlanRefusal({ code: 'QUOTA_EXCEEDED', message: 'Full' })).toBe(true);
    expect(isPlanRefusal({ status: 403, code: 'CUSTOM_SLUG_NOT_AVAILABLE', message: 'No' })).toBe(true);
    expect(isPlanRefusal({ status: 403, code: 'QR_NOT_AVAILABLE', message: 'No' })).toBe(true);
    expect(isPlanRefusal({ status: 403, code: 'FORBIDDEN', message: 'No' })).toBe(false);
    expect(isPlanRefusal({ status: 503, code: 'QR_DISABLED', message: 'Off' })).toBe(false);
    expect(isPlanRefusal(undefined)).toBe(false);
    expect(PLANS_PATH).toBe(PLANS);
  });
});

describe('creating a link', () => {
  async function submit() {
    const user = userEvent.setup();
    render(<CreateLinkModal open onOpenChange={() => {}} />, { wrapper: Wrapper });
    await user.type(screen.getByLabelText(/destination url/i), 'https://example.com/page');
    await user.click(screen.getByRole('button', { name: 'Create Link' }));
  }

  it.each(REFUSALS)('shows the %s refusal in the dialog, with a way to the plans', async (code, message) => {
    jest.mocked(linksApi.createLink).mockRejectedValue(refusal(code, message));

    await submit();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(plansLink(alert)).toHaveAttribute('href', PLANS);
    // The dialog is still there to change the link or to close, and says it once
    expect(screen.getByRole('button', { name: 'Create Link' })).toBeEnabled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('reports any other refusal as before, without pointing to the plans', async () => {
    jest
      .mocked(linksApi.createLink)
      .mockRejectedValue({ status: 409, code: 'ConflictError', message: 'This slug is already in use.' });

    await submit();

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    const [text, options] = jest.mocked(toast.error).mock.calls[0]!;
    expect(text).toBe('This slug is already in use.');
    expect(options?.action).toBeUndefined();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'See plans' })).not.toBeInTheDocument();
  });
});

describe('password protection in the create dialog', () => {
  const withPassword = (tier: billingApi.Tier, passwordProtection: boolean) => {
    const plan = makePlan(tier);
    return { ...plan, features: { ...plan.features, passwordProtection } };
  };
  /** As the plans API lists them: every tier once per billing cycle */
  const plans = [
    withPassword('free', false),
    withPassword('pro', true),
    { ...withPassword('pro', true), _id: 'plan-pro-y', billingCycle: 'yearly' as const },
    withPassword('business', true),
    withPassword('enterprise', true),
  ];

  async function openAdvanced(plan: billingApi.Tier) {
    jest.mocked(billingApi.getPlans).mockResolvedValue(plans);
    jest
      .mocked(billingApi.getUsageStats)
      .mockResolvedValue({ ...usage, plan, domains: { used: 0, limit: 10, percentage: 0 } });
    const user = userEvent.setup();
    render(<CreateLinkModal open onOpenChange={() => {}} />, { wrapper: Wrapper });
    await user.type(screen.getByLabelText(/destination url/i), 'https://example.com/page');
    await user.click(screen.getByRole('button', { name: 'Advanced Options' }));
    return screen.findByLabelText(/password protection/i);
  }

  it('says up front that the plan has none, names the plans that do, and takes no password', async () => {
    const field = await openAdvanced('free');

    const note = await screen.findByText(/Password protection is not included in your plan/);
    expect(note).toHaveTextContent('It comes with Pro, Business and Enterprise.');
    expect(plansLink(note)).toHaveAttribute('href', PLANS);
    expect(field).toBeDisabled();
    expect(field).toHaveAccessibleDescription(/not included in your plan/);
  });

  it('is an ordinary field on a plan that includes it', async () => {
    const field = await openAdvanced('pro');

    await waitFor(() => expect(billingApi.getPlans).toHaveBeenCalled());
    expect(field).toBeEnabled();
    expect(screen.queryByText(/not included in your plan/)).not.toBeInTheDocument();
  });

  it('holds nothing back while the plans are not known', async () => {
    jest.mocked(billingApi.getPlans).mockRejectedValue({ status: 503, message: 'Unavailable' });
    const user = userEvent.setup();
    render(<CreateLinkModal open onOpenChange={() => {}} />, { wrapper: Wrapper });
    await user.click(screen.getByRole('button', { name: 'Advanced Options' }));

    expect(await screen.findByLabelText(/password protection/i)).toBeEnabled();
    expect(screen.queryByText(/not included in your plan/)).not.toBeInTheDocument();
  });
});

describe('activating a link', () => {
  const message =
    'You have reached your plan limit of 50 links. Please upgrade your plan to add more active links.';

  it('shows the refusal in the edit dialog, with a way to the plans', async () => {
    jest.mocked(linksApi.updateLink).mockRejectedValue(refusal('LINK_LIMIT_REACHED', message));
    const user = userEvent.setup();
    render(<EditLinkModal open onOpenChange={() => {}} link={link} />, { wrapper: Wrapper });

    await user.click(screen.getByRole('checkbox', { name: 'Link is active' }));
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(plansLink(alert)).toHaveAttribute('href', PLANS);
    expect(linksApi.updateLink).toHaveBeenCalledWith('l1', expect.objectContaining({ isActive: true }));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('puts the way to the plans into the notice when one link is switched on', async () => {
    jest.mocked(linksApi.toggleLinkStatus).mockRejectedValue(refusal('LINK_LIMIT_REACHED', message));
    const { result } = renderHook(() => useToggleLinkStatus(), { wrapper: Wrapper });

    await act(() => result.current.mutateAsync({ id: 'l1' }).catch(() => {}));

    const [text, options] = jest.mocked(toast.error).mock.calls[0]!;
    expect(text).toBe(message);
    const { container } = render(<>{options?.action as React.ReactNode}</>);
    expect(plansLink(container)).toHaveAttribute('href', PLANS);
  });

  it('puts the way to the plans into the notice when some of many links could not be switched on', async () => {
    jest.mocked(linksApi.bulkSetStatus).mockResolvedValue({
      total: 2,
      succeeded: 1,
      failed: 1,
      results: [
        { linkId: 'a', success: true },
        { linkId: 'b', success: false, error: { code: 'LINK_LIMIT_REACHED', message } },
      ],
    });
    const { result } = renderHook(() => useBulkSetStatus(), { wrapper: Wrapper });

    await act(() => result.current.mutateAsync({ linkIds: ['a', 'b'], isActive: true }));

    const [text, options] = jest.mocked(toast.warning).mock.calls[0]!;
    expect(text).toBe('Activated 1 of 2 link(s). 1 failed.');
    expect(options?.description).toBe(message);
    const { container } = render(<>{options?.action as React.ReactNode}</>);
    expect(plansLink(container)).toHaveAttribute('href', PLANS);
  });

  it('adds no way to the plans when the failures have other reasons', async () => {
    jest.mocked(linksApi.bulkSetStatus).mockResolvedValue({
      total: 1,
      succeeded: 0,
      failed: 1,
      results: [{ linkId: 'a', success: false, error: { code: 'NotFoundError', message: 'Gone' } }],
    });
    const { result } = renderHook(() => useBulkSetStatus(), { wrapper: Wrapper });

    await act(() => result.current.mutateAsync({ linkIds: ['a'], isActive: true }));

    expect(jest.mocked(toast.warning).mock.calls[0]![1]?.action).toBeUndefined();
  });
});

describe('importing links', () => {
  const csv = new File(['originalUrl\nhttps://x.test/1\nhttps://x.test/2\nhttps://x.test/3'], 'links.csv');
  const quota = {
    code: 'QUOTA_EXCEEDED',
    message:
      'You have reached your plan limit of 50 links. Please upgrade your plan to create more links.',
  };

  it('shows why the import stopped, with a way to the plans', async () => {
    jest.spyOn(api, 'post').mockResolvedValue({
      headers: {},
      data: {
        data: {
          results: [
            { index: 0, success: true, shortUrl: 'http://localhost:5000/a' },
            { index: 1, success: false, error: quota },
            { index: 2, success: false, error: quota },
          ],
        },
      },
    });

    const report = await importLinks(csv);
    expect(report).toMatchObject({ created: 1, failed: 2, stopped: quota.message, stoppedByPlan: true });

    const { container } = render(<ImportResults report={report} />);
    expect(screen.getByText(`Import stopped: ${quota.message}`)).toBeInTheDocument();
    expect(plansLink(container)).toHaveAttribute('href', PLANS);
  });

  it('adds no way to the plans when the import stopped for another reason', async () => {
    jest.spyOn(api, 'post').mockRejectedValue({ status: 429, retryAfterSeconds: 30, message: 'limit' });

    const report = await importLinks(csv);
    expect(report.stoppedByPlan).toBeFalsy();

    render(<ImportResults report={report} />);
    expect(screen.getByText(/Import stopped/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'See plans' })).not.toBeInTheDocument();
  });
});
