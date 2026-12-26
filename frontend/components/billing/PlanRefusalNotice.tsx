import Link from 'next/link';
import { AlertTriangle } from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { cn } from '@/lib/utils';
import { errorWithWait } from '@/lib/utils/format-wait';
import { PLANS_PATH, isPlanRefusal } from '@/lib/plan-refusal';

/** The way from a refusal by the plan to the plans */
export function PlansLink({ className }: { className?: string }) {
  return (
    <Link
      href={PLANS_PATH}
      className={cn(
        'whitespace-nowrap rounded font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        className
      )}
    >
      See plans
    </Link>
  );
}

/**
 * What the server answered when the plan did not allow a request, with the way
 * to the plans. Stands inside the dialog or page where the request was made,
 * because a notification outside an open dialog cannot be reached by keyboard.
 */
export function PlanRefusalNotice({ message, className }: { message: string; className?: string }) {
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col gap-3 rounded-lg border border-yellow-200 bg-yellow-50 p-4 text-sm text-yellow-800 dark:border-yellow-800 dark:bg-yellow-950 dark:text-yellow-200 sm:flex-row sm:items-start sm:justify-between',
        className
      )}
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden="true" />
        <p>{message}</p>
      </div>
      <PlansLink className="pl-7 sm:pl-0" />
    </div>
  );
}

/**
 * Why the server refused a request, shown where the request was made. A refusal
 * by the plan comes with the way to the plans. Renders nothing without an error.
 */
export function RequestRefusal({
  error,
  fallback,
  className,
}: {
  error: unknown;
  fallback: string;
  className?: string;
}) {
  if (!error) return null;
  const message = errorWithWait(error, fallback);
  return isPlanRefusal(error) ? (
    <PlanRefusalNotice message={message} className={className} />
  ) : (
    <Alert variant="error" role="alert" className={className}>
      {message}
    </Alert>
  );
}
