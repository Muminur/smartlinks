'use client';

import { useState } from 'react';
import { motion } from 'framer-motion';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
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
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { InvoiceDownload } from '@/components/billing/InvoiceDownload';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import {
  getBillingHistory,
  getSubscription,
  getInvoice,
  retryPayment,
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

export default function BillingPage() {
  const [retryingPaymentId, setRetryingPaymentId] = useState<string | null>(null);
  const { toast } = useToast();
  const router = useRouter();

  // Fetch subscription data
  const { data: subscription, isLoading: isLoadingSubscription } = useQuery({
    queryKey: ['subscription'],
    queryFn: getSubscription,
    staleTime: 1000 * 60 * 5,
  });

  // Fetch billing history
  const {
    data: billingData,
    isLoading: isLoadingBilling,
    refetch: refetchBilling,
  } = useQuery({
    queryKey: ['billing-history'],
    queryFn: () => getBillingHistory({ limit: 20 }),
    staleTime: 1000 * 60 * 5,
  });

  const handleRetryPayment = async (paymentId: string) => {
    setRetryingPaymentId(paymentId);
    try {
      const result = await retryPayment(paymentId);
      if (result.checkoutUrl) {
        window.location.href = result.checkoutUrl;
      } else {
        toast({
          title: 'Payment Retry Initiated',
          description: 'Your payment is being processed.',
        });
        refetchBilling();
      }
    } catch (error) {
      toast({
        title: 'Retry Failed',
        description: 'Unable to retry payment. Please try again.',
        variant: 'destructive',
      });
    } finally {
      setRetryingPaymentId(null);
    }
  };

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  };

  const formatCurrency = (amount: number, currency: string = 'USD') => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
    }).format(amount);
  };

  const payments = billingData?.payments || [];

  return (
    <div className="space-y-8">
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
                  {subscription.planDetails?.price !== undefined && (
                    <p>
                      <span className="font-medium text-foreground">
                        {formatCurrency(subscription.planDetails.price)}
                      </span>{' '}
                      / month
                    </p>
                  )}
                  {subscription.startDate && (
                    <p>
                      Started: {formatDate(subscription.startDate)}
                    </p>
                  )}
                  {subscription.endDate && (
                    <p>
                      {subscription.autoRenew ? 'Renews' : 'Ends'}: {formatDate(subscription.endDate)}
                    </p>
                  )}
                </div>
              </div>
              <div className="flex gap-3">
                <Button variant="outline" asChild>
                  <a href="/dashboard/subscription">Manage Plan</a>
                </Button>
                {subscription.currentPlan !== 'enterprise' && (
                  <Button asChild>
                    <a href="/pricing">Upgrade</a>
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <div className="text-center py-8 text-muted-foreground">
              <p>Unable to load subscription information</p>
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
                          {formatCurrency(payment.amount, payment.currency)}
                        </p>
                        <div className="flex items-center gap-2 text-sm text-muted-foreground">
                          <CalendarIcon className="h-4 w-4" />
                          <span>{formatDate(payment.createdAt)}</span>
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
                            onClick={() => handleRetryPayment(payment._id)}
                            isLoading={retryingPaymentId === payment._id}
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
          ) : (
            <div className="text-center py-12">
              <DocumentTextIcon className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
              <h3 className="text-lg font-medium text-foreground mb-2">No payment history</h3>
              <p className="text-muted-foreground">
                Your payment history will appear here once you make a purchase.
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Quick Links */}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card className="hover:border-primary/50 transition-colors cursor-pointer" onClick={() => router.push('/dashboard/subscription')}>
          <CardContent className="flex items-center gap-4 pt-6">
            <div className="rounded-lg bg-primary/10 p-3">
              <CreditCardIcon className="h-6 w-6 text-primary" />
            </div>
            <div>
              <h3 className="font-medium text-foreground">Manage Subscription</h3>
              <p className="text-sm text-muted-foreground">Upgrade, downgrade, or cancel</p>
            </div>
          </CardContent>
        </Card>
        <Card className="hover:border-primary/50 transition-colors cursor-pointer" onClick={() => router.push('/pricing')}>
          <CardContent className="flex items-center gap-4 pt-6">
            <div className="rounded-lg bg-primary/10 p-3">
              <ArrowPathIcon className="h-6 w-6 text-primary" />
            </div>
            <div>
              <h3 className="font-medium text-foreground">Compare Plans</h3>
              <p className="text-sm text-muted-foreground">View all available plans</p>
            </div>
          </CardContent>
        </Card>
        <Card className="hover:border-primary/50 transition-colors cursor-pointer" onClick={() => router.push('/help/billing')}>
          <CardContent className="flex items-center gap-4 pt-6">
            <div className="rounded-lg bg-primary/10 p-3">
              <DocumentTextIcon className="h-6 w-6 text-primary" />
            </div>
            <div>
              <h3 className="font-medium text-foreground">Billing Help</h3>
              <p className="text-sm text-muted-foreground">FAQ and support</p>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
