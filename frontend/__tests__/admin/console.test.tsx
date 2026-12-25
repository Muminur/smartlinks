import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import AdminAnalyticsPage from '@/app/admin/analytics/page';
import AdminAuditLogsPage from '@/app/admin/audit-logs/page';
import AdminHealthPage from '@/app/admin/health/page';
import AdminLinksPage from '@/app/admin/links/page';
import AdminPaymentsPage from '@/app/admin/payments/page';
import AdminSettingsPage from '@/app/admin/settings/page';
import AdminTicketsPage from '@/app/admin/tickets/page';
import AdminTicketPage from '@/app/admin/tickets/[id]/page';
import {
  formatDateTime,
  formatMoney,
  toHttpUrl,
} from '@/components/admin/format';
import { parseConfigValue } from '@/components/admin/ConfigSection';
import { api } from '@/lib/axios';
import type {
  AuditLogEntry,
  BackupInfo,
  SystemConfigEntry,
} from '@/types/admin';
import { visit } from './helpers/navigation';
import {
  OWN_ID,
  makeLink,
  ok,
  page,
  renderPage,
  signIn,
} from './helpers/render';

jest.mock('next/navigation', () => jest.requireActual('./helpers/navigation'));
jest.mock('@/lib/axios', () => {
  const api = {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    patch: jest.fn(),
    delete: jest.fn(),
  };
  return { __esModule: true, api, default: api };
});

const mocks = api as unknown as Record<
  'get' | 'post' | 'put' | 'patch' | 'delete',
  jest.Mock
>;

// Checkboxes inside a form measure themselves, which jsdom does not support
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

/** Answers GET requests by path */
const serve = (responses: Record<string, unknown>) =>
  mocks.get.mockImplementation((url: string) =>
    url in responses
      ? Promise.resolve(responses[url])
      : Promise.reject({ message: `Unexpected request: ${url}`, status: 404 })
  );

beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset());
  signIn('admin');
});

describe('Links', () => {
  beforeEach(() => visit('/admin/links'));

  it('links to http(s) destinations only', async () => {
    const hostile = 'javascript:alert(document.cookie)';
    mocks.get.mockResolvedValue(
      page([
        makeLink(),
        makeLink({
          _id: 'd'.repeat(24),
          slug: 'evil',
          originalUrl: hostile,
          shortUrl: hostile,
        }),
      ])
    );
    renderPage(<AdminLinksPage />);

    const safe = await screen.findByRole('link', {
      name: /example\.com\/page/,
    });
    expect(safe).toHaveAttribute('href', 'https://example.com/page');
    expect(safe).toHaveAttribute('rel', 'noopener noreferrer');
    screen
      .getAllByText(hostile)
      .forEach(text => expect(text.closest('a')).toBeNull());
    screen
      .getAllByRole('link')
      .forEach(link =>
        expect(link.getAttribute('href')).toMatch(/^(https?:|\/admin\/)/)
      );
  });

  it('flags a link with a reason and a note', async () => {
    mocks.get.mockResolvedValue(page([makeLink()]));
    mocks.post.mockResolvedValue(ok({}));
    renderPage(<AdminLinksPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Flag promo' })
    );
    const dialog = within(screen.getByRole('alertdialog'));
    expect(dialog.getByRole('button', { name: 'Flag link' })).toBeDisabled();
    await userEvent.selectOptions(dialog.getByLabelText('Reason'), 'phishing');
    await userEvent.type(dialog.getByLabelText(/^Note/), 'Fake bank');
    await userEvent.click(dialog.getByRole('button', { name: 'Flag link' }));
    expect(mocks.post).toHaveBeenCalledWith(
      `/admin/links/${'c'.repeat(24)}/flag`,
      {
        reason: 'phishing',
        note: 'Fake bank',
      }
    );
  });
});

describe('Payments', () => {
  it('survives missing references and sends whole days', async () => {
    visit('/admin/payments?startDate=2026-01-01&endDate=2026-01-31');
    mocks.get.mockResolvedValue(
      page([
        {
          _id: '1',
          userId: null,
          planId: null,
          transactionId: 'T-1',
          amount: 19.9,
          currency: 'EUR',
          status: 'completed',
          paymentMethod: 'credit_card',
          paymentGateway: '2checkout',
          invoiceUrl: 'data:text/html,hi',
        },
      ])
    );
    renderPage(<AdminPaymentsPage />);
    expect(await screen.findByText('€19.90')).toBeInTheDocument();
    expect(screen.getByText('Deleted account')).toBeInTheDocument();
    expect(screen.queryByText(/NaN|Invalid Date/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(mocks.get.mock.lastCall?.[1].params).toEqual({
      page: 1,
      limit: 20,
      startDate: new Date('2026-01-01T00:00:00').toISOString(),
      endDate: new Date('2026-01-31T23:59:59.999').toISOString(),
    });
  });
});

describe('Refunds', () => {
  const payment = {
    _id: 'e'.repeat(24),
    userId: { _id: 'b'.repeat(24), name: 'Bob', email: 'bob@example.com' },
    planId: { _id: '1', name: 'Pro', tier: 'pro' },
    transactionId: 'T-100',
    amount: 19.99,
    currency: 'USD',
    status: 'completed',
    paymentMethod: 'credit_card',
    paymentGateway: '2checkout',
  };

  const openRefund = async () => {
    visit('/admin/payments');
    mocks.get.mockResolvedValue(page([payment]));
    renderPage(<AdminPaymentsPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Refund T-100' })
    );
    const dialog = within(screen.getByRole('alertdialog'));
    return {
      dialog,
      amount: dialog.getByRole('textbox', { name: 'Amount (USD)' }),
      confirm: () => dialog.getByRole('button', { name: /^Refund/ }),
      fill: async () => {
        await userEvent.type(
          dialog.getByRole('textbox', { name: 'Reason' }),
          'Duplicate'
        );
        await userEvent.type(
          dialog.getByRole('textbox', { name: /to confirm$/ }),
          'T-100'
        );
      },
    };
  };

  it('is offered for completed payments only', async () => {
    visit('/admin/payments');
    mocks.get.mockResolvedValue(
      page(
        ['pending', 'failed', 'refunded', 'cancelled', 'completed'].map(
          status => ({ ...payment, _id: status, transactionId: status, status })
        )
      )
    );
    renderPage(<AdminPaymentsPage />);
    expect(
      (await screen.findAllByRole('button', { name: /^Refund / })).map(button =>
        button.getAttribute('aria-label')
      )
    ).toEqual(['Refund completed']);
  });

  it('refunds everything by leaving the amount out', async () => {
    mocks.post.mockResolvedValue(ok({ payment }));
    const { dialog, confirm, fill } = await openRefund();
    expect(
      dialog.getByText(/moves the customer to the Free plan/)
    ).toBeVisible();
    expect(confirm()).toBeDisabled();
    await fill();
    await userEvent.click(confirm());
    expect(mocks.post).toHaveBeenCalledWith(
      `/payments/${payment._id}/refund`,
      { reason: 'Duplicate' },
      expect.anything()
    );
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    );
  });

  it('keeps a partial refund within the amount paid', async () => {
    mocks.post.mockResolvedValue(ok({ payment }));
    const { dialog, amount, confirm, fill } = await openRefund();
    await fill();
    for (const invalid of ['20', '0', '-5', '1.999', 'abc']) {
      await userEvent.clear(amount);
      await userEvent.type(amount, invalid);
      expect(confirm()).toBeDisabled();
    }
    await userEvent.clear(amount);
    await userEvent.type(amount, '5.50');
    expect(dialog.queryByText(/moves the customer/)).not.toBeInTheDocument();
    await userEvent.click(confirm());
    expect(mocks.post.mock.lastCall?.[1]).toEqual({
      reason: 'Duplicate',
      amount: 5.5,
    });
  });

  it.each([
    [409, 'A refund for this payment is already being processed', true],
    [502, 'did not confirm the refund', false],
    [500, 'The result of the refund is unknown', false],
    [503, 'Refunds are not available', true],
    [undefined, 'did not confirm the result', false],
  ] as const)(
    'explains the error %s and never repeats the request by itself',
    async (status, text, canRepeat) => {
      mocks.post.mockRejectedValue({
        message: 'A refund for this payment is already being processed',
        status,
      });
      const { dialog, confirm, fill } = await openRefund();
      await fill();
      await userEvent.click(confirm());
      expect(await dialog.findByRole('alert')).toHaveTextContent(text);
      expect(mocks.post).toHaveBeenCalledTimes(1);
      // The money may have moved: the dialog must not offer to send it again
      expect((confirm() as HTMLButtonElement).disabled).toBe(!canRepeat);
    }
  );
});

describe('Tickets', () => {
  it('sends only what was changed', async () => {
    const id = 'f'.repeat(24);
    visit(`/admin/tickets/${id}`, { id });
    serve({
      [`/admin/tickets/${id}`]: ok({
        ticket: {
          _id: id,
          userId: null,
          subject: '<img src=x onerror=alert(1)>',
          description: 'Help',
          status: 'open',
          priority: 'medium',
          category: 'billing',
          responses: [],
        },
      }),
      '/admin/users': page([]),
    });
    mocks.patch.mockResolvedValue(ok({}));
    const { container } = renderPage(<AdminTicketPage />);
    expect(
      await screen.findByText('<img src=x onerror=alert(1)>')
    ).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();

    await userEvent.selectOptions(screen.getByLabelText('Assigned to'), OWN_ID);
    await userEvent.selectOptions(
      screen.getByLabelText('Status'),
      'in_progress'
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(mocks.patch).toHaveBeenCalledWith(`/admin/tickets/${id}`, {
      status: 'in_progress',
      assignedTo: OWN_ID,
    });
  });
});

describe('Ticket list', () => {
  it('lists tickets with their filters', async () => {
    visit(`/admin/tickets?status=open&assignedTo=${OWN_ID}`);
    mocks.get.mockResolvedValue(
      page([
        {
          _id: 'f'.repeat(24),
          userId: null,
          subject: 'Cannot pay',
          description: 'Help',
          status: 'open',
          priority: 'urgent',
          category: 'billing',
        },
      ])
    );
    renderPage(<AdminTicketsPage />);
    expect(
      await screen.findByRole('link', { name: 'Cannot pay' })
    ).toHaveAttribute('href', `/admin/tickets/${'f'.repeat(24)}`);
    expect(screen.getByLabelText('Assigned to')).toHaveValue(OWN_ID);
    expect(mocks.get.mock.lastCall?.[1].params).toEqual({
      page: 1,
      limit: 20,
      status: 'open',
      assignedTo: OWN_ID,
    });
  });
});

describe('Analytics', () => {
  it('shows analytics to admins who may not see revenue', async () => {
    visit('/admin/analytics?startDate=2026-01-01&endDate=2026-01-03');
    mocks.get.mockImplementation((url: string) =>
      url === '/admin/analytics'
        ? Promise.resolve(
            ok({
              startDate: '2026-01-01T00:00:00.000Z',
              endDate: '2026-01-03T23:59:59.999Z',
              totalClicks: 4321,
              newUsers: 2,
              newLinks: 5,
              clicksByDate: [{ date: '2026-01-02', count: 4321 }],
              topLinks: [{ linkId: '1', slug: null, count: 4321 }],
              topCountries: [{ key: 'DE', count: 4321 }],
              devices: [{ key: 'mobile', count: 4321 }],
              referrers: [],
            })
          )
        : Promise.reject({
            message: 'Access denied. Required permission: audit:read',
            status: 403,
          })
    );
    renderPage(<AdminAnalyticsPage />);

    expect(await screen.findByText('Deleted link')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('audit:read');
    // Days without clicks are part of the period
    const rows = within(
      screen.getByRole('table', { name: 'Clicks per day' })
    ).getAllByRole('row');
    expect(rows.map(row => row.textContent)).toEqual([
      'DayClicks',
      'Jan 1, 20260',
      'Jan 2, 20264,321',
      'Jan 3, 20260',
    ]);
    expect(mocks.get).toHaveBeenCalledWith(
      '/admin/analytics',
      expect.objectContaining({
        params: {
          startDate: '2026-01-01T00:00:00.000Z',
          endDate: '2026-01-03T23:59:59.999Z',
        },
      })
    );
  });
});

describe('Health', () => {
  it('spells out a lost connection', async () => {
    visit('/admin/health');
    mocks.get.mockResolvedValue(
      ok({
        status: 'degraded',
        uptimeSeconds: 93600,
        nodeVersion: 'v22.0.0',
        memory: {
          rssBytes: 1048576,
          heapUsedBytes: 1024,
          heapTotalBytes: 2048,
        },
        database: { connected: true, latencyMs: 3 },
        redis: { connected: false, latencyMs: null },
        cache: {
          hits: 0,
          misses: 0,
          hitRatio: 0,
          evictions: 0,
          staleFetches: 0,
          backgroundRefreshes: 0,
          activeLocks: 0,
        },
      })
    );
    renderPage(<AdminHealthPage />);
    expect(await screen.findByText('Degraded')).toBeInTheDocument();
    expect(screen.getByText('Not connected')).toBeInTheDocument();
    expect(screen.getByText('1d 2h')).toBeInTheDocument();
    expect(screen.getByText('No requests yet')).toBeInTheDocument();
  });
});

describe('Audit log', () => {
  it('hides values that look like credentials', async () => {
    visit('/admin/audit-logs');
    const entry: AuditLogEntry = {
      _id: '1',
      event: 'CONFIG_UPDATED',
      performedBy: null,
      targetType: 'config',
      targetId: 'smtp_password',
      details: { oldValue: 'hunter1', newValue: 'hunter2' },
    };
    mocks.get.mockResolvedValue(
      page([
        entry,
        {
          ...entry,
          _id: '2',
          targetId: 'mail',
          details: { newValue: { apiKey: 'hunter3' } },
        },
      ])
    );
    renderPage(<AdminAuditLogsPage />);
    expect(await screen.findByText('smtp_password')).toBeInTheDocument();
    expect(screen.getByText(/"apiKey": "\[hidden\]"/)).toBeInTheDocument();
    expect(screen.queryByText(/hunter/)).not.toBeInTheDocument();
  });
});

describe('Settings and backups', () => {
  const config: SystemConfigEntry = {
    _id: '1',
    key: 'max_links',
    value: 5,
    type: 'number',
    category: 'limits',
  };
  const backup: BackupInfo = {
    backupId: 'backup_1767225600000_abc123',
    description: '',
    collections: ['users', 'links'],
    size: 2048,
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  beforeEach(() => {
    visit('/admin/settings');
    serve({
      '/admin/config': ok({ configs: [config] }),
      '/admin/backups': ok({ backups: [backup] }),
    });
  });

  it('explains when changing a setting needs more permissions', async () => {
    mocks.put.mockRejectedValue({
      message: 'Access denied. Required permission: config:update',
      status: 403,
    });
    renderPage(<AdminSettingsPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Change max_links' })
    );
    const value = screen.getByLabelText('New value');
    await userEvent.clear(value);
    expect(
      screen.getByRole('button', { name: 'Change setting' })
    ).toBeDisabled();
    await userEvent.type(value, '10');
    await userEvent.click(
      screen.getByRole('button', { name: 'Change setting' })
    );

    expect(mocks.put).toHaveBeenCalledWith(
      '/admin/config/max_links',
      expect.objectContaining({ value: 10, type: 'number' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('config:update');
  });

  it('says that settings are not in use yet', async () => {
    renderPage(<AdminSettingsPage />);
    expect(await screen.findByRole('note')).toHaveTextContent(
      'the server does not use them yet'
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'Change max_links' })
    );
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('has no effect on the platform');
    expect(dialog).not.toHaveTextContent('whole platform');
  });

  it('does not overwrite an existing setting when adding one', async () => {
    renderPage(<AdminSettingsPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Add setting' })
    );
    const dialog = within(screen.getByRole('alertdialog'));
    await userEvent.type(dialog.getByLabelText('Name'), 'max_links');
    await userEvent.type(dialog.getByLabelText('New value'), 'x');
    await userEvent.click(dialog.getByRole('button', { name: 'Add setting' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(
      'already exists'
    );
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it('restores a backup after typing its ID and reports a partial restore', async () => {
    mocks.post.mockResolvedValue(
      ok({
        backupId: backup.backupId,
        status: 'partial',
        collectionsRestored: ['users'],
        collectionsFailed: ['links'],
        totalDocuments: 12,
      })
    );
    renderPage(<AdminSettingsPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: `Restore ${backup.backupId}` })
    );
    const confirm = screen.getByRole('button', { name: 'Restore backup' });
    expect(confirm).toBeDisabled();
    await userEvent.type(
      screen.getByRole('textbox', { name: /to confirm$/ }),
      backup.backupId
    );
    await userEvent.click(confirm);

    expect(mocks.post).toHaveBeenCalledWith(
      `/admin/backups/${backup.backupId}/restore`,
      { collections: ['users', 'links'], dropExisting: false },
      expect.anything()
    );
    expect(
      await screen.findByText('Only part of the backup was restored')
    ).toBeInTheDocument();
    expect(screen.getByText('Failed: Links.')).toBeInTheDocument();
  });

  it('keeps one section usable when the other is refused', async () => {
    mocks.get.mockImplementation((url: string) =>
      url === '/admin/config'
        ? Promise.resolve(ok({ configs: [config] }))
        : Promise.reject({
            message: 'Access denied. Required permission: backup:create',
            status: 403,
          })
    );
    renderPage(<AdminSettingsPage />);
    expect(await screen.findByText('max_links')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('backup:create')
    );
  });
});

describe('Formatting and parsing', () => {
  it('handles absent and invalid values', () => {
    expect(formatDateTime(null)).toBe('—');
    expect(formatDateTime('nope')).toBe('—');
    expect(formatMoney(undefined, 'USD')).toBe('—');
    expect(formatMoney(5, 'X')).toBe('5 X');
  });

  it.each([
    'javascript:alert(1)',
    ' java\nscript:alert(1)',
    'data:text/html,x',
    '/x',
    '',
    null,
  ])('does not link to %j', url => expect(toHttpUrl(url)).toBeNull());

  it('parses settings strictly', () => {
    expect(parseConfigValue('', 'string')).toEqual({ ok: true, value: '' });
    expect(parseConfigValue(' ', 'number').ok).toBe(false);
    expect(parseConfigValue('1e999', 'number').ok).toBe(false);
    expect(parseConfigValue('3', 'json').ok).toBe(false);
    expect(parseConfigValue('[1]', 'json')).toEqual({ ok: true, value: [1] });
  });
});
