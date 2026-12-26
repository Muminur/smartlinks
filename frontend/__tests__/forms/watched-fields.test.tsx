/**
 * Parts of two dialogs follow what has been typed or chosen so far: the slug
 * check, the page preview and the password toggle of the create-link dialog,
 * and the verification method of the add-domain wizard.
 */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CreateLinkModal } from '@/components/links/CreateLinkModal';
import { AddDomainWizard } from '@/components/domains/AddDomainWizard';
import * as linksApi from '@/lib/api/links';
import * as domainsApi from '@/lib/api/domains';

jest.mock('@/lib/api/links', () => ({
  ...jest.requireActual('@/lib/api/links'),
  checkSlugAvailability: jest.fn(),
  getLinkPreview: jest.fn(),
}));

jest.mock('@/lib/api/domains', () => ({
  ...jest.requireActual('@/lib/api/domains'),
  addDomain: jest.fn(),
  getDomains: jest.fn().mockResolvedValue({ data: [], total: 0, page: 1, limit: 100, totalPages: 0 }),
}));

// The create-link dialog reads the plan's custom-domain allowance
jest.mock('@/lib/api/billing', () => ({
  ...jest.requireActual('@/lib/api/billing'),
  getUsageStats: jest.fn().mockResolvedValue({ domains: { used: 0, limit: 0, percentage: 0 } }),
  getPlans: jest.fn().mockResolvedValue([]),
}));

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

/** Both dialogs wait for typing to stop before they call the server */
const afterTheDelay = { timeout: 4000 };

beforeAll(() => {
  // Radix measures its controls; jsdom has no ResizeObserver
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

describe('create link dialog', () => {
  const checkSlug = jest.mocked(linksApi.checkSlugAvailability);
  const getPreview = jest.mocked(linksApi.getLinkPreview);

  beforeEach(() => {
    checkSlug.mockReset().mockResolvedValue({ available: false });
    getPreview.mockReset().mockResolvedValue({
      title: 'Example Domain',
      description: 'An example page',
      favicon: 'https://example.com/favicon.ico',
    });
  });

  function open() {
    renderWithQuery(<CreateLinkModal open onOpenChange={() => {}} />);
    return userEvent.setup();
  }

  it('checks a typed slug and says when it is taken', async () => {
    const user = open();

    await user.type(screen.getByLabelText(/custom slug/i), 'taken');

    expect(await screen.findByText('This slug is already taken', {}, afterTheDelay)).toBeVisible();
    expect(checkSlug).toHaveBeenLastCalledWith('taken');
    expect(screen.getByRole('button', { name: 'Create Link' })).toBeDisabled();
  });

  it('previews the destination and fills in an empty title', async () => {
    const user = open();

    await user.type(screen.getByLabelText(/destination url/i), 'https://example.com/page');

    await waitFor(
      () => expect(screen.getByLabelText(/title/i)).toHaveValue('Example Domain'),
      afterTheDelay
    );
    expect(getPreview).toHaveBeenLastCalledWith('https://example.com/page');
    expect(screen.getByText('An example page')).toBeVisible();

    const favicon = document.querySelector('img');
    expect(favicon).toHaveAttribute('src', 'https://example.com/favicon.ico');
    expect(favicon).toHaveAttribute('alt', '');
  });

  it('keeps a title that was typed before the preview arrived', async () => {
    const user = open();

    await user.type(screen.getByLabelText(/title/i), 'My own title');
    await user.type(screen.getByLabelText(/destination url/i), 'https://example.com/page');

    expect(await screen.findByText('Example Domain', {}, afterTheDelay)).toBeVisible();
    expect(screen.getByLabelText(/title/i)).toHaveValue('My own title');
  });

  it('offers to show the password once one is typed', async () => {
    const user = open();
    await user.click(screen.getByRole('button', { name: 'Advanced Options' }));

    const password = screen.getByLabelText(/password protection/i);
    expect(screen.queryByRole('button', { name: 'Show password' })).not.toBeInTheDocument();

    await user.type(password, 'secret');
    await user.click(screen.getByRole('button', { name: 'Show password' }));

    expect(password).toHaveAttribute('type', 'text');
    await user.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(password).toHaveAttribute('type', 'password');
  });
});

describe('add domain wizard', () => {
  it('sends the verification method that was chosen', async () => {
    const addDomain = jest
      .mocked(domainsApi.addDomain)
      .mockReset()
      .mockRejectedValue(new Error('Not now'));
    const user = userEvent.setup();
    renderWithQuery(<AddDomainWizard open onOpenChange={() => {}} />);

    await user.type(screen.getByLabelText('Domain Name'), 'links.example.com');
    await user.click(screen.getByRole('button', { name: 'Next' }));

    const dns = await screen.findByRole('radio', { name: /dns verification/i });
    const file = screen.getByRole('radio', { name: /file upload/i });
    expect(dns).toBeChecked();

    await user.click(file);
    expect(file).toBeChecked();
    expect(dns).not.toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Add Domain' }));
    await waitFor(() =>
      expect(addDomain).toHaveBeenCalledWith({
        domain: 'links.example.com',
        verificationMethod: 'http',
      })
    );
  });
});
