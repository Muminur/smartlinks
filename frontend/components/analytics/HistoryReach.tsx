'use client';

import { PlansLink } from '@/components/billing/PlanRefusalNotice';
import { usePlanHistory } from '@/hooks/usePlanHistory';
import { formatHistoryDay, LONGEST_HISTORY_DAYS } from '@/lib/analytics-retention';
import { cn } from '@/lib/utils';

/**
 * States how far back the analytics of the account reach. The way to the plans
 * is offered only while there is a plan with a longer history.
 */
export function HistoryReach({ className }: { className?: string }) {
  const history = usePlanHistory();
  if (!history) return null;

  return (
    <p className={cn('text-sm text-muted-foreground', className)}>
      Your plan includes {history.days} days of analytics history, back to{' '}
      {formatHistoryDay(history.earliest)}.{' '}
      {history.days < LONGEST_HISTORY_DAYS && <PlansLink className="text-foreground" />}
    </p>
  );
}

/** Says that figures begin later than a range does, when it starts before the history of the plan */
export function HistoryCut({ start, className }: { start: Date; className?: string }) {
  const history = usePlanHistory();
  if (!history || start >= history.earliest) return null;

  return (
    <p role="status" className={cn('text-sm text-yellow-700 dark:text-yellow-300', className)}>
      Figures begin on {formatHistoryDay(history.earliest)}: the chosen range starts before the
      analytics history in your plan.
    </p>
  );
}
