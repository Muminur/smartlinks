/**
 * A full page load inside the dashboard must not sign anyone out. React
 * hydrates with the store's initial (signed-out) state before it reads the
 * persisted session, so these tests go through real server render + hydration.
 */
import React, { act } from 'react';
import { TextDecoder, TextEncoder } from 'util';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import DashboardLayout from '@/app/dashboard/layout';
import { useAuthStore } from '@/stores/auth-store';

const router = { push: jest.fn(), replace: jest.fn() };

jest.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/dashboard/links',
}));
// The frame around the guard is not under test
jest.mock('@/components/layout/Sidebar', () => ({ Sidebar: () => null }));
jest.mock('@/components/layout/Header', () => ({ Header: () => null }));
jest.mock('@/components/layout/GlobalSearch', () => ({ GlobalSearch: () => null }));
jest.mock('@/components/layout/QuickActions', () => ({ QuickActions: () => null }));
jest.mock('@/hooks/useKeyboardShortcuts', () => ({ useKeyboardShortcuts: () => {} }));
jest.mock('@/hooks/useCurrentUser', () => ({ useCurrentUserSync: () => {} }));

Object.assign(global, { TextEncoder, TextDecoder });

const signedIn = () => {
  useAuthStore.getState().setUser({
    id: '1',
    email: 'sam@example.com',
    name: 'Sam',
  } as never);
  useAuthStore.getState().setToken('token');
};

const layout = (
  <QueryClientProvider client={new QueryClient()}>
    <DashboardLayout>
      <p>Private page</p>
    </DashboardLayout>
  </QueryClientProvider>
);

/** Server render, then hydrate in the browser, as a full page load does */
async function loadPage() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { renderToString } = require('react-dom/server.node') as typeof import('react-dom/server');
  const container = document.body.appendChild(document.createElement('div'));
  container.innerHTML = renderToString(layout);
  expect(container).not.toHaveTextContent('Private page');
  await act(async () => {
    render(layout, { container, hydrate: true });
  });
}

beforeEach(() => {
  router.push.mockReset();
  localStorage.clear();
  useAuthStore.getState().logout();
});

afterEach(() => {
  jest.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('dashboard guard', () => {
  it('keeps a signed-in user on the page through hydration', async () => {
    signedIn();
    await loadPage();

    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByText('Private page')).toBeInTheDocument();
  });

  it('waits while the persisted session has not been read yet', async () => {
    let finish = () => {};
    const hydrated = jest.spyOn(useAuthStore.persist, 'hasHydrated').mockReturnValue(false);
    jest.spyOn(useAuthStore.persist, 'onFinishHydration').mockImplementation(callback => {
      finish = () => callback(useAuthStore.getState());
      return () => {};
    });
    render(layout);

    expect(router.push).not.toHaveBeenCalled();
    expect(screen.queryByText('Private page')).not.toBeInTheDocument();

    act(() => {
      hydrated.mockReturnValue(true);
      signedIn();
      finish();
    });
    expect(screen.getByText('Private page')).toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('still sends a signed-out visitor to the login page', async () => {
    await loadPage();
    expect(router.push).toHaveBeenCalledWith('/login');
    expect(screen.queryByText('Private page')).not.toBeInTheDocument();
  });
});
