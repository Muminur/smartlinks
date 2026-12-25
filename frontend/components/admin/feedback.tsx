'use client';

import type { ReactNode } from 'react';
import { AlertTriangle, Lock } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import type { ApiError } from '@/lib/axios';
import { cn } from '@/lib/utils';

/** The permission named in "Access denied. Required permission: users:ban" */
const getMissingPermission = (error: ApiError): string | null =>
  error.status === 403
    ? (/Required permission: ([\w:]+)/.exec(error.message)?.[1] ?? null)
    : null;

/** True when the account may not do this at all, so repeating the request is pointless */
export const isPermissionError = (error: ApiError | null): boolean =>
  error !== null && getMissingPermission(error) !== null;

export type DescribeError = (
  error: ApiError
) => { title: string; text: ReactNode } | null;

function describe(error: ApiError): {
  title: string;
  text: ReactNode;
  denied: boolean;
} {
  const permission = getMissingPermission(error);
  if (permission) {
    return {
      denied: true,
      title: 'You do not have permission',
      text: (
        <>
          Your admin account lacks the permission{' '}
          <code className="font-mono">{permission}</code>. A super admin can
          grant it.
        </>
      ),
    };
  }
  if (error.status === 403) {
    return { denied: true, title: 'Not allowed', text: error.message };
  }
  return {
    denied: false,
    title: error.status === 404 ? 'Not found' : 'Something went wrong',
    text: error.message,
  };
}

/** Why a page or section could not be loaded */
export function LoadError({
  error,
  onRetry,
}: {
  error: ApiError;
  onRetry: () => void;
}) {
  const { title, text, denied } = describe(error);
  const Icon = denied ? Lock : AlertTriangle;
  return (
    <div
      role="alert"
      className="flex flex-col items-center gap-3 rounded-lg border border-border px-4 py-12 text-center"
    >
      <Icon className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
      <p className="font-semibold">{title}</p>
      <p className="max-w-md break-words text-sm text-muted-foreground">
        {text}
      </p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        {denied ? 'Check again' : 'Try again'}
      </Button>
    </div>
  );
}

/** Why an action failed */
export function ActionError({
  error,
  describe: describeOwn,
  className,
}: {
  error: ApiError | null;
  /** Better words for errors with a special meaning here; null for the others */
  describe?: DescribeError;
  className?: string;
}) {
  if (!error) return null;
  const { title, text } = describeOwn?.(error) ?? describe(error);
  return (
    <div
      role="alert"
      className={cn(
        'rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200',
        className
      )}
    >
      <p className="font-medium">{title}</p>
      <p className="break-words">{text}</p>
      {error.status === undefined && (
        <p className="mt-1">
          The server did not confirm the result. The action may still have been
          carried out, so check before trying again.
        </p>
      )}
    </div>
  );
}
