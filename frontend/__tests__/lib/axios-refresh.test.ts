import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import api, { navigation } from '@/lib/axios';
import { useAuthStore } from '@/stores/auth-store';
import { STORAGE_KEYS } from '@/lib/constants';

/** Replaces the network: 401 unless the request carries `validToken` */
function fakeServer(validToken: string) {
  return jest.fn(async (config: InternalAxiosRequestConfig) => {
    const ok = config.headers.Authorization === `Bearer ${validToken}`;
    const response = {
      data: ok ? { success: true } : { success: false, error: { code: 'UNAUTHORIZED' } },
      status: ok ? 200 : 401,
      statusText: '',
      headers: {},
      config,
    };
    if (ok) return response;
    throw new AxiosError('Unauthorized', 'ERR_BAD_REQUEST', config, null, response);
  });
}

const refreshFailure = (status: number) =>
  new AxiosError('failed', 'ERR_BAD_REQUEST', undefined, null, {
    data: {},
    status,
    statusText: '',
    headers: {},
    config: {} as InternalAxiosRequestConfig,
  });

describe('token refresh interceptor', () => {
  let assign: jest.SpyInstance;
  let post: jest.SpyInstance;

  beforeEach(() => {
    localStorage.clear();
    useAuthStore.getState().setToken('old');
    assign = jest.spyOn(navigation, 'assign').mockImplementation(() => {});
    post = jest.spyOn(axios, 'post');
    window.history.pushState({}, '', '/dashboard/links?page=2');
  });

  afterEach(() => jest.restoreAllMocks());

  it('refreshes once with the cookie for concurrent 401s and replays each request once', async () => {
    const server = fakeServer('new');
    api.defaults.adapter = server;
    post.mockResolvedValue({ data: { data: { accessToken: 'new' } } });

    const results = await Promise.all([api.get('/a'), api.get('/b'), api.get('/c')]);

    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]?.[0]).toMatch(/\/auth\/refresh-token$/);
    expect(post.mock.calls[0]?.[1]).toBeUndefined();
    expect(post.mock.calls[0]?.[2]).toMatchObject({ withCredentials: true });
    expect(server).toHaveBeenCalledTimes(6);
    expect(localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN)).toBe('new');
  });

  it('does not loop when the replayed request is also rejected', async () => {
    const server = fakeServer('never');
    api.defaults.adapter = server;
    post.mockResolvedValue({ data: { data: { accessToken: 'new' } } });

    await expect(api.get('/a')).rejects.toMatchObject({ status: 401 });

    expect(post).toHaveBeenCalledTimes(1);
    expect(server).toHaveBeenCalledTimes(2);
  });

  it('logs out once and redirects to login when the refresh is refused', async () => {
    api.defaults.adapter = fakeServer('new');
    post.mockRejectedValue(refreshFailure(401));

    const results = await Promise.allSettled([api.get('/a'), api.get('/b')]);

    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(post).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(
      '/login?redirect=%2Fdashboard%2Flinks%3Fpage%3D2&reason=session_expired'
    );
    expect(useAuthStore.getState().token).toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN)).toBeNull();
  });

  it('keeps the session when the refresh fails for a transient reason', async () => {
    api.defaults.adapter = fakeServer('new');
    post.mockRejectedValue(refreshFailure(503));

    await expect(api.get('/a')).rejects.toMatchObject({ status: 401 });

    expect(assign).not.toHaveBeenCalled();
    expect(useAuthStore.getState().token).toBe('old');
  });

  it('does not refresh for a rejected login', async () => {
    api.defaults.adapter = fakeServer('new');

    await expect(api.post('/auth/login', {})).rejects.toMatchObject({ status: 401 });

    expect(post).not.toHaveBeenCalled();
  });

  it('signs out once, with the banned message, on ACCOUNT_BANNED', async () => {
    api.defaults.adapter = jest.fn(async (config: InternalAxiosRequestConfig) => {
      throw new AxiosError('Forbidden', 'ERR_BAD_REQUEST', config, null, {
        data: { success: false, error: { code: 'ACCOUNT_BANNED' } },
        status: 403,
        statusText: '',
        headers: {},
        config,
      });
    });

    await Promise.allSettled([api.get('/a'), api.get('/b')]);

    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/login?reason=account_banned');
    expect(useAuthStore.getState().token).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it('does not restore a session the user signed out of during a refresh', async () => {
    api.defaults.adapter = fakeServer('new');
    post.mockImplementation(async () => {
      useAuthStore.getState().logout();
      return { data: { data: { accessToken: 'new' } } };
    });

    await expect(api.get('/a')).rejects.toMatchObject({ status: 401 });

    expect(useAuthStore.getState().token).toBeNull();
  });
});

describe('API error logging in development', () => {
  const env = process.env.NODE_ENV;
  const setEnv = (value: string) => Object.assign(process.env, { NODE_ENV: value });
  let error: jest.SpyInstance;

  beforeEach(() => {
    setEnv('development');
    localStorage.clear();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'debug').mockImplementation(() => {});
    error = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    setEnv(env as string);
    jest.restoreAllMocks();
  });

  const failWith = (status?: number, code = 'ERR_BAD_REQUEST') => {
    api.defaults.adapter = async config => {
      if (code === 'ERR_CANCELED') throw new axios.CanceledError('canceled');
      throw new AxiosError('failed', code, config, null, status
        ? { data: {}, status, statusText: '', headers: {}, config }
        : undefined);
    };
    return api.get('/links').catch(() => {});
  };

  it.each([401, 403, 404, 429])('keeps an expected %s off console.error', async status => {
    await failWith(status);
    expect(error).not.toHaveBeenCalled();
  });

  it('does not log a cancelled request at all', async () => {
    await failWith(undefined, 'ERR_CANCELED');
    expect(error).not.toHaveBeenCalled();
    expect(console.debug).not.toHaveBeenCalled();
  });

  it.each([500, undefined])('still logs a server or network failure (%s)', async status => {
    await failWith(status, 'ERR_NETWORK');
    expect(error).toHaveBeenCalled();
  });
});
