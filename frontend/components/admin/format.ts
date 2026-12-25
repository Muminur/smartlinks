/** Shown wherever the API sent no value */
export const NO_VALUE = '—';

const dateTimeFormat = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
});
const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' });
const utcDateFormat = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeZone: 'UTC',
});
const numberFormat = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 2,
});
const percentFormat = new Intl.NumberFormat('en-US', {
  style: 'percent',
  maximumFractionDigits: 1,
});

const formatWith = (
  format: Intl.DateTimeFormat,
  value: string | null | undefined
): string => {
  if (!value) return NO_VALUE;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? NO_VALUE : format.format(date);
};

export const formatDateTime = (value?: string | null) =>
  formatWith(dateTimeFormat, value);
export const formatDate = (value?: string | null) =>
  formatWith(dateFormat, value);
export const formatUtcDate = (value?: string | null) =>
  formatWith(utcDateFormat, value);

export const formatNumber = (value?: number | null): string =>
  typeof value === 'number' && Number.isFinite(value)
    ? numberFormat.format(value)
    : NO_VALUE;

/** @param ratio 0 to 1 */
export const formatPercent = (ratio: number): string =>
  Number.isFinite(ratio) ? percentFormat.format(ratio) : NO_VALUE;

export function formatMoney(
  amount: number | null | undefined,
  currency: string
): string {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return NO_VALUE;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
    }).format(amount);
  } catch {
    // Not a valid currency code: the database only limits its length
    return `${numberFormat.format(amount)} ${currency}`.trim();
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return NO_VALUE;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${numberFormat.format(value)} ${units[unit]}`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return NO_VALUE;
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return minutes > 0 ? `${minutes}m` : `${Math.floor(seconds)}s`;
}

/** "in_progress" or "USER_BANNED" -> "In progress", "User banned" */
export function humanize(value: string): string {
  const text = value.replace(/_/g, ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The normalised URL if it is safe to link to (http or https), otherwise null */
export function toHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? url.href
      : null;
  } catch {
    return null;
  }
}

const SECRET_NAME =
  /(password|passwd|secret|token|credentials?|(api|private|access|secret)[_.-]?key)$/i;

/**
 * Whether a setting's name says that it holds a credential. The API has no flag
 * for this; settings are not meant to hold secrets, but nothing prevents it.
 */
export const isSecretName = (name: string): boolean => SECRET_NAME.test(name);

const HIDDEN = '[hidden]';

/** Pretty JSON with the values of credential-like keys hidden */
export function toSafeJson(value: unknown): string {
  const json = JSON.stringify(
    value,
    (key, child: unknown) => (key && isSecretName(key) ? HIDDEN : child),
    2
  );
  return json ?? NO_VALUE;
}
