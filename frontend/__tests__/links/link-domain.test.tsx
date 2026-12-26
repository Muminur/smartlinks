/**
 * A link can be created under one of the account's verified custom domains, and
 * is then shown, copied and shared under that domain.
 */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';
import api from '@/lib/axios';
import { CreateLinkModal } from '@/components/links/CreateLinkModal';
import { LinksTable } from '@/components/links/LinksTable';
import { shortUrlOf } from '@/lib/link-url';
import * as linksApi from '@/lib/api/links';
import * as domainsApi from '@/lib/api/domains';
import * as billingApi from '@/lib/api/billing';
import type { Domain } from '@/lib/api/domains';
import type { Link } from '@/types';
import { usage } from '../billing/fixtures';

jest.mock('@/lib/api/links', () => ({
  ...jest.requireActual('@/lib/api/links'),
  getLinkPreview: jest.fn().mockResolvedValue({}),
}));

jest.mock('@/lib/api/domains', () => ({
  ...jest.requireActual('@/lib/api/domains'),
  getDomains: jest.fn(),
}));

jest.mock('@/lib/api/billing', () => ({
  ...jest.requireActual('@/lib/api/billing'),
  getUsageStats: jest.fn(),
  getPlans: jest.fn().mockResolvedValue([]),
}));

const DESTINATION = 'https://example.com/page';

const domain = (name: string) => ({ _id: `id-${name}`, domain: name, status: 'verified' }) as Domain;

const created = (overrides: Partial<Link> = {}) =>
  ({
    _id: 'l1',
    slug: 'abc',
    originalUrl: DESTINATION,
    shortUrl: 'https://go.example.com/abc',
    domain: 'go.example.com',
    isActive: true,
    clicks: 0,
    ...overrides,
  }) as Link;

function Wrapper({ children }: { children: React.ReactNode }) {
  const [client] = React.useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** What the account may use: `limit` custom domains by its plan, and these verified ones */
function account(limit: number, names: string[]) {
  jest
    .mocked(billingApi.getUsageStats)
    .mockResolvedValue({ ...usage, domains: { used: names.length, limit, percentage: 0 } });
  jest.mocked(domainsApi.getDomains).mockResolvedValue({
    data: names.map(domain),
    total: names.length,
    page: 1,
    limit: 100,
    totalPages: 1,
  });
}

function open() {
  render(<CreateLinkModal open onOpenChange={() => {}} />, { wrapper: Wrapper });
  return userEvent.setup();
}

const post = () => jest.spyOn(api, 'post');
/** The two answers to a create request: 201 for a new link, 200 for the one the account had */
const reply = (link: Link, duplicate = false) =>
  ({
    status: duplicate ? 200 : 201,
    data: {
      success: true,
      data: { link, duplicate },
      message: duplicate
        ? 'You have already shortened this address: this is your existing link'
        : 'Link shortened successfully',
    },
  }) as never;

beforeAll(() => {
  // The select measures, scrolls and captures the pointer; jsdom can do none of it
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = jest.fn();
  Element.prototype.hasPointerCapture = jest.fn().mockReturnValue(false);
  Element.prototype.releasePointerCapture = jest.fn();
});

beforeEach(() => {
  jest.spyOn(toast, 'error').mockImplementation(() => '');
  jest.spyOn(toast, 'warning').mockImplementation(() => '');
  jest.spyOn(toast, 'info').mockImplementation(() => '');
  jest.spyOn(toast, 'success').mockImplementation(() => '');
});

afterEach(() => jest.restoreAllMocks());

describe('choosing a domain for a new link', () => {
  it('offers the verified domains of the account and sends the one chosen', async () => {
    account(10, ['go.example.com', 'links.example.org']);
    const send = post().mockResolvedValue(reply(created()));
    const user = open();

    const choice = await screen.findByRole('combobox', { name: 'Domain' });
    expect(choice).toHaveTextContent('Default domain');
    expect(domainsApi.getDomains).toHaveBeenCalledWith({ status: 'verified', limit: 100 });

    await user.click(choice);
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Default domain',
      'go.example.com',
      'links.example.org',
    ]);
    await user.click(screen.getByRole('option', { name: 'go.example.com' }));
    expect(choice).toHaveTextContent('go.example.com');

    await user.type(screen.getByLabelText(/destination url/i), DESTINATION);
    await user.click(screen.getByRole('button', { name: 'Create Link' }));

    await waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        '/links/shorten',
        expect.objectContaining({ originalUrl: DESTINATION, domain: 'go.example.com' })
      )
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Link created successfully!'));
  });

  it('sends no domain for the default one', async () => {
    account(10, ['go.example.com']);
    const send = post().mockResolvedValue(reply(created({ domain: undefined, shortUrl: 'http://localhost:5000/abc' })));
    const user = open();

    await screen.findByRole('combobox', { name: 'Domain' });
    await user.type(screen.getByLabelText(/destination url/i), DESTINATION);
    await user.click(screen.getByRole('button', { name: 'Create Link' }));

    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send.mock.calls[0]![1]).not.toHaveProperty('domain');
  });

  it('explains, on a plan without custom domains, where to get them', async () => {
    // Domains verified under an earlier plan cannot be used any more
    account(0, ['go.example.com']);
    open();

    expect(
      await screen.findByText(/Custom domains are not included in your plan/)
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'See plans' })).toHaveAttribute(
      'href',
      '/dashboard/subscription?tab=plans'
    );
    expect(screen.queryByRole('combobox', { name: 'Domain' })).not.toBeInTheDocument();
  });

  it('explains, when no domain is verified yet, where to add one', async () => {
    account(-1, []);
    open();

    expect(await screen.findByText(/You have no verified custom domain yet/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Manage domains' })).toHaveAttribute(
      'href',
      '/dashboard/domains'
    );
    expect(screen.queryByRole('combobox', { name: 'Domain' })).not.toBeInTheDocument();
  });

});

describe('the answer to creating a link', () => {
  async function create(answer: never) {
    account(10, ['go.example.com']);
    post().mockResolvedValue(answer);
    const user = open();

    await user.click(await screen.findByRole('combobox', { name: 'Domain' }));
    await user.click(screen.getByRole('option', { name: 'go.example.com' }));
    await user.type(screen.getByLabelText(/destination url/i), DESTINATION);
    await user.click(screen.getByRole('button', { name: 'Create Link' }));
  }

  it('says that the link was created when the server made a new one', async () => {
    await create(reply(created()));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Link created successfully!'));
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('says that the account has the link already, and shows it, when the server returned that one', async () => {
    await create(reply(created(), true));

    await waitFor(() => expect(toast.info).toHaveBeenCalled());
    const [text, options] = jest.mocked(toast.info).mock.calls[0]!;
    expect(text).toBe('You already have a link to this address');
    expect(options?.description).toBe('https://go.example.com/abc');
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('believes the server about which of the two it was', async () => {
    // A new link on the platform domain although the dialog asked for another
    // one would not be a duplicate; only the server knows
    await create(reply(created({ domain: undefined, shortUrl: 'http://localhost:5000/abc' })));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Link created successfully!'));
    expect(toast.info).not.toHaveBeenCalled();
  });
});

describe('the address of a link', () => {
  const BASE = 'http://localhost:5000';

  it('is under its custom domain when it has one', () => {
    expect(shortUrlOf(created(), BASE)).toBe('https://go.example.com/abc');
  });

  it.each([undefined, '', 'short.link', 'localhost:5000'])(
    'is under the service when its domain is %p',
    (stored) => {
      expect(
        shortUrlOf(created({ domain: stored, shortUrl: 'http://stale.example/abc' }), BASE)
      ).toBe('http://localhost:5000/abc');
    }
  );
});

describe('the links table', () => {
  it('shows and copies a link on a custom domain under that domain', async () => {
    const user = userEvent.setup();
    const noop = () => {};
    render(
      <LinksTable
        links={[
          created(),
          created({ _id: 'l2', slug: 'def', domain: undefined, shortUrl: 'http://stale.example/def' }),
        ]}
        selectedIds={[]}
        onSelectionChange={noop}
        onEdit={noop}
        onDelete={noop}
        onViewAnalytics={noop}
        onShowQR={noop}
        onShare={noop}
        baseUrl="http://localhost:5000"
      />
    );

    expect(screen.getByText('go.example.com')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy http://localhost:5000/def' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Copy https://go.example.com/abc' }));
    expect(await navigator.clipboard.readText()).toBe('https://go.example.com/abc');
  });
});

describe('creating a link through the API', () => {
  it('passes the domain on and leaves it out when there is none', async () => {
    const send = post().mockResolvedValue(reply(created()));

    await expect(
      linksApi.createLink({ originalUrl: DESTINATION, domain: 'go.example.com' })
    ).resolves.toEqual({ link: created(), duplicate: false });
    expect(send.mock.calls[0]![1]).toMatchObject({ domain: 'go.example.com' });

    await linksApi.createLink({ originalUrl: DESTINATION });
    expect(send.mock.calls[1]![1]).not.toHaveProperty('domain', expect.anything());
  });

  it('passes on that the server returned the link the account had', async () => {
    post().mockResolvedValue(reply(created(), true));

    await expect(linksApi.createLink({ originalUrl: DESTINATION })).resolves.toEqual({
      link: created(),
      duplicate: true,
    });
  });
});
