import type { ReactNode } from 'react';
import { screen, within } from '@testing-library/react';
import AdminLayout from '@/app/admin/layout';
import AdminAnalyticsPage from '@/app/admin/analytics/page';
import AdminLinksPage from '@/app/admin/links/page';
import AdminPaymentsPage from '@/app/admin/payments/page';
import AdminSettingsPage from '@/app/admin/settings/page';
import AdminTicketPage from '@/app/admin/tickets/[id]/page';
import AdminUsersPage from '@/app/admin/users/page';
import { api } from '@/lib/axios';
import { visit } from './helpers/navigation';
import {
  OWN_ID,
  makeLink,
  makeUserRow,
  ok,
  page,
  renderPage,
  signIn,
} from './helpers/render';

jest.mock('next/navigation', () => jest.requireActual('./helpers/navigation'));
jest.mock('@/lib/axios', () => {
  const api = { get: jest.fn(), post: jest.fn() };
  return { __esModule: true, api, default: api };
});

const get = api.get as jest.Mock;
const SUPPORT = ['tickets:read', 'tickets:update', 'users:read'];
const ticketId = 'f'.repeat(24);

const open = (url: string, ui: ReactNode, permissions: string[] | null) => {
  visit(url, { id: ticketId });
  signIn('admin');
  const responses: Record<string, unknown> = {
    '/admin/users': page([makeUserRow()]),
    '/admin/links': page([makeLink()]),
    '/admin/payments': page([
      {
        _id: 'e'.repeat(24),
        userId: null,
        planId: null,
        transactionId: 'T-100',
        amount: 19.99,
        currency: 'USD',
        status: 'completed',
        paymentMethod: 'credit_card',
        paymentGateway: '2checkout',
      },
    ]),
    '/admin/config': ok({
      configs: [
        {
          _id: '2',
          key: 'announcement',
          value: 'Back at 3 pm.',
          type: 'string',
          category: 'general',
          applied: true,
          defaultValue: '',
          isDefault: false,
        },
        {
          key: 'maintenance_mode',
          value: false,
          type: 'boolean',
          category: 'system',
          applied: true,
          defaultValue: false,
          isDefault: true,
        },
        {
          _id: '1',
          key: 'max_links',
          value: 5,
          type: 'number',
          category: 'limits',
          applied: false,
        },
      ],
    }),
    '/admin/backups': ok({
      backups: [
        {
          backupId: 'backup_1_a',
          description: '',
          collections: ['users'],
          size: 1,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    }),
    '/admin/analytics': ok({
      startDate: '2026-01-01T00:00:00.000Z',
      endDate: '2026-01-01T23:59:59.999Z',
      totalClicks: 0,
      newUsers: 0,
      newLinks: 0,
      clicksByDate: [],
      topLinks: [],
      topCountries: [],
      devices: [],
      referrers: [],
    }),
    [`/admin/tickets/${ticketId}`]: ok({
      ticket: {
        _id: ticketId,
        userId: null,
        subject: 'Cannot pay',
        description: 'Help',
        status: 'open',
        priority: 'medium',
        category: 'billing',
        responses: [],
      },
    }),
  };
  if (permissions) {
    responses['/admin/me'] = ok({
      id: OWN_ID,
      email: 'me@example.com',
      name: 'Me',
      isSuperAdmin: false,
      permissions,
    });
  }
  get.mockImplementation((path: string) =>
    path in responses
      ? Promise.resolve(responses[path])
      : Promise.reject({ message: 'Unavailable', status: 500 })
  );
  return renderPage(<AdminLayout>{ui}</AdminLayout>);
};

const requested = () => get.mock.calls.map(([path]) => path);
const button = (name: string | RegExp) =>
  screen.queryByRole('button', { name });

beforeEach(() => get.mockReset());

describe('Admin permissions', () => {
  it('asks for them once, before anything else', async () => {
    open('/admin/users', <AdminUsersPage />, SUPPORT);
    expect(requested()).toEqual(['/admin/me']);
    await screen.findByText('bob@example.com');
    expect(requested()).toEqual(['/admin/me', '/admin/users']);
  });

  it('leaves out pages and controls that would be refused, and says why', async () => {
    open('/admin/users', <AdminUsersPage />, SUPPORT);
    await screen.findByText('bob@example.com');
    const nav = within(
      screen.getByRole('navigation', { name: 'Admin navigation' })
    );
    expect(nav.getAllByRole('link').map(link => link.textContent)).toEqual([
      'Overview',
      'Users',
      'Analytics',
      'Tickets',
      'System Health',
    ]);
    expect(button(/^(Ban|Delete) /)).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('columnheader', { name: 'Actions' })
    ).not.toBeInTheDocument();
    expect(screen.getByText('users:ban')).toBeInTheDocument();
  });

  it('gates each control by its own permission', async () => {
    open('/admin/links', <AdminLinksPage />, ['links:read', 'links:flag']);
    expect(
      await screen.findByRole('button', { name: 'Flag promo' })
    ).toBeInTheDocument();
    expect(button('Delete promo')).not.toBeInTheDocument();
    // The owner's page needs users:read
    expect(screen.queryByRole('link', { name: 'Bob' })).not.toBeInTheDocument();
  });

  it('explains a page that needs more, without requesting its data', async () => {
    open('/admin/payments', <AdminPaymentsPage />, SUPPORT);
    expect(await screen.findByRole('alert')).toHaveTextContent('audit:read');
    expect(requested()).toEqual(['/admin/me']);
  });

  it('does not request the revenue without audit:read', async () => {
    open('/admin/analytics', <AdminAnalyticsPage />, SUPPORT);
    expect(await screen.findByText('New users')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('audit:read');
    expect(requested()).toEqual(['/admin/me', '/admin/analytics']);
  });

  it('keeps settings and backups readable but not changeable', async () => {
    open('/admin/settings', <AdminSettingsPage />, [
      'config:read',
      'backup:create',
    ]);
    expect(await screen.findByText('max_links')).toBeInTheDocument();
    expect(await screen.findByText('backup_1_a')).toBeInTheDocument();
    expect(button('Create backup')).toBeInTheDocument();
    // The settings can be read, and nothing offers to change them
    expect(screen.getByRole('switch', { name: 'Maintenance mode' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Announcement' })).toHaveValue('Back at 3 pm.');
    expect(screen.getByRole('textbox', { name: 'Announcement' })).toHaveAttribute('readonly');
    expect(button(/^(Save|Reset|Restore|Delete) /)).toBeNull();
    expect(screen.getByText('config:update')).toBeInTheDocument();
    expect(screen.getByText('backup:restore')).toBeInTheDocument();
  });

  it('offers refunds only to admins who may make them', async () => {
    const { unmount } = open('/admin/payments', <AdminPaymentsPage />, ['audit:read']);
    expect(await screen.findByText('T-100')).toBeInTheDocument();
    expect(button('Refund T-100')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('columnheader', { name: 'Actions' })
    ).not.toBeInTheDocument();
    expect(screen.getByText('payments:refund')).toBeInTheDocument();
    unmount();

    open('/admin/payments', <AdminPaymentsPage />, ['audit:read', 'payments:refund']);
    expect(
      await screen.findByRole('button', { name: 'Refund T-100' })
    ).toBeInTheDocument();
    expect(screen.queryByText('payments:refund')).not.toBeInTheDocument();
  });

  it('shows tickets without the forms when they may only be read', async () => {
    open(`/admin/tickets/${ticketId}`, <AdminTicketPage />, ['tickets:read']);
    expect(await screen.findByText('Cannot pay')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByText('tickets:update')).toBeInTheDocument();
  });

  it('offers everything when the permissions cannot be loaded', async () => {
    open('/admin/users', <AdminUsersPage />, null);
    expect(
      await screen.findByRole('button', { name: 'Delete bob@example.com' })
    ).toBeInTheDocument();
    expect(button('Ban bob@example.com')).toBeInTheDocument();
    expect(
      within(
        screen.getByRole('navigation', { name: 'Admin navigation' })
      ).getAllByRole('link')
    ).toHaveLength(9);
    expect(requested()).toEqual(['/admin/me', '/admin/users']);
  });
});
