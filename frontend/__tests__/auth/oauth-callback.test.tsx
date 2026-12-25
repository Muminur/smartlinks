import React, { StrictMode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import OAuthCallbackPage from '@/app/auth/callback/page';
import api, { navigation } from '@/lib/axios';
import { useAuthStore } from '@/stores/auth-store';

const replace = jest.fn();
let params = new URLSearchParams();

jest.mock('next/navigation', () => {
  const router = { replace: (url: string) => replace(url) };
  return { useRouter: () => router, useSearchParams: () => params };
});

const failure = (status: number, code: string) =>
  new AxiosError(code, 'ERR_BAD_REQUEST', undefined, null, {
    data: { success: false, error: { code, message: code } },
    status,
    statusText: '',
    headers: {},
    config: {} as InternalAxiosRequestConfig,
  });

function open(query: string) {
  params = new URLSearchParams(query);
  window.history.pushState({}, '', `/auth/callback?${query}`);
  return render(
    <StrictMode>
      <OAuthCallbackPage />
    </StrictMode>
  );
}

describe('OAuth callback page', () => {
  let post: jest.SpyInstance;
  let server: jest.Mock;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    replace.mockReset();
    useAuthStore.getState().logout();
    jest.spyOn(navigation, 'assign').mockImplementation(() => {});
    post = jest
      .spyOn(axios, 'post')
      .mockResolvedValue({ data: { data: { accessToken: 'fresh' } } });
    server = jest.fn(async (config: InternalAxiosRequestConfig) => ({
      data: { success: true, data: { user: { id: '1', email: 'a@b.co' } } },
      status: 200,
      statusText: '',
      headers: {},
      config,
    }));
    api.defaults.adapter = server;
  });

  afterEach(() => jest.restoreAllMocks());

  it('refreshes once with the cookie, loads the user and goes to the return path', async () => {
    sessionStorage.setItem('oauth-return', '/dashboard/links');
    open('status=success');

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/dashboard/links'));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]?.[0]).toMatch(/\/auth\/refresh-token$/);
    expect(post.mock.calls[0]?.[2]).toMatchObject({ withCredentials: true });
    expect(server.mock.calls[0]?.[0].headers.Authorization).toBe('Bearer fresh');
    expect(useAuthStore.getState()).toMatchObject({ token: 'fresh', isAuthenticated: true });
  });

  it.each(['//evil.example', '/\\evil.example', '/\t/evil.example', 'https://evil.example'])(
    'ignores the unsafe return path %j',
    async (path) => {
      sessionStorage.setItem('oauth-return', path);
      open('status=success');
      await waitFor(() => expect(replace).toHaveBeenCalledWith('/dashboard'));
    }
  );

  it('never takes a token from the URL, and clears the query', async () => {
    open('token=stolen');

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/login'));
    expect(useAuthStore.getState().token).toBeNull();
    expect(post).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');
  });

  it.each([
    ['oauth_denied', /was cancelled/],
    ['no_code', /did not return an authorization code/],
    ['invalid_state', /expired or was started in another browser/],
    ['email_not_verified', /not verified with the provider/],
    ['account_banned', /has been suspended/],
    ['oauth_failed', /provider failed/],
    ['<script>', /provider failed/],
  ])('explains error=%s with a way back', async (code, message) => {
    open(`error=${encodeURIComponent(code)}`);

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('link', { name: 'Back to sign in' })).toHaveAttribute('href', '/login');
    expect(window.location.search).toBe('');
    expect(post).not.toHaveBeenCalled();
  });

  it('sends a 401 (no session) to login with a neutral message', async () => {
    post.mockRejectedValue(failure(401, 'NO_REFRESH_TOKEN'));
    open('status=success');

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/login?reason=signin_incomplete'));
    expect(post).toHaveBeenCalledTimes(1);
    expect(navigation.assign).not.toHaveBeenCalled();
  });

  it('says so when the account is banned, at refresh or at /auth/me', async () => {
    post.mockRejectedValue(failure(403, 'ACCOUNT_BANNED'));
    const first = open('status=success');
    expect(await screen.findByRole('alert')).toHaveTextContent(/has been suspended/);
    first.unmount();

    post.mockResolvedValue({ data: { data: { accessToken: 'fresh' } } });
    server.mockImplementation(async (config: InternalAxiosRequestConfig) => {
      const error = failure(403, 'ACCOUNT_BANNED');
      error.config = config;
      throw error;
    });
    open('status=success');
    expect(await screen.findByRole('alert')).toHaveTextContent(/has been suspended/);
    expect(useAuthStore.getState().token).toBeNull();
    expect(navigation.assign).not.toHaveBeenCalled();
  });
});
