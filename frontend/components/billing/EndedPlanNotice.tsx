import type { ReactNode } from 'react';
import { Info } from 'lucide-react';
import { formatBillingDate, type Subscription } from '@/lib/api/billing';
import { cn } from '@/lib/utils';

/**
 * Tells a user whose paid plan or trial is over that it ended and which plan
 * applies now. The server reports this for as long as the account is still
 * stored with the plan that ended; otherwise nothing is rendered.
 */
export function EndedPlanNotice({
  subscription,
  action,
  className,
}: {
  subscription: Subscription;
  /** What the user can do about it here, e.g. a way to the plans */
  action?: ReactNode;
  className?: string;
}) {
  const ended = subscription.endedPlan;
  if (!ended) return null;

  const date = formatBillingDate(ended.endedAt);
  const current = subscription.planDetails?.name ?? 'Free';

  return (
    <div
      role="status"
      className={cn(
        'flex flex-col gap-3 rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm text-blue-900 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-100 sm:flex-row sm:items-center sm:justify-between',
        className
      )}
    >
      <div className="flex items-start gap-3">
        <Info className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden="true" />
        <p>
          Your {ended.name} {ended.wasTrial ? 'trial' : 'plan'} ended{date ? ` on ${date}` : ''}.
          You are on the {current} plan now.
        </p>
      </div>
      {action}
    </div>
  );
}
