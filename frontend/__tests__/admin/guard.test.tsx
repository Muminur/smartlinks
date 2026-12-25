import { TextEncoder } from 'util';
import { act, render, screen, waitFor } from '@testing-library/react';
import AdminLayout from '@/app/admin/layout';
import AdminOverviewPage from '@/app/admin/page';
import { api } from '@/lib/axios';
import { useAuthStore } from '@/stores/auth-store';
import type { User } from '@/types';
import { router, visit } from './helpers/navigation';
import { ok, renderPage, signIn, withQueryClient } from './helpers/render';

jest.mock('next/navigation', () => jest.requireActual('./helpers/navigation'));
jest.mock('@/lib/axios', () => {
  const api = { get: jest.fn(), post: jest.fn() };
  return { __esModule: true, api, default: api };
});

const get = api.get as jest.Mock;

const stats = {
  users: {
    total: 1500,
    active: 1490,
    banned: 10,
    newLast30Days: 25,
    byPlan: { free: 1400, pro: 80, business: 15, enterprise: 5 },
  },
  links: { total: 9000, active: 8000, flagged: 7, newLast30Days: 300 },
  clicks: { total: 120000, last30Days: 4000 },
  tickets: { open: 3, in_progress: 2, resolved: 1, closed: 0 },
};

const ui = (
  <AdminLayout>
    <AdminOverviewPage />
  </AdminLayout>
);

const expectNothingShown = () => {
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  expect(screen.queryByText(/admin/i)).not.toBeInTheDocument();
  expect(get).not.toHaveBeenCalled();
};

beforeEach(() => {
  jest.clearAllMocks();
  get.mockResolvedValue(ok(stats));
  act(() => useAuthStore.getState().logout());
  visit('/admin?x=1');
});

describe('Admin guard', () => {
  it('sends signed-out visitors to the login page with a way back', () => {
    renderPage(ui);
    expect(router.replace).toHaveBeenCalledWith(
      `/login?redirect=${encodeURIComponent('/admin?x=1')}`
    );
    expectNothingShown();
  });

  it.each(['user', undefined, 'superadmin'] as const)(
    'sends an account with the role %s to the dashboard without calling the admin API',
    role => {
      signIn(role as User['role']);
      renderPage(ui);
      expect(router.replace).toHaveBeenCalledWith('/dashboard');
      expectNothingShown();
    }
  );

  it('shows the console to admins', async () => {
    signIn('admin');
    renderPage(ui);
    expect(
      screen.getByRole('navigation', { name: 'Admin navigation' })
    ).toBeInTheDocument();
    expect(await screen.findByText('1,500')).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith('/admin/stats', expect.anything());
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('waits for the saved session instead of redirecting on the first render', async () => {
    // Loading react-dom/server needs both; jsdom has neither. Nothing is sent.
    globalThis.TextEncoder ??= TextEncoder as typeof globalThis.TextEncoder;
    globalThis.MessageChannel ??= class {
      port1 = {};
      port2 = {};
    } as unknown as typeof MessageChannel;
    const { renderToString } = await import('react-dom/server');
    signIn('admin');

    const container = document.createElement('div');
    document.body.appendChild(container);
    // The server renders neither the console nor anything that says "admin"
    container.innerHTML = renderToString(withQueryClient(ui));
    expect(container).toHaveTextContent(/^Loading\.\.\.$/);

    const hydrationError = jest.spyOn(console, 'error');
    render(withQueryClient(ui), { container, hydrate: true });
    expect(await screen.findByText('1,500')).toBeInTheDocument();
    expect(router.replace).not.toHaveBeenCalled();
    expect(hydrationError).not.toHaveBeenCalled();
    hydrationError.mockRestore();
  });

  it('closes the console when the session ends', async () => {
    signIn('admin');
    renderPage(ui);
    await screen.findByText('1,500');
    act(() => useAuthStore.getState().logout());
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith(
        expect.stringMatching(/^\/login\?redirect=/)
      )
    );
    expect(screen.queryByText('1,500')).not.toBeInTheDocument();
  });
});
