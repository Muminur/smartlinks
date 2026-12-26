/**
 * Adding a custom domain and proving ownership: the methods on offer, what the
 * user is told to do, and how the server's refusals are shown.
 */
import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';
import api from '@/lib/axios';
import { AddDomainWizard } from '@/components/domains/AddDomainWizard';
import { VerificationStatus } from '@/components/domains/VerificationStatus';
import { PLANS_PATH } from '@/lib/plan-refusal';
import type { Domain } from '@/lib/api/domains';

const TAG = '<meta name="domain-verification" content="tinyurl-verify=abc">';

/** A domain as the server sends it */
const apiDomain = (overrides: Record<string, unknown> = {}) => ({
  _id: 'd1',
  domain: 'go.example.com',
  isVerified: false,
  isActive: false,
  sslEnabled: false,
  verificationMethod: 'meta',
  verificationToken: 'tinyurl-verify=abc',
  verificationMetaTag: TAG,
  pendingTransfer: null,
  dnsRecords: [
    { type: 'TXT', name: '_verification.go.example.com', value: 'tinyurl-verify=abc', verified: false },
    { type: 'CNAME', name: 'www.go.example.com', value: 'short.example', verified: false },
  ],
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...overrides,
});

/** The same domain as the interface holds it */
const domain = (overrides: Partial<Domain> = {}) =>
  ({ ...apiDomain(), status: 'pending', ...overrides }) as unknown as Domain;

function Wrapper({ children }: { children: React.ReactNode }) {
  const [client] = React.useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const refusal = (status: number, code: string, message: string) => ({ status, code, message });

beforeAll(() => {
  // Radix measures its controls; jsdom has no ResizeObserver
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => {
  jest.restoreAllMocks();
  jest.spyOn(toast, 'error');
  jest.spyOn(toast, 'success');
});

describe('add-domain wizard', () => {
  async function toMethods() {
    const user = userEvent.setup();
    render(<AddDomainWizard open onOpenChange={() => {}} />, { wrapper: Wrapper });
    await user.type(screen.getByLabelText('Domain Name'), 'go.example.com');
    await user.click(screen.getByRole('button', { name: /next/i }));
    await screen.findByRole('radiogroup');
    return user;
  }

  it('offers the three methods that can complete, the meta tag among them', async () => {
    await toMethods();

    const methods = screen.getAllByRole('radio');
    expect(methods).toHaveLength(3);
    methods.forEach((method) => expect(method).toBeEnabled());
    expect(screen.getByRole('radio', { name: 'Meta Tag' })).toBeInTheDocument();
    expect(screen.queryByText(/coming soon/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /email/i })).not.toBeInTheDocument();
  });

  it('adds the domain with the meta-tag method and shows the tag and where it goes', async () => {
    const post = jest
      .spyOn(api, 'post')
      .mockResolvedValue({ data: { success: true, data: { domain: apiDomain() } } } as never);
    const user = await toMethods();

    await user.click(screen.getByRole('radio', { name: 'Meta Tag' }));
    await user.click(screen.getByRole('button', { name: /add domain/i }));

    expect(await screen.findByText(TAG)).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/domains', {
      domain: 'go.example.com',
      verificationMethod: 'meta',
    });
    expect(screen.getByRole('button', { name: 'Copy meta tag' })).toBeInTheDocument();
    expect(screen.getByText(/inside the <head> of the home page of go\.example\.com/i)).toBeInTheDocument();
  });

  it('says that an unverified domain is not reserved', async () => {
    jest
      .spyOn(api, 'post')
      .mockResolvedValue({ data: { success: true, data: { domain: apiDomain() } } } as never);
    const user = await toMethods();
    await user.click(screen.getByRole('button', { name: /add domain/i }));

    expect(
      await screen.findByText(/another account can add the same name and verify it first/i)
    ).toBeInTheDocument();
  });

  it.each([
    ['CUSTOM_DOMAINS_NOT_IN_PLAN', 'Your plan does not include custom domains. Please upgrade your plan.'],
    [
      'DOMAIN_LIMIT_REACHED',
      'Your plan allows 1 custom domain and all of them are in use. Remove a domain or upgrade your plan.',
    ],
  ])('shows the refusal %s in the dialog with the way to the plans', async (code, message) => {
    jest.spyOn(api, 'post').mockRejectedValue(refusal(403, code, message));
    const user = await toMethods();
    await user.click(screen.getByRole('button', { name: /add domain/i }));

    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent(message);
    expect(within(notice).getByRole('link', { name: 'See plans' })).toHaveAttribute('href', PLANS_PATH);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    ['DOMAIN_ALREADY_ADDED', 'This domain has already been added to your account'],
    ['DOMAIN_TAKEN', 'This domain is in use by another account'],
  ])('shows the refusal %s in the dialog, without a link to the plans', async (code, message) => {
    jest.spyOn(api, 'post').mockRejectedValue(refusal(409, code, message));
    const user = await toMethods();
    await user.click(screen.getByRole('button', { name: /add domain/i }));

    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent(message);
    expect(within(notice).queryByRole('link')).not.toBeInTheDocument();
  });
});

describe('verification dialog', () => {
  function open(of: Domain) {
    // The live DNS check that the dialog starts with
    jest.spyOn(api, 'get').mockResolvedValue({
      data: { success: true, data: { domain: apiDomain(), verificationResults: [] } },
    } as never);
    render(<VerificationStatus open onOpenChange={() => {}} domain={of} />, { wrapper: Wrapper });
    return userEvent.setup();
  }

  it('shows the meta tag for a domain that is verified by meta tag', () => {
    open(domain());

    expect(screen.getByText(TAG)).toBeInTheDocument();
    expect(screen.queryByText(/dns records status/i)).not.toBeInTheDocument();
  });

  it.each([
    [
      'meta',
      'Meta tag verification failed: the home page of go.example.com does not have the tag inside its <head>.',
    ],
    ['http', 'File verification failed: the file was not found at http://go.example.com/x.'],
    ['dns', 'DNS verification failed. Please ensure DNS records are correctly configured and propagated.'],
  ] as const)('shows why the %s check failed, in the dialog', async (verificationMethod, reason) => {
    const user = open(domain({ verificationMethod }));
    jest.spyOn(api, 'post').mockRejectedValue(refusal(400, 'ValidationError', reason));

    await user.click(screen.getByRole('button', { name: /verify domain/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(reason);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('says so when another account verified the name first', async () => {
    const user = open(domain());
    jest
      .spyOn(api, 'post')
      .mockRejectedValue(refusal(409, 'DOMAIN_TAKEN', 'This domain is in use by another account'));

    await user.click(screen.getByRole('button', { name: /verify domain/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This domain is in use by another account'
    );
  });
});
