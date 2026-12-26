/**
 * Maintenance mode: the API answers 503 MAINTENANCE_MODE to everything but
 * signing in and the admin console. The interface shows one maintenance page in
 * place of the page that cannot work, keeps the session, leaves the admin
 * console usable, and continues by itself when maintenance is over.
 */
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { toast } from 'sonner';
import api, { navigation } from '@/lib/axios';
import { shouldRetryQuery } from '@/lib/query-retry';
import { MaintenanceGate } from '@/components/sitewide/MaintenanceGate';
import { AppToaster } from '@/components/ui/AppToaster';
import { AdminShell } from '@/components/admin/AdminShell';
import LoginPage from '@/app/(auth)/login/page';
import { STORAGE_KEYS } from '@/lib/constants';
import { authApi } from '@/lib/api/auth';
import { useAuthStore } from '@/stores/auth-store';
import { useSiteSettingsStore } from '@/stores/site-settings-store';
import { ok, signIn, withQueryClient } from '../admin/helpers/render';
import { router, visit } from '../admin/helpers/navigation';
import { stubBrowserApis } from '../components/landing/browser';
import { DEFAULTS, forgetSiteSettings, siteSettings } from './site-settings';

jest.mock('next/navigation', () => jest.requireActual('../admin/helpers/navigation'));

const MESSAGE = 'The service is down for maintenance. Please try again in a few minutes.';

const refusal = (config: InternalAxiosRequestConfig, code = 'MAINTENANCE_MODE') =>
  new AxiosError('Service Unavailable', 'ERR_BAD_RESPONSE', config, null, {
    data: { success: false, error: { code, message: MESSAGE } },
    status: 503,
    statusText: '',
    headers: { 'retry-after': '120' },
    config,
  });

/** What the server says about itself, and how often it was asked */
let maintenanceMode = false;
let announcement = '';
let settingsRequests = 0;

/** A server in or out of maintenance: only the open paths answer while it is on */
function serve() {
  api.defaults.adapter = async (config) => {
    const answer = (data: unknown) => ({ ...ok(data), status: 200, statusText: '', headers: {}, config });
    if (config.url === '/settings/public') {
      settingsRequests += 1;
      return answer({ ...DEFAULTS, maintenanceMode, announcement });
    }
    if (config.url?.startsWith('/admin')) return answer({ permissions: [] });
    if (maintenanceMode) throw refusal(config);
    return answer({});
  };
}

const page = () => screen.queryByText('The page');
const maintenanceHeading = () => screen.queryByRole('heading', { name: 'Down for maintenance' });

function open(path: string) {
  visit(path);
  return render(
    withQueryClient(
      <MaintenanceGate>
        <p>The page</p>
        <AppToaster />
      </MaintenanceGate>
    )
  );
}

// The toast outlet asks the browser for its colour scheme
beforeAll(stubBrowserApis);

beforeEach(() => {
  forgetSiteSettings();
  useAuthStore.getState().logout();
  maintenanceMode = false;
  announcement = '';
  settingsRequests = 0;
  serve();
  jest.spyOn(navigation, 'assign').mockImplementation(() => {});
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('a request refused for maintenance', () => {
  beforeEach(() => {
    maintenanceMode = true;
    signIn('user');
    useAuthStore.getState().setToken('token');
  });

  it('is reported once to the page, with the server message', async () => {
    await expect(api.get('/links')).rejects.toMatchObject({
      status: 503,
      code: 'MAINTENANCE_MODE',
      message: MESSAGE,
    });

    expect(useSiteSettingsStore.getState().maintenanceReportedAt).not.toBeNull();
  });

  it('does not end the session', async () => {
    const refresh = jest.spyOn(axios, 'post');

    await expect(api.get('/links')).rejects.toMatchObject({ status: 503 });

    expect(localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN)).toBe('token');
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(refresh).not.toHaveBeenCalled();
    expect(navigation.assign).not.toHaveBeenCalled();
  });

  it('is not repeated by the query client', () => {
    expect(shouldRetryQuery(0, { status: 503, code: 'MAINTENANCE_MODE' })).toBe(false);
    expect(shouldRetryQuery(0, { status: 503, code: 'SERVICE_UNAVAILABLE' })).toBe(true);
  });

  it('is told apart from another 503', async () => {
    api.defaults.adapter = async (config) => {
      throw refusal(config, 'ANALYTICS_TIMEOUT');
    };

    await expect(api.get('/analytics/user')).rejects.toMatchObject({ status: 503 });

    expect(useSiteSettingsStore.getState().maintenanceReportedAt).toBeNull();
  });
});

describe('maintenance page', () => {
  it('leaves the page alone while the service is up', async () => {
    open('/dashboard/links');

    await waitFor(() => expect(settingsRequests).toBe(1));
    expect(page()).toBeInTheDocument();
    expect(maintenanceHeading()).not.toBeInTheDocument();
  });

  it('replaces the page when the service says it is in maintenance', async () => {
    maintenanceMode = true;
    open('/dashboard/links');

    const heading = await screen.findByRole('heading', { name: 'Down for maintenance' });
    expect(page()).not.toBeInTheDocument();
    expect(screen.getByText(/short links keep working/i)).toBeInTheDocument();
    // The focus was in the page that is gone: it moves to what replaced it
    expect(heading).toHaveFocus();
  });

  it('passes on what the operator announced, closed or not', async () => {
    maintenanceMode = true;
    announcement = 'Back at 3 pm UTC.';
    useSiteSettingsStore.setState({ dismissedAnnouncement: announcement });
    open('/dashboard/links');

    await screen.findByRole('heading', { name: 'Down for maintenance' });
    expect(screen.getByText('Back at 3 pm UTC.')).toBeInTheDocument();
  });

  it('replaces the page as soon as a request is refused, and asks the service', async () => {
    open('/dashboard/links');
    await waitFor(() => expect(settingsRequests).toBe(1));

    maintenanceMode = true;
    await act(async () => {
      await api.get('/links').catch(() => {});
    });

    expect(maintenanceHeading()).toBeInTheDocument();
    expect(page()).not.toBeInTheDocument();
    await waitFor(() => expect(settingsRequests).toBe(2));
  });

  it('shows no error toasts beside it', async () => {
    maintenanceMode = true;
    open('/dashboard/links');
    await screen.findByRole('heading', { name: 'Down for maintenance' });

    act(() => {
      toast.error(MESSAGE);
      toast.error('Failed to load links');
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

    expect(screen.queryByText(MESSAGE)).not.toBeInTheDocument();
    expect(screen.queryByText('Failed to load links')).not.toBeInTheDocument();

    // Nor are they kept for when the page is back
    maintenanceMode = false;
    await userEvent.click(screen.getByRole('button', { name: 'Check now' }));
    await screen.findByText('The page');
    act(() => {
      toast.success('Link created');
    });

    expect(await screen.findByText('Link created')).toBeInTheDocument();
    expect(screen.queryByText(MESSAGE)).not.toBeInTheDocument();
    expect(screen.queryByText('Failed to load links')).not.toBeInTheDocument();
  });

  it('continues by itself when maintenance is over', async () => {
    jest.useFakeTimers();
    maintenanceMode = true;
    open('/dashboard/links');
    await act(() => jest.advanceTimersByTimeAsync(100));
    expect(maintenanceHeading()).toBeInTheDocument();
    const asked = settingsRequests;

    await act(() => jest.advanceTimersByTimeAsync(60_000));
    expect(settingsRequests).toBeGreaterThan(asked);
    expect(maintenanceHeading()).toBeInTheDocument();

    maintenanceMode = false;
    await act(() => jest.advanceTimersByTimeAsync(30_000));

    expect(maintenanceHeading()).not.toBeInTheDocument();
    expect(page()).toBeInTheDocument();
  });

  it('believes a refusal over settings that are a few seconds behind', async () => {
    jest.useFakeTimers();
    open('/dashboard/links');
    await act(() => jest.advanceTimersByTimeAsync(100));

    // One server refuses while the settings read from another still say "up"
    act(() => useSiteSettingsStore.getState().reportMaintenance());
    await act(() => jest.advanceTimersByTimeAsync(1000));
    expect(maintenanceHeading()).toBeInTheDocument();

    // With nothing refused since, the next reading is believed
    await act(() => jest.advanceTimersByTimeAsync(30_000));
    expect(page()).toBeInTheDocument();
  });

  it('can be asked to check at once', async () => {
    maintenanceMode = true;
    const user = userEvent.setup();
    open('/dashboard/links');
    await screen.findByRole('heading', { name: 'Down for maintenance' });

    maintenanceMode = false;
    await user.click(screen.getByRole('button', { name: 'Check now' }));

    expect(await screen.findByText('The page')).toBeInTheDocument();
  });

  it.each(['/admin', '/admin/settings', '/login', '/auth/callback', '/terms'])(
    'leaves %s usable',
    async (path) => {
      maintenanceMode = true;
      open(path);

      await waitFor(() => expect(useSiteSettingsStore.getState().settings?.maintenanceMode).toBe(true));
      expect(page()).toBeInTheDocument();
      expect(maintenanceHeading()).not.toBeInTheDocument();
    }
  );

  it('covers a path that only starts like an open one', async () => {
    maintenanceMode = true;
    open('/administrator');

    expect(await screen.findByRole('heading', { name: 'Down for maintenance' })).toBeInTheDocument();
  });
});

describe('who is shown the way on', () => {
  beforeEach(() => {
    maintenanceMode = true;
  });

  it('an admin gets a link to the admin console', async () => {
    signIn('admin');
    open('/dashboard');

    expect(await screen.findByRole('link', { name: 'Open the admin console' })).toHaveAttribute(
      'href',
      '/admin'
    );
  });

  it('a signed-in user gets none', async () => {
    signIn('user');
    open('/dashboard');

    await screen.findByRole('heading', { name: 'Down for maintenance' });
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('a visitor can reach the sign-in page, which administrators need', async () => {
    open('/');

    expect(await screen.findByRole('link', { name: 'Administrator sign-in' })).toHaveAttribute(
      'href',
      '/login'
    );
  });
});

describe('pages that stay usable during maintenance', () => {
  it('the sign-in page says who can use the service', () => {
    visit('/login');
    render(<LoginPage />);
    expect(screen.queryByText(/down for maintenance/i)).not.toBeInTheDocument();

    siteSettings({ maintenanceMode: true });

    expect(screen.getByRole('status')).toHaveTextContent(
      'The service is down for maintenance. Only administrators can use it until it is over.'
    );
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  it.each([
    ['an administrator', 'admin', '/login', '/admin'],
    ['an administrator who was on an admin page', 'admin', '/login?redirect=%2Fadmin%2Fusers', '/admin/users'],
    ['anyone else', 'user', '/login', '/dashboard'],
  ] as const)('signing in takes %s to where they can work', async (_who, role, url, destination) => {
    jest.spyOn(authApi, 'login').mockResolvedValue({
      success: true,
      data: {
        accessToken: 'token',
        user: { id: '1', email: 'a@b.co', name: 'A', role, createdAt: '', updatedAt: '' },
      },
    } as Awaited<ReturnType<typeof authApi.login>>);
    const user = userEvent.setup();
    visit(url);
    render(<LoginPage />);
    siteSettings({ maintenanceMode: true });

    await user.type(screen.getByLabelText(/email/i), 'a@b.co');
    await user.type(screen.getByLabelText(/^password/i), 'Secret123!');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith(destination));
  });

  it('the admin console says that maintenance mode is on and where to end it', async () => {
    signIn('admin');
    visit('/admin/users');
    render(withQueryClient(<AdminShell>content</AdminShell>));
    expect(screen.queryByText(/maintenance mode is on/i)).not.toBeInTheDocument();

    siteSettings({ maintenanceMode: true });

    expect(
      screen.getByText(
        'Maintenance mode is on. Everyone outside the admin console sees a maintenance page.'
      ).closest('[role="status"]')
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open settings' })).toHaveAttribute('href', '/admin/settings');
  });
});
