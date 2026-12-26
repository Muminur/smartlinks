import { create } from 'zustand';
import { format } from 'date-fns';
import { useAuthStore } from '@/stores/auth-store';

/**
 * What an analytics answer says about the history that the plan of the caller
 * includes. JSON answers carry it as `retention` next to `data`; every answer,
 * downloads too, carries the same JSON in the X-Analytics-Retention header.
 */
export interface AnalyticsRetention {
  /** Days of history in the plan; null if the plan sets no limit */
  days: number | null;
  /** The first moment the plan includes (ISO): no figure counts a click from before it */
  earliestDate: string;
  /** Whether the answer starts later than the request asked for, because of the plan */
  limited: boolean;
}

/** The part of it that is the same for every answer to one account */
export type PlanHistory = Pick<AnalyticsRetention, 'days' | 'earliestDate'>;

const RETENTION_HEADER = 'x-analytics-retention';

/** The longest history any plan has. Below it, another plan would show more. */
export const LONGEST_HISTORY_DAYS = 730;

/** A retention object, or the JSON of one, if it is well formed */
export function parseRetention(value: unknown): AnalyticsRetention | null {
  let candidate = value;
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return null;
    }
  }
  if (!candidate || typeof candidate !== 'object') return null;

  const { days, earliestDate, limited } = candidate as Record<string, unknown>;
  if (typeof earliestDate !== 'string' || Number.isNaN(Date.parse(earliestDate))) return null;
  return {
    days: typeof days === 'number' && Number.isFinite(days) ? days : null,
    earliestDate,
    limited: limited === true,
  };
}

/** The retention an API answer carries, if any */
export function retentionOf(response: {
  data?: unknown;
  headers?: Record<string, unknown>;
}): AnalyticsRetention | null {
  const body = response.data as { retention?: unknown } | null | undefined;
  return parseRetention(body?.retention) ?? parseRetention(response.headers?.[RETENTION_HEADER]);
}

interface PlanHistoryState {
  /** What the last analytics answer said; null until one has */
  history: PlanHistory | null;
  /** The account that answer was for: another account has another plan */
  userId: string | null;
}

/** How far back the plan reaches, as the last analytics answer said (see usePlanHistory) */
export const usePlanHistoryStore = create<PlanHistoryState>(() => ({
  history: null,
  userId: null,
}));

/** Called by the API client for every answer: remembers what it says about the plan */
export function noteRetention(response: Parameters<typeof retentionOf>[0]): void {
  const retention = retentionOf(response);
  if (!retention) return;
  const userId = useAuthStore.getState().user?.id ?? null;
  const known = usePlanHistoryStore.getState();
  if (
    known.userId === userId &&
    known.history?.days === retention.days &&
    known.history.earliestDate === retention.earliestDate
  ) {
    return;
  }
  usePlanHistoryStore.setState({
    history: { days: retention.days, earliestDate: retention.earliestDate },
    userId,
  });
}

/** A day as the notices about the history name it */
export const formatHistoryDay = (date: Date | string) => format(new Date(date), 'MMM d, yyyy');

/**
 * The period of a figure that has no date range of its own: the server counts
 * it over the whole history of the plan.
 */
export function historyLabel(history: Pick<PlanHistory, 'days'> | null): string {
  return history?.days ? `last ${history.days} days` : 'within your analytics history';
}

/** What to add to the notice of a download that starts later than the range asked for */
export function cutNotice({ days, earliestDate }: PlanHistory): string {
  const reach =
    days === null
      ? 'that is where the analytics history in your plan starts'
      : `your plan includes ${days} days of analytics history`;
  return `It starts on ${formatHistoryDay(earliestDate)}: ${reach}.`;
}
