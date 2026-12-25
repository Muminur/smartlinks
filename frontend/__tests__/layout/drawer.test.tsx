/** The sidebar drawer of small screens, in the dashboard and the admin console */
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DashboardLayout from '@/app/dashboard/layout';
import { AdminShell } from '@/components/admin/AdminShell';
import api from '@/lib/axios';
import { useUIStore } from '@/stores/ui-store';
import { ok, signIn, withQueryClient } from '../admin/helpers/render';
import { navigate, visit } from '../admin/helpers/navigation';

jest.mock('next/navigation', () =>
  jest.requireActual('../admin/helpers/navigation')
);
// The frame around the sidebar that is not under test
jest.mock('@/components/layout/GlobalSearch', () => ({ GlobalSearch: () => null }));
jest.mock('@/components/layout/QuickActions', () => ({ QuickActions: () => null }));
jest.mock('@/components/layout/NotificationCenter', () => ({
  NotificationCenter: () => null,
}));
jest.mock('@/hooks/useKeyboardShortcuts', () => ({
  useKeyboardShortcuts: () => {},
  getShortcutDisplay: () => '',
}));
jest.mock('@/hooks/useCurrentUser', () => ({ useCurrentUserSync: () => {} }));

beforeEach(() => {
  signIn('admin');
  useUIStore.setState({ sidebarCollapsed: false });
  api.defaults.adapter = async config => ({
    ...ok({ permissions: ['users:read'] }),
    status: 200,
    statusText: '',
    headers: {},
    config,
  });
});

const areas = [
  {
    area: 'dashboard',
    path: '/dashboard/analytics',
    next: '/dashboard/links',
    id: 'dashboard-sidebar',
    ui: (
      <DashboardLayout>
        <button>In the page</button>
      </DashboardLayout>
    ),
  },
  {
    area: 'admin console',
    path: '/admin/users',
    next: '/admin/health',
    id: 'admin-sidebar',
    ui: (
      <AdminShell>
        <button>In the page</button>
      </AdminShell>
    ),
  },
];

describe.each(areas)('$area drawer', ({ path, next, id, ui }) => {
  async function open() {
    visit(path);
    const user = userEvent.setup();
    render(withQueryClient(ui));
    const trigger = screen.getByRole('button', { name: 'Open menu' });
    const drawer = document.getElementById(id)!;
    const content = () => trigger.closest('[inert]');
    return { user, trigger, drawer, content };
  }

  const expectClosed = (trigger: HTMLElement, drawer: HTMLElement) => {
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(drawer).toHaveClass('invisible', '-translate-x-full', 'lg:visible');
    expect(screen.queryByTestId('drawer-overlay')).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe('');
  };

  it('is closed at first and names the sidebar it controls', async () => {
    const { trigger, drawer, content } = await open();
    expect(trigger).toHaveAttribute('aria-controls', id);
    expectClosed(trigger, drawer);
    expect(content()).toBeNull();
  });

  it('opens with the focus inside, over a page that cannot scroll or be used', async () => {
    const { user, trigger, drawer, content } = await open();
    await user.click(trigger);

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(drawer).not.toHaveClass('invisible');
    expect(within(drawer).getByRole('button', { name: 'Close menu' })).toHaveFocus();
    expect(document.body.style.overflow).toBe('hidden');
    expect(content()).not.toBeNull();
  });

  it.each(['Escape', 'the close button', 'the overlay'])(
    'closes on %s and gives the focus back',
    async how => {
      const { user, trigger, drawer } = await open();
      await user.click(trigger);
      if (how === 'Escape') await user.keyboard('{Escape}');
      else if (how === 'the overlay') await user.click(screen.getByTestId('drawer-overlay'));
      else await user.click(within(drawer).getByRole('button', { name: 'Close menu' }));

      expectClosed(trigger, drawer);
      expect(trigger).toHaveFocus();
    }
  );

  it('closes when the page changes', async () => {
    const { user, trigger, drawer } = await open();
    await user.click(trigger);
    act(() => navigate(next));
    expectClosed(trigger, drawer);
  });

  it('closes on a link to the current page', async () => {
    const { user, trigger, drawer } = await open();
    await user.click(trigger);
    const nav = within(drawer).getByRole('navigation');
    await user.click(await within(nav).findByRole('link', { current: 'page' }));
    expectClosed(trigger, drawer);
  });

  it('marks exactly one item as current', async () => {
    const { drawer } = await open();
    const nav = within(drawer).getByRole('navigation');
    await within(nav).findByRole('link', { current: 'page' });
    expect(within(nav).getAllByRole('link', { current: 'page' })).toHaveLength(1);
  });

  it('keeps its labels when the desktop sidebar is collapsed', async () => {
    useUIStore.setState({ sidebarCollapsed: true });
    const { user, trigger, drawer } = await open();
    await user.click(trigger);
    const nav = within(drawer).getByRole('navigation');
    const current = await within(nav).findByRole('link', { current: 'page' });
    // Hidden from view at `lg` only: every such class carries that prefix
    const label = current.querySelector('span')!;
    expect(label).toHaveTextContent(/Analytics|Users/);
    expect(label.className).not.toMatch(/(^| )(sr-only|hidden)( |$)/);
  });
});
