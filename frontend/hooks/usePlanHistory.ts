import { useMemo } from 'react';
import { usePlanHistoryStore } from '@/lib/analytics-retention';
import { useAuthStore } from '@/stores/auth-store';

/**
 * How far back the analytics of the signed-in account reach: the days in its
 * plan and the first moment they include. Null until an analytics answer has
 * said it, and for a plan without a limit.
 */
export function usePlanHistory(): { days: number; earliest: Date } | null {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  // What was said to another account does not hold for this one
  const history = usePlanHistoryStore((state) => (state.userId === userId ? state.history : null));
  return useMemo(
    () =>
      history && history.days !== null
        ? { days: history.days, earliest: new Date(history.earliestDate) }
        : null,
    [history]
  );
}
