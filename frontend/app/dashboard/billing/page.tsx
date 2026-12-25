'use client';

import { Suspense, useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  CreditCardIcon,
  DocumentTextIcon,
  CalendarIcon,
  ArrowPathIcon,
  CheckCircleIcon,
  ExclamationCircleIcon,
  ClockIcon,
  XCircleIcon,
} from '@heroicons/react/24/outline';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/Button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { InvoiceDownload } from '@/components/billing/InvoiceDownload';
import { useCheckoutRedirect } from '@/components/billing/PaymentForm';
import {
  PaymentNotifications,
  usePaymentNotifications,
  type BillingNotification,
} from '@/components/billing/PaymentNotifications';
import { cn } from '@/lib/utils';
import {
  billingKeys,
  describeBillingError,
  formatBillingDate,
  formatMoney,
  formatPlanPrice,
  getBillingHistory,
  getInvoice,
  getSubscription,
  invalidateBilling,
  retryPayment,
  verifyPayment,
  type Payment,
} from '@/lib/api/billing';

const statusConfig = {
  completed: {
    icon: CheckCircleIcon,
    label: 'Completed',
    color: 'bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300',
  },
  pending: {
    icon: ClockIcon,
    label: 'Pending',
    color: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900 dark:text-yellow-300',
  },
  failed: {
    icon: ExclamationCircleIcon,
    label: 'Failed',
    color: 'bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300',
  },
  refunded: {
    icon: ArrowPathIcon,
    label: 'Refunded',
    color: 'bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300',
  },
  cancelled: {
    icon: XCircleIcon,
    label: 'Cancelled',
    color: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
  },
};

const quickLinks = [
  {
    href: '/dashboard/subscription',
    icon: CreditCardIcon,
    title: 'Manage Subscription',
    description: 'Upgrade, downgrade, or cancel',
  },
  {
    href: '/dashboard/subscription?tab=plans',
    icon: ArrowPathIcon,
    title: 'Compare Plans',
    description: 'View all available plans',
  },
  {
    href: '/#faq',
    icon: DocumentTextIcon,
    title: 'Billing Help',
    description: 'Frequently asked questions',
  },
];

/** How often to ask about a payment that is still pending */
const VERIFY_DELAYS_MS = [2000, 4000, 8000, 16000];

/** What the gateway's redirect back to this page says; it is a claim, not a confirmation */
function readReturn(params: URLSearchParams): {
  payment: string | null;
  transactionId: string | null;
} {
  const transactionId = params.get('transactionId');
  return {
    payment: params.get('payment'),
    transactionId:
      transactionId && /^[A-Za-z0-9_-]{1,100}$/.test(transactionId) ? transactionId : null,
  };
}

function describeVerified(payment: Payment): Omit<BillingNotification, 'id' | 'action'> {
  const amount = formatMoney(payment.amount, payment.currency);
  switch (payment.status) {
    case 'completed':
      return {
        type: 'success',
        title: 'Payment confirmed',
        message: `We received your payment of ${amount}. Your plan is up to date.`,
      };
    case 'pending':
      return {
        type: 'info',
        title: 'Your payment is still being processed',
        message:
          'This can take a few minutes. Your plan changes as soon as the payment is confirmed; please do not pay again.',
      };
    case 'refunded':
      return {
        type: 'info',
        title: 'Payment refunded',
        message: `Your payment of ${amount} was refunded.`,
      };
    default:
      return {
        type: 'error',
        title: 'Payment not completed',
        message: `Your payment of ${amount} was not successful and your plan has not changed.`,
      };
  }
}

/** Asks the server about a payment, and again a few times while it is pending */
function useVerification(transactionId: string | null) {
  const queryClient = useQueryClient();
  const queryKey = billingKeys.verification(transactionId ?? '');
  const query = useQuery({
    queryKey,
    queryFn: () => verifyPayment(transactionId ?? ''),
    enabled: transactionId !== null,
    // Every request counts towards the payment rate limit
    retry: false,
    staleTime: Infinity,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    refetchInterval: ({ state }) =>
      state.status === 'success' && state.data?.status === 'pending'
        ? (VERIFY_DELAYS_MS[state.dataUpdateCount - 1] ?? false)
        : false,
  });
  return {
    ...query,
    dataUpdateCount: queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0,
  };
}

/** Confirms the payment the user has just returned from and describes the outcome */
function usePaymentReturn(): BillingNotification[] {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  // Kept in state because the parameters are removed from the URL
  const [{ payment, transactionId }] = useState(() =>
    readReturn(new URLSearchParams(searchParams))
  );
  const shouldVerify = payment === 'success' && transactionId !== null;

  const { data, error, isFetching, isFetched, dataUpdateCount, refetch } =
    useVerification(shouldVerify ? transactionId : null);

  // Until the first answer the URL still allows a reload to verify the payment
  const canCleanUrl = payment !== null && (!shouldVerify || isFetched);
  useEffect(() => {
    if (canCleanUrl) router.replace('/dashboard/billing', { scroll: false });
  }, [canCleanUrl, router]);

  const status = data?.status;
  useEffect(() => {
    if (status) void invalidateBilling(queryClient);
  }, [status, queryClient]);

  const id = 'payment-return';
  if (payment === 'cancelled') {
    return [
      {
        id,
        type: 'info',
        title: 'Checkout cancelled',
        message: 'You left the payment page before paying. Your plan has not changed.',
      },
    ];
  }
  if (payment !== 'success') return [];
  if (!transactionId) {
    return [
      {
        id,
        type: 'warning',
        title: 'We could not identify your payment',
        message: 'Its status will appear in the payment history below.',
      },
    ];
  }

  const isPolling =
    !error && status === 'pending' && dataUpdateCount <= VERIFY_DELAYS_MS.length;
  if (isFetching || isPolling || (!data && !error)) {
    return [
      {
        id,
        type: 'info',
        title: 'Confirming your payment…',
        message: 'We are checking the payment with the payment provider.',
      },
    ];
  }
  const checkAgain = { label: 'Check again', onClick: () => void refetch() };
  if (error || !data) {
    return [
      {
        id,
        type: 'warning',
        title: 'We could not confirm your payment yet',
        message: `${describeBillingError(error).message} If you have paid, please do not pay again.`,
        action: checkAgain,
      },
    ];
  }
  return [
    { id, ...describeVerified(data), action: status === 'pending' ? checkAgain : undefined },
  ];
}

function BillingContent() {
  const [page, setPage] = useState(1);
  const queryClient = useQueryClient();
  const { isRedirecting, redirect } = useCheckoutRedirect();
  const { notifications, notify, dismissNotification } = usePaymentNotifications();
  const returnNotifications = usePaymentReturn();

  // Fetch subscription data
  const {
    data: subscription,
    isLoading: isLoadingSubscription,
    refetch: refetchSubscription,
  } = useQuery({
    queryKey: billingKeys.subscription,
    queryFn: getSubscription,
    staleTime: 1000 * 60 * 2,
  });

  // Fetch billing history
  const {
    data: billingData,
    isLoading: isLoadingBilling,
    isPlaceholderData,
    refetch: refetchBilling,
  } = useQuery({
    queryKey: billingKeys.historyPage(page),
    queryFn: () => getBillingHistory({ page, limit: 20 }),
    staleTime: 1000 * 60 * 5,
    placeholderData: keepPreviousData,
  });

  const retryMutation = useMutation({
    mutationFn: async (paymentId: string) => {
      const { checkoutUrl } = await retryPayment(paymentId);
      redirect(checkoutUrl);
    },
    // Each call creates a payment, so it must not be repeated automatically
    retry: false,
    onError: (error) => {
      const { kind, title, message } = describeBillingError(error);
      notify({
        type: kind === 'gateway-unavailable' ? 'warning' : 'error',
        title: kind === 'other' ? 'Could not start the payment' : title,
        message,
      });
    },
    onSettled: () => invalidateBilling(queryClient),
  });

  const startDate = formatBillingDate(subscription?.startDate);
  const endDate = formatBillingDate(subscription?.endDate);
  const pages = billingData?.pagination.pages ?? 1;
  const payments = billingData?.payments || [];

  return (
    <div className="space-y-8">
      <PaymentNotifications notifications={returnNotifications} />
      <PaymentNotifications notifications={notifications} onDismiss={dismissNotification} />

      {/* Header */}
      <div>
        <h1 className="text-3xl font-bold">Billing</h1>
        <p className="text-muted-foreground mt-1">
          Manage your billing information and view payment history
        </p>
      </div>

      {/* Current Plan Overview */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CreditCardIcon className="h-5 w-5 text-primary" />
            Current Plan
          </CardTitle>
        </CardHeader>
        <CardContent>
          {isLoadingSubscription ? (
            <div className="space-y-3">
              <Skeleton className="h-8 w-32" />
              <Skeleton className="h-4 w-48" />
              <Skeleton className="h-4 w-36" />
            </div>
          ) : subscription ? (
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
              <div>
                <div className="flex items-center gap-3 mb-2">
                  <h3 className="text-2xl font-bold text-foreground capitalize">
                    {subscription.planDetails?.name || subscription.currentPlan} Plan
                  </h3>
                  <Badge
                    className={cn(
                      subscription.isActive
                        ? 'bg-green-500'
                        : 'bg-gray-500'
                    )}
                  >
                    {subscription.isActive ? 'Active' : 'Inactive'}
                  </Badge>
                </div>
                <div className="space-y-1 text-sm text-muted-foreground">
                  {subscription.planDetails && (
                    <p className="font-medium text-foreground">
                      {formatPlanPrice(subscription.planDetails)}
                    </p>
                  )}
                  {startDate && <p>Started: {startDate}</p>}
                  {endDate && (
                    <p>
                      {subscription.autoRenew
                        ? 'Renews'
                        : subscription.isActive
                          ? 'Ends'
                          : 'Ended'}
                      : {endDate}
                    </p>
                  )}
                </div>
              </div>
              <div className="flex gap-3">
                <Link
                  href="/dashboard/subscription"
                  className={buttonVariants({ variant: 'outline' })}
                >
                  Manage Plan
                </Link>
                {subscription.currentPlan !== 'enterprise' && (
                  <Link href="/dashboard/subscription?tab=plans" className={buttonVariants()}>
                    Upgrade
                  </Link>
                )}
              </div>
            </div>
          ) : (
            <div role="alert" className="space-y-3 text-center py-8 text-muted-foreground">
              <p>Unable to load subscription information</p>
              <Button variant="outline" size="sm" onClick={() => refetchSubscription()}>
                Try again
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Payment History */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <DocumentTextIcon className="h-5 w-5 text-primary" />
            Payment History
          </CardTitle>
          <CardDescription>
            View and download invoices for all your payments
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoadingBilling ? (
            <div className="space-y-4">
              {[1, 2, 3].map((i) => (
                <div key={i} className="flex items-center justify-between p-4 border rounded-lg">
                  <div className="space-y-2">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-3 w-24" />
                  </div>
                  <div className="flex items-center gap-4">
                    <Skeleton className="h-6 w-20" />
                    <Skeleton className="h-8 w-24" />
                  </div>
                </div>
              ))}
            </div>
          ) : payments.length > 0 ? (
            <div className="space-y-3">
              {payments.map((payment, index) => {
                const config = statusConfig[payment.status];
                const isRetrying =
                  (retryMutation.isPending || isRedirecting) &&
                  retryMutation.variables === payment._id;
                const StatusIcon = config.icon;

                return (
                  <motion.div
                    key={payment._id}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: index * 0.05 }}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-lg border border-border hover:border-primary/30 transition-colors"
                  >
                    <div className="flex items-center gap-4">
                      <div
                        className={cn(
                          'flex items-center justify-center h-10 w-10 rounded-full',
                          payment.status === 'completed' && 'bg-green-100 dark:bg-green-900',
                          payment.status === 'pending' && 'bg-yellow-100 dark:bg-yellow-900',
                          payment.status === 'failed' && 'bg-red-100 dark:bg-red-900',
                          payment.status === 'refunded' && 'bg-blue-100 dark:bg-blue-900',
                          payment.status === 'cancelled' && 'bg-gray-100 dark:bg-gray-800'
                        )}
                      >
                        <StatusIcon
                          className={cn(
                            'h-5 w-5',
                            payment.status === 'completed' && 'text-green-600 dark:text-green-400',
                            payment.status === 'pending' && 'text-yellow-600 dark:text-yellow-400',
                            payment.status === 'failed' && 'text-red-600 dark:text-red-400',
                            payment.status === 'refunded' && 'text-blue-600 dark:text-blue-400',
                            payment.status === 'cancelled' && 'text-gray-600 dark:text-gray-400'
                          )}
                        />
                      </div>
                      <div>
                        <p className="font-medium text-foreground">
                          {formatMoney(payment.amount, payment.currency)}
                          {typeof payment.planId === 'object' && payment.planId && (
                            <span className="font-normal text-muted-foreground">
                              {' '}
                              for {payment.planId.name}
                            </span>
                          )}
                        </p>
                        <div className="flex items-center gap-2 text-sm text-muted-foreground">
                          <CalendarIcon className="h-4 w-4" />
                          <span>{formatBillingDate(payment.createdAt) ?? 'Date unknown'}</span>
                          {payment.invoiceNumber && (
                            <>
                              <span className="text-border">|</span>
                              <span>#{payment.invoiceNumber}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 ml-14 sm:ml-0">
                      <Badge className={config.color}>
                        {config.label}
                      </Badge>
                      <div className="flex gap-2">
                        {payment.status === 'failed' && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => retryMutation.mutate(payment._id)}
                            isLoading={isRetrying}
                            disabled={retryMutation.isPending || isRedirecting}
                            className="gap-1"
                          >
                            <ArrowPathIcon className="h-4 w-4" />
                            Retry
                          </Button>
                        )}
                        <InvoiceDownload
                          payment={payment}
                          onFetchInvoice={getInvoice}
                        />
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </div>
          ) : !billingData ? (
            <div role="alert" className="space-y-3 py-12 text-center text-muted-foreground">
              <p>Unable to load your payment history</p>
              <Button variant="outline" size="sm" onClick={() => refetchBilling()}>
                Try again
              </Button>
            </div>
          ) : (
            <div className="text-center py-12">
              <DocumentTextIcon className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
              <h3 className="text-lg font-medium text-foreground mb-2">No payment history</h3>
              <p className="text-muted-foreground">
                Your payment history will appear here once you make a purchase.
              </p>
            </div>
          )}
          {pages > 1 && (
            <nav
              aria-label="Payment history pages"
              className="mt-6 flex flex-wrap items-center justify-between gap-4"
            >
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPage(page - 1)}
                disabled={page <= 1 || isPlaceholderData}
              >
                Previous
              </Button>
              <span className="text-sm text-muted-foreground" aria-live="polite">
                Page {page} of {pages}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPage(page + 1)}
                disabled={page >= pages || isPlaceholderData}
              >
                Next
              </Button>
            </nav>
          )}
        </CardContent>
      </Card>

      {/* Quick Links */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {quickLinks.map(({ href, icon: Icon, title, description }) => (
          <Link
            key={href}
            href={href}
            className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Card className="h-full hover:border-primary/50 transition-colors">
              <CardContent className="flex items-center gap-4 pt-6">
                <div className="rounded-lg bg-primary/10 p-3">
                  <Icon className="h-6 w-6 text-primary" aria-hidden="true" />
                </div>
                <div>
                  <h3 className="font-medium text-foreground">{title}</h3>
                  <p className="text-sm text-muted-foreground">{description}</p>
                </div>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  );
}

export default function BillingPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <BillingContent />
    </Suspense>
  );
}
