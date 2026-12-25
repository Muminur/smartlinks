/** "45 seconds", "1 minute", "15 minutes", "2 hours": rounded up, never short */
export function formatWait(seconds: number): string {
  const [amount, unit] =
    seconds < 60
      ? [Math.ceil(seconds), 'second']
      : seconds < 3600
        ? [Math.ceil(seconds / 60), 'minute']
        : [Math.ceil(seconds / 3600), 'hour'];
  return `${amount} ${unit}${amount === 1 ? '' : 's'}`;
}

/** The message for a failed call, with the wait spelled out when it was rate limited */
export function errorWithWait(error: unknown, fallback: string): string {
  const { message, status, retryAfterSeconds, url } = (error ?? {}) as {
    url?: string;
    message?: string;
    status?: number;
    retryAfterSeconds?: number;
  };
  if (status === 429 && retryAfterSeconds) {
    return `Too many attempts. Please wait ${formatWait(retryAfterSeconds)}, then try again.`;
  }
  if (status === 503 && url?.startsWith('/analytics/')) {
    return `${message || fallback} Choose a shorter date range and try again.`;
  }
  return message || fallback;
}
