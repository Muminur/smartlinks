const MAX_RETRIES = 3;

/** The error code of a request refused because the service is in maintenance */
export const MAINTENANCE_CODE = 'MAINTENANCE_MODE';

/** A 503 from the all-links analytics means the aggregation ran out of time */
export function isAccountAnalyticsTimeout(error: unknown): boolean {
  const { status, url } = (error ?? {}) as { status?: number; url?: string };
  return status === 503 && /^\/analytics\/user(\/|$)/.test(url ?? '');
}

/**
 * React Query retry predicate: only network errors and 5xx answers are worth
 * repeating. A 4xx (auth, validation, conflict, rate limit) will not change.
 */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  const { status, response, code: errorCode } = (error ?? {}) as {
    status?: number;
    code?: string;
    response?: { status?: number };
  };
  const code = status ?? response?.status;
  if (code !== undefined && code < 500) return false;
  // The answer stays the same until maintenance ends, and the page is asked again then
  if (errorCode === MAINTENANCE_CODE) return false;
  if (isAccountAnalyticsTimeout(error)) return false;
  return failureCount < MAX_RETRIES;
}
