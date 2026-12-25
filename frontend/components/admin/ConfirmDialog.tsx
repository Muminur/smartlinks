'use client';

import { useId, useState, type FormEvent, type ReactNode } from 'react';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/label';
import type { ApiError } from '@/lib/axios';
import { ActionError, isPermissionError, type DescribeError } from './feedback';

/**
 * Asks before a high-impact action. Mount it to open it, so that every use starts
 * with empty fields. It cannot be closed while the action is running.
 */
export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  destructive = true,
  typeToConfirm,
  canConfirm = true,
  isPending,
  error,
  describeError,
  onConfirm,
  onClose,
  children,
}: {
  title: string;
  /** The consequence, in plain words */
  description: ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  /** Text the user has to type before confirming */
  typeToConfirm?: string;
  /** False while the fields in `children` are incomplete */
  canConfirm?: boolean;
  isPending: boolean;
  error: ApiError | null;
  describeError?: DescribeError;
  onConfirm: () => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const [typed, setTyped] = useState('');
  const denied = isPermissionError(error);
  const ready =
    canConfirm &&
    !denied &&
    (typeToConfirm === undefined || typed.trim() === typeToConfirm);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (ready && !isPending) onConfirm();
  };

  return (
    <AlertDialog
      open
      onOpenChange={open => {
        if (!open && !isPending) onClose();
      }}
    >
      <AlertDialogContent className="max-h-[90vh] overflow-y-auto">
        <form onSubmit={handleSubmit} className="min-w-0 space-y-4">
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 break-words">{description}</div>
            </AlertDialogDescription>
          </AlertDialogHeader>

          <fieldset disabled={isPending} className="min-w-0 space-y-4">
            {children}
            {typeToConfirm !== undefined && (
              <div className="space-y-1.5">
                <Label htmlFor={id} className="block leading-normal">
                  Type{' '}
                  <strong className="break-all font-mono">
                    {typeToConfirm}
                  </strong>{' '}
                  to confirm
                </Label>
                <Input
                  id={id}
                  value={typed}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  onChange={event => setTyped(event.target.value)}
                />
              </div>
            )}
          </fieldset>

          <ActionError error={error} describe={describeError} />

          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={isPending}>
              {denied ? 'Close' : 'Cancel'}
            </AlertDialogCancel>
            <Button
              type="submit"
              variant={destructive ? 'destructive' : 'default'}
              disabled={!ready}
              isLoading={isPending}
            >
              {confirmLabel}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** What an action did, when that needs more than a short message */
export function ResultDialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <AlertDialog open onOpenChange={open => !open && onClose()}>
      <AlertDialogContent className="max-h-[90vh] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 break-words">{children}</div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Close</AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
