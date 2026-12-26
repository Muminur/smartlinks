import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios';
import { API_URL, STORAGE_KEYS } from './constants';
import { formatWait } from './utils/format-wait';
import { useAuthStore } from '@/stores/auth-store';
import { noteRetention } from './analytics-retention';
import { MAINTENANCE_CODE } from './query-retry';
import { useSiteSettingsStore } from '@/stores/site-settings-store';

/**
 * API Response Interface
 */
export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  message?: string;
  error?: {
    code: string;
    message: string;
  };
}

/**
 * API Error Interface
 */
export interface ApiError {
  message: string;
  code?: string;
  status?: number;
  /** How long a rate-limited (429) caller must wait, when the server says */
  retryAfterSeconds?: number;
  /** Path of the request that failed */
  url?: string;
}

/**
 * Axios instance configured for API requests
 */
export const api = axios.create({
  baseURL: API_URL,
  headers: {
    'Content-Type': 'application/json',
  },
  withCredentials: true,
  timeout: 30000, // 30 seconds
});

/**
 * Request interceptor to add auth token and handle requests
 */
api.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    // Add auth token if available
    if (typeof window !== 'undefined') {
      const token = localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN);
      if (token && config.headers) {
        config.headers.Authorization = `Bearer ${token}`;
      }
    }

    // Log request in development
    if (process.env.NODE_ENV === 'development') {
      // Never log bodies: they carry passwords and tokens
      console.log('[API Request]', config.method?.toUpperCase(), config.url);
    }

    return config;
  },
  (error: AxiosError) => {
    console.error('[API Request Error]', error);
    return Promise.reject(error);
  }
);

/**
 * Seconds to wait, from `Retry-After` (seconds or an HTTP date) or else
 * `RateLimit-Reset` (seconds). Undefined when neither is readable.
 */
export function parseRetryAfter(
  headers: Partial<Record<string, unknown>>,
  now = Date.now()
): number | undefined {
  const text = (name: string) => String(headers[name] ?? '').trim();
  const isSeconds = (value: string) => /^\d+$/.test(value);

  const retryAfter = text('retry-after');
  if (isSeconds(retryAfter)) return Number(retryAfter);
  // An HTTP date starts with the day name
  if (/^[a-z]{3}/i.test(retryAfter)) {
    const date = Date.parse(retryAfter);
    if (!Number.isNaN(date)) return Math.max(0, Math.ceil((date - now) / 1000));
  }

  const reset = text('ratelimit-reset');
  return isSeconds(reset) ? Number(reset) : undefined;
}

function readJsonBlob(blob: Blob): Promise<ApiResponse | undefined> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        resolve(JSON.parse(String(reader.result)) as ApiResponse);
      } catch {
        resolve(undefined);
      }
    };
    reader.onerror = () => resolve(undefined);
    reader.readAsText(blob);
  });
}

/** A 401 from these is about the submitted credentials, not an expired session */
const NO_REFRESH_PATHS = [
  '/auth/login',
  '/auth/register',
  '/auth/refresh-token',
  '/auth/logout',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/auth/verify-email',
  '/auth/resend-verification',
  '/links/public/shorten',
];

/** Indirection so that tests can observe the redirect (jsdom cannot navigate) */
export const navigation = {
  assign: (url: string) => window.location.assign(url),
};

/**
 * Signs out locally and sends the user to the login page. An expired session
 * remembers where they were.
 */
function endSession(reason: 'session_expired' | 'account_banned'): void {
  useAuthStore.getState().logout(reason);
  const { pathname, search } = window.location;
  if (pathname === '/login') return;
  const back =
    reason === 'session_expired' ? `redirect=${encodeURIComponent(`${pathname}${search}`)}&` : '';
  navigation.assign(`/login?${back}reason=${reason}`);
}

/** Serialises refreshes across tabs: the server rotates the refresh token on each use */
async function withTabLock(task: () => Promise<void>): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.locks) {
    await navigator.locks.request('auth-refresh', task);
    return;
  }
  await task();
}

let pendingRefresh: Promise<void> | null = null;

/**
 * Gets a new access token using the httpOnly `refreshToken` cookie. Concurrent
 * callers share one request. Resolves once a token other than `staleToken` is
 * stored.
 */
function refreshSession(staleToken: string | null): Promise<void> {
  const stored = () => localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN);
  if (stored() !== staleToken) {
    return stored() ? Promise.resolve() : Promise.reject(new Error('Signed out'));
  }

  pendingRefresh ??= withTabLock(async () => {
    // Another tab may have refreshed while this one waited for the lock
    if (stored() !== staleToken) return;

    // Plain axios so this request cannot re-enter the interceptor
    const response = await axios.post(`${API_URL}/auth/refresh-token`, undefined, {
      withCredentials: true,
      timeout: 30000,
    });
    const accessToken: unknown = response.data?.data?.accessToken;
    if (typeof accessToken !== 'string') throw new Error('No access token in response');
    // Do not bring the session back if the user signed out in the meantime
    if (stored() === staleToken) useAuthStore.getState().setToken(accessToken);
  }).finally(() => {
    pendingRefresh = null;
  });

  return pendingRefresh;
}

/**
 * Starts a session from the refresh cookie alone (after an OAuth redirect).
 * Rejects with an ApiError and leaves it to the caller to handle.
 */
export async function restoreSession(): Promise<void> {
  try {
    await refreshSession(localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN));
  } catch (error) {
    if (!axios.isAxiosError<ApiResponse>(error)) throw error;
    const apiError: ApiError = {
      message: error.response?.data?.error?.message || error.message,
      code: error.response?.data?.error?.code,
      status: error.response?.status,
    };
    throw apiError;
  }
}

/**
 * Response interceptor for error handling and token refresh
 */
api.interceptors.response.use(
  (response) => {
    // Log response in development
    if (process.env.NODE_ENV === 'development') {
      console.log('[API Response]', response.status, response.config.url);
    }

    // Analytics answers say how much history the plan includes
    noteRetention(response);

    return response;
  },
  async (error: AxiosError<ApiResponse>) => {
    const originalRequest = error.config as InternalAxiosRequestConfig & {
      _retry?: boolean;
    };

    // Errors from file downloads arrive as a Blob: read the JSON inside
    const body: unknown = error.response?.data;
    if (error.response && body instanceof Blob) {
      error.response.data = (await readJsonBlob(body)) as ApiResponse;
    }

    // A request cancelled on navigation is not an error
    if (!axios.isCancel(error) && process.env.NODE_ENV === 'development') {
      // A refused request (4xx) is handled and shown by whoever made it; only a
      // server that failed or could not be reached is a console error
      const status = error.response?.status;
      const log = status && status < 500 ? console.debug : console.error;
      log(
        '[API Error]',
        error.code || 'UNKNOWN',
        originalRequest?.method?.toUpperCase() || '?',
        originalRequest?.url || 'unknown-url',
        '-',
        error.message || 'No message'
      );
    }

    // Handle 401 Unauthorized: refresh once, then replay the request once
    const sentAuth = originalRequest?.headers?.Authorization;
    if (
      error.response?.status === 401 &&
      !originalRequest._retry &&
      typeof sentAuth === 'string' &&
      error.response.data?.error?.code !== 'INVALID_PASSWORD' &&
      !NO_REFRESH_PATHS.some((path) => originalRequest.url?.startsWith(path))
    ) {
      originalRequest._retry = true;
      try {
        await refreshSession(sentAuth.replace(/^Bearer /, ''));
        return api(originalRequest);
      } catch (refreshError) {
        // Network errors and 5xx are transient: keep the session. A refusal ends
        // it, once (the first caller removes the token).
        if (
          axios.isAxiosError<ApiResponse>(refreshError) &&
          [401, 403].includes(refreshError.response?.status ?? 0) &&
          localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN)
        ) {
          const banned = refreshError.response?.data?.error?.code === 'ACCOUNT_BANNED';
          endSession(banned ? 'account_banned' : 'session_expired');
        }
        // Fall through and report the original 401
      }
    }

    // A suspended account: every further request would fail, so sign out, once.
    // The OAuth callback page reports this itself.
    if (
      error.response?.status === 403 &&
      error.response.data?.error?.code === 'ACCOUNT_BANNED' &&
      localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN) &&
      window.location.pathname !== '/auth/callback'
    ) {
      endSession('account_banned');
    }

    // The service is in maintenance: the session stays, and the page is told so
    // that it shows one maintenance state instead of an error per request
    if (
      error.response?.status === 503 &&
      error.response.data?.error?.code === MAINTENANCE_CODE
    ) {
      useSiteSettingsStore.getState().reportMaintenance();
    }

    // Handle 429 Too Many Requests
    let retryAfterSeconds: number | undefined;
    if (error.response?.status === 429) {
      retryAfterSeconds = parseRetryAfter(error.response.headers);

      // Store rate limit info for UI feedback
      if (typeof window !== 'undefined') {
        const wait = retryAfterSeconds ? `in ${formatWait(retryAfterSeconds)}` : 'later';
        window.dispatchEvent(new CustomEvent('rate-limit', {
          detail: {
            endpoint: originalRequest.url,
            retryAfter: retryAfterSeconds ?? 0,
            message: `Rate limit exceeded. Please try again ${wait}.`
          }
        }));
      }
    }

    // Transform error to consistent format
    const apiError: ApiError = {
      message:
        error.response?.data?.error?.message ||
        error.response?.data?.message ||
        error.message ||
        'An unexpected error occurred',
      code: error.response?.data?.error?.code,
      status: error.response?.status,
      retryAfterSeconds,
      url: originalRequest?.url,
    };

    return Promise.reject(apiError);
  }
);

/**
 * Helper function to handle API errors
 */
export function handleApiError(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const apiError = error as AxiosError<ApiResponse>;
    return (
      apiError.response?.data?.error?.message ||
      apiError.response?.data?.message ||
      apiError.message ||
      'An unexpected error occurred'
    );
  }
  return 'An unexpected error occurred';
}

/**
 * Type-safe API request wrapper
 */
export async function apiRequest<T>(
  method: 'get' | 'post' | 'put' | 'delete' | 'patch',
  url: string,
  data?: unknown,
  config?: InternalAxiosRequestConfig
): Promise<T> {
  try {
    const response = await api.request<ApiResponse<T>>({
      method,
      url,
      data,
      ...config,
    });
    return response.data.data as T;
  } catch (error) {
    throw handleApiError(error);
  }
}

export default api;
