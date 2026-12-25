'use client';

import { useCallback, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils';

export interface BillingNotification {
  id: string;
  type: 'success' | 'error' | 'warning' | 'info';
  title: string;
  message: string;
  action?: { label: string; onClick: () => void };
}

export interface PaymentNotificationsProps {
  notifications: BillingNotification[];
  /** Without it the notifications cannot be closed */
  onDismiss?: (id: string) => void;
}

const styles = {
  success: {
    icon: CheckCircle2,
    label: 'Success',
    className:
      'border-green-200 bg-green-50 text-green-800 dark:border-green-800 dark:bg-green-950 dark:text-green-200',
  },
  error: {
    icon: XCircle,
    label: 'Error',
    className:
      'border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200',
  },
  warning: {
    icon: AlertTriangle,
    label: 'Warning',
    className:
      'border-yellow-200 bg-yellow-50 text-yellow-800 dark:border-yellow-800 dark:bg-yellow-950 dark:text-yellow-200',
  },
  info: {
    icon: Info,
    label: 'Information',
    className:
      'border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-200',
  },
};

export function PaymentNotifications({ notifications, onDismiss }: PaymentNotificationsProps) {
  if (notifications.length === 0) return null;

  return (
    <div className="space-y-3">
      {notifications.map(({ id, type, title, message, action }) => {
        const { icon: Icon, label, className } = styles[type];
        return (
          <div
            key={id}
            role={type === 'error' ? 'alert' : 'status'}
            className={cn('flex items-start gap-3 rounded-lg border p-4', className)}
          >
            <Icon className="h-5 w-5 flex-shrink-0" aria-label={label} role="img" />
            <div className="flex-1 space-y-1">
              <p className="font-medium">{title}</p>
              <p className="text-sm">{message}</p>
              {action && (
                <Button variant="outline" size="sm" className="mt-2" onClick={action.onClick}>
                  {action.label}
                </Button>
              )}
            </div>
            {onDismiss && (
              <button
                type="button"
                onClick={() => onDismiss(id)}
                aria-label={`Dismiss: ${title}`}
                className="rounded-md p-1 hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function usePaymentNotifications(initial: BillingNotification[] = []) {
  const [notifications, setNotifications] = useState(initial);
  const nextId = useRef(0);

  const dismissNotification = useCallback((id: string) => {
    setNotifications((current) => current.filter((item) => item.id !== id));
  }, []);

  const notify = useCallback((notification: Omit<BillingNotification, 'id'>) => {
    const id = `notification-${nextId.current++}`;
    setNotifications((current) => [
      { ...notification, id },
      // The newest message about something replaces the previous one
      ...current.filter((item) => item.title !== notification.title),
    ]);
  }, []);

  return { notifications, notify, dismissNotification };
}
