'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { motion } from 'framer-motion';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  SparklesIcon,
  ArrowTrendingUpIcon,
  CalendarDaysIcon,
  ShieldCheckIcon,
  ExclamationTriangleIcon,
  CheckCircleIcon,
  MinusCircleIcon,
} from '@heroicons/react/24/outline';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PlanSelector } from '@/components/billing/PlanSelector';
import { PaymentForm, useCheckoutRedirect } from '@/components/billing/PaymentForm';
import { PlanChange } from '@/components/billing/PlanChange';
import { UsageQuota } from '@/components/billing/UsageQuota';
import { AutoRenewDialog, BillingSettings } from '@/components/billing/BillingSettings';
import { EndedPlanNotice } from '@/components/billing/EndedPlanNotice';
import {
  PaymentNotifications,
  usePaymentNotifications,
  type BillingNotification,
} from '@/components/billing/PaymentNotifications';
import { cn } from '@/lib/utils';
import {
  billingKeys,
  calculateProration,
  cancelSubscription,
  createCheckout,
  describeBillingError,
  downgradePlan,
  formatBillingDate,
  formatPlanPrice,
  getCurrentSubscription,
  getPlans,
  getQuotaWarnings,
  getUsageStats,
  invalidateBilling,
  listFeatures,
  reactivateSubscription,
  TIER_ORDER,
  updatePaymentMethod,
  upgradePlan,
  type BillingDetails,
  type PaidTier,
  type Plan,
  type Proration,
  type Subscription,
} from '@/lib/api/billing';

const TABS = ['overview', 'plans', 'usage', 'settings'];

/** The plan being bought or changed to, and the dialog that is open for it */
interface PlanSelection {
  plan: Plan;
  step: 'payment' | 'change';
  proration?: Proration;
}

/** Links to this page may ask for a tab (`?tab=`) or a plan change (`?action=&tier=`) */
function readRequest(params: URLSearchParams): {
  tab: string;
  notifications: BillingNotification[];
} {
  const action = params.get('action');
  if (action === 'upgrade' || action === 'downgrade') {
    const tier = TIER_ORDER.find((name) => name === params.get('tier'));
    const message = tier
      ? `Choose the ${tier} plan below to continue.`
      : 'Choose a plan below to continue.';
    return {
      tab: 'plans',
      notifications: [{ id: 'requested-action', type: 'info', title: 'Select a plan', message }],
    };
  }
  const tab = params.get('tab');
  return { tab: tab && TABS.includes(tab) ? tab : 'overview', notifications: [] };
}

function renewalText(subscription: Subscription): string {
  const endDate = formatBillingDate(subscription.endDate);
  if (subscription.currentPlan === 'free') return 'No renewal date';
  if (subscription.isTrial) return endDate ? `Trial ends on ${endDate}` : 'Trial';
  if (subscription.autoRenew) return endDate ? `Auto-renews on ${endDate}` : 'Auto-renews';
  return endDate ? `Ends on ${endDate}` : 'Does not renew';
}

function LoadError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div role="alert" className="space-y-3 py-8 text-center text-muted-foreground">
      <p>Unable to load {what}</p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

function SubscriptionContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { isRedirecting, redirect } = useCheckoutRedirect();

  const [request] = useState(() => readRequest(new URLSearchParams(searchParams)));
  const { notifications, notify, dismissNotification } = usePaymentNotifications(
    request.notifications
  );
  const [activeTab, setActiveTab] = useState(request.tab);
  const [selection, setSelection] = useState<PlanSelection | null>(null);
  const [isReactivating, setIsReactivating] = useState(false);
  const [isGatewayUnavailable, setIsGatewayUnavailable] = useState(false);

  // The parameters were read into state above; a reload must not repeat them
  const hasParams = searchParams.toString() !== '';
  useEffect(() => {
    if (hasParams) router.replace('/dashboard/subscription', { scroll: false });
  }, [hasParams, router]);

  const subscriptionQuery = useQuery({
    queryKey: billingKeys.subscription,
    queryFn: getCurrentSubscription,
    staleTime: 1000 * 60 * 2,
  });
  const plansQuery = useQuery({
    queryKey: billingKeys.plans,
    queryFn: getPlans,
    staleTime: 1000 * 60 * 10,
  });
  const usageQuery = useQuery({
    queryKey: billingKeys.usage,
    queryFn: getUsageStats,
    staleTime: 1000 * 60 * 2,
  });
  const { data: quotaData } = useQuery({
    queryKey: billingKeys.warnings,
    queryFn: getQuotaWarnings,
    staleTime: 1000 * 60 * 2,
  });

  const subscription = subscriptionQuery.data;
  const plans = plansQuery.data;
  const usage = usageQuery.data;

  // The open dialog shows the error itself; the page keeps the lasting 503 notice.
  // Never retried automatically: these calls create payments or change the plan.
  const mutationDefaults = {
    retry: false,
    onError: (error: unknown) => {
      if (describeBillingError(error).kind === 'gateway-unavailable') {
        setIsGatewayUnavailable(true);
      }
    },
  };

  const announce = (title: string, message: string) => {
    notify({ type: 'success', title, message });
    return invalidateBilling(queryClient);
  };

  const checkoutMutation = useMutation({
    ...mutationDefaults,
    mutationFn: async ({ plan, details }: { plan: Plan; details?: BillingDetails }) => {
      const checkout = await createCheckout({
        planId: plan._id,
        billingDetails: details,
        cancelUrl: `${window.location.origin}/dashboard/billing?payment=cancelled`,
      });
      redirect(checkout.checkoutUrl);
    },
    // A pending payment now exists
    onSuccess: () => invalidateBilling(queryClient),
  });

  const upgradeMutation = useMutation({
    ...mutationDefaults,
    mutationFn: async (targetTier: PaidTier) => {
      const result = await upgradePlan({ targetTier });
      // Nothing is paid or upgraded yet: the user has to pay at the gateway first
      if (result.requiresPayment) redirect(result.checkoutUrl);
      return result;
    },
    onSuccess: (result) => {
      if (result.requiresPayment) return invalidateBilling(queryClient);
      setSelection(null);
      return announce('Upgrade successful', result.message);
    },
  });

  const downgradeMutation = useMutation({
    ...mutationDefaults,
    mutationFn: downgradePlan,
    onSuccess: (result) => {
      setSelection(null);
      return announce('Downgrade scheduled', result.message);
    },
  });

  const cancelMutation = useMutation({
    ...mutationDefaults,
    mutationFn: (reason: string) =>
      cancelSubscription({ immediate: false, ...(reason && { reason }) }),
    onSuccess: (result) => announce('Subscription cancelled', result.message),
  });

  const reactivateMutation = useMutation({
    ...mutationDefaults,
    mutationFn: reactivateSubscription,
    onSuccess: (result) => announce('Subscription reactivated', result.message),
  });

  const paymentMethodMutation = useMutation({
    ...mutationDefaults,
    mutationFn: updatePaymentMethod,
    onSuccess: () => invalidateBilling(queryClient),
  });

  const prorationMutation = useMutation({ mutationFn: calculateProration, retry: false });

  // Nothing is credited for a trial, so any paid plan is a new purchase. A plan
  // that has ended is reported as the free plan, from which every paid plan is one.
  const canBuyCurrentPlan = Boolean(subscription?.isTrial);

  const handleSelectPlan = async (plan: Plan) => {
    if (!subscription) return;
    const tier = plan.tier;
    checkoutMutation.reset();
    upgradeMutation.reset();
    downgradeMutation.reset();

    const isUpgrade = TIER_ORDER.indexOf(tier) > TIER_ORDER.indexOf(subscription.currentPlan);
    if (tier === 'free' || !(isUpgrade || canBuyCurrentPlan)) {
      setSelection({ plan, step: 'change' });
      return;
    }
    try {
      const proration = await prorationMutation.mutateAsync(tier);
      setSelection({ plan, proration, step: 'payment' });
    } catch {
      // Continue without a preview; the payment page shows the amount
      setSelection({ plan, step: isUpgrade ? 'change' : 'payment' });
    }
  };

  const closeSelection = () => setSelection(null);
  const isChangingPlan =
    checkoutMutation.isPending ||
    upgradeMutation.isPending ||
    downgradeMutation.isPending ||
    isRedirecting;

  const selectionError =
    checkoutMutation.error ?? upgradeMutation.error ?? downgradeMutation.error;
  const errorText = selectionError ? describeBillingError(selectionError).message : undefined;

  const currentPlanTier = subscription?.currentPlan ?? 'free';
  const canReactivate =
    subscription !== undefined &&
    currentPlanTier !== 'free' &&
    !subscription.autoRenew &&
    !subscription.isTrial;
  const endDate = formatBillingDate(subscription?.endDate);
  const trialEndDate = formatBillingDate(subscription?.trialEndsAt);

  const gatewayNotice = describeBillingError({ status: 503 });

  return (
    <div className="space-y-8">
      {/* Notifications */}
      {isGatewayUnavailable && (
        <PaymentNotifications
          notifications={[
            {
              id: 'gateway-unavailable',
              type: 'warning',
              title: gatewayNotice.title,
              message: gatewayNotice.message,
            },
          ]}
        />
      )}
      <PaymentNotifications notifications={notifications} onDismiss={dismissNotification} />

      {/* Header */}
      <div>
        <h1 className="text-3xl font-bold">Subscription</h1>
        <p className="text-muted-foreground mt-1">
          Manage your subscription, usage, and billing settings
        </p>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="grid w-full grid-cols-4">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="plans">Plans</TabsTrigger>
          <TabsTrigger value="usage">Usage</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>

        {/* Overview Tab */}
        <TabsContent value="overview" className="space-y-6 mt-6">
          {/* Current Plan Card */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <SparklesIcon className="h-5 w-5 text-primary" aria-hidden="true" />
                Current Plan
              </CardTitle>
            </CardHeader>
            <CardContent>
              {subscription ? (
                <div className="space-y-6">
                  <EndedPlanNotice
                    subscription={subscription}
                    action={
                      <Button variant="outline" size="sm" onClick={() => setActiveTab('plans')}>
                        See plans
                      </Button>
                    }
                  />
                  <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-3 mb-2">
                        <h2 className="text-3xl font-bold text-foreground capitalize">
                          {subscription.planDetails?.name || currentPlanTier}
                        </h2>
                        {subscription.isTrial && <Badge className="bg-purple-500">Trial</Badge>}
                        <Badge className="bg-green-500">Active</Badge>
                      </div>
                      <p className="text-muted-foreground">
                        {subscription.planDetails && (
                          <>
                            <span className="text-foreground font-semibold">
                              {formatPlanPrice(subscription.planDetails)}
                            </span>
                            {' - '}
                          </>
                        )}
                        {renewalText(subscription)}
                      </p>
                    </div>
                    <div className="flex gap-3">
                      {canReactivate && (
                        <Button variant="outline" onClick={() => setIsReactivating(true)}>
                          Reactivate
                        </Button>
                      )}
                      <Button onClick={() => setActiveTab('plans')}>
                        {currentPlanTier === 'enterprise' ? 'Manage Plan' : 'Upgrade'}
                      </Button>
                    </div>
                  </div>

                  {/* Trial Warning */}
                  {subscription.isTrial && trialEndDate && (
                    <motion.div
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="rounded-lg border border-purple-200 bg-purple-50 p-4 dark:border-purple-800 dark:bg-purple-950"
                    >
                      <div className="flex items-start gap-3">
                        <CalendarDaysIcon
                          className="h-5 w-5 text-purple-600 dark:text-purple-400 flex-shrink-0"
                          aria-hidden="true"
                        />
                        <div>
                          <p className="font-medium text-purple-800 dark:text-purple-200">
                            Trial Period
                          </p>
                          <p className="text-sm text-purple-700 dark:text-purple-300">
                            Your trial ends on {trialEndDate}. Subscribe now to keep all your
                            features.
                          </p>
                        </div>
                      </div>
                    </motion.div>
                  )}

                  {/* Cancellation or scheduled downgrade */}
                  {canReactivate && (
                    <motion.div
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="rounded-lg border border-yellow-200 bg-yellow-50 p-4 dark:border-yellow-800 dark:bg-yellow-950"
                    >
                      <div className="flex items-start gap-3">
                        <ExclamationTriangleIcon
                          className="h-5 w-5 text-yellow-600 dark:text-yellow-400 flex-shrink-0"
                          aria-hidden="true"
                        />
                        <div>
                          <p className="font-medium text-yellow-800 dark:text-yellow-200">
                            {subscription.cancelledAt
                              ? 'Subscription Cancelled'
                              : subscription.scheduledPlan
                                ? 'Downgrade Scheduled'
                                : 'Auto-renew Is Off'}
                          </p>
                          <p className="text-sm text-yellow-700 dark:text-yellow-300">
                            Your current plan ends{' '}
                            {endDate ? `on ${endDate}` : 'at the end of the current period'}.{' '}
                            {!subscription.cancelledAt &&
                              subscription.scheduledPlan &&
                              subscription.scheduledPlan !== 'free' &&
                              `You can then subscribe to the ${subscription.scheduledPlan} plan. `}
                            You can reactivate anytime before then.
                          </p>
                        </div>
                      </div>
                    </motion.div>
                  )}

                  {/* Quick Stats */}
                  {usage && (
                    <UsageQuota
                      usage={usage}
                      warnings={quotaData?.warnings}
                      onUpgrade={() => setActiveTab('plans')}
                      compact
                    />
                  )}
                </div>
              ) : subscriptionQuery.isError ? (
                <LoadError
                  what="subscription information"
                  onRetry={() => subscriptionQuery.refetch()}
                />
              ) : (
                <div className="space-y-3">
                  <Skeleton className="h-10 w-40" />
                  <Skeleton className="h-4 w-64" />
                  <Skeleton className="h-4 w-48" />
                </div>
              )}
            </CardContent>
          </Card>

          {/* Plan Features */}
          {subscription?.planDetails && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <ShieldCheckIcon className="h-5 w-5 text-primary" aria-hidden="true" />
                  Plan Features
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {listFeatures(subscription.planDetails).map(
                    ({ key, label, value, included }) => {
                      const Icon = included ? CheckCircleIcon : MinusCircleIcon;
                      return (
                        <div
                          key={key}
                          className={cn(
                            'flex items-center gap-3 rounded-lg border p-3',
                            included
                              ? 'border-green-200 bg-green-50 dark:border-green-800 dark:bg-green-950'
                              : 'border-gray-200 bg-gray-50 dark:border-gray-800 dark:bg-gray-950'
                          )}
                        >
                          <Icon
                            className={cn('h-5 w-5', included ? 'text-green-500' : 'text-gray-400')}
                            aria-hidden="true"
                          />
                          <div>
                            <p className="text-sm font-medium text-foreground">{label}</p>
                            <p className="text-xs text-muted-foreground">{value}</p>
                          </div>
                        </div>
                      );
                    }
                  )}
                </div>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Plans Tab */}
        <TabsContent value="plans" className="mt-6">
          {plans && subscription ? (
            <PlanSelector
              plans={plans}
              currentPlanTier={currentPlanTier}
              canBuyCurrentPlan={canBuyCurrentPlan}
              onSelectPlan={handleSelectPlan}
              isLoading={prorationMutation.isPending || isChangingPlan}
            />
          ) : plansQuery.isError ? (
            <LoadError what="plans" onRetry={() => plansQuery.refetch()} />
          ) : subscriptionQuery.isError ? (
            <LoadError what="your current plan" onRetry={() => subscriptionQuery.refetch()} />
          ) : (
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-4">
              {[1, 2, 3, 4].map((i) => (
                <Skeleton key={i} className="h-96" />
              ))}
            </div>
          )}
        </TabsContent>

        {/* Usage Tab */}
        <TabsContent value="usage" className="mt-6">
          {usage ? (
            <UsageQuota
              usage={usage}
              warnings={quotaData?.warnings}
              onUpgrade={() => setActiveTab('plans')}
            />
          ) : usageQuery.isError ? (
            <LoadError what="usage statistics" onRetry={() => usageQuery.refetch()} />
          ) : (
            <Card>
              <CardContent className="py-12 text-center text-muted-foreground">
                <ArrowTrendingUpIcon
                  className="h-12 w-12 mx-auto mb-4 opacity-50"
                  aria-hidden="true"
                />
                <p>Usage statistics will appear here</p>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Settings Tab */}
        <TabsContent value="settings" className="mt-6">
          {subscription ? (
            <BillingSettings
              subscription={subscription}
              onUpdatePaymentMethod={paymentMethodMutation.mutateAsync}
              onCancelSubscription={cancelMutation.mutateAsync}
              onToggleAutoRenew={(enabled) =>
                enabled ? reactivateMutation.mutateAsync() : cancelMutation.mutateAsync('')
              }
            />
          ) : subscriptionQuery.isError ? (
            <LoadError
              what="billing settings"
              onRetry={() => subscriptionQuery.refetch()}
            />
          ) : (
            <Skeleton className="h-64" />
          )}
        </TabsContent>
      </Tabs>

      {selection?.step === 'payment' && (
        <PaymentForm
          plan={selection.plan}
          proration={selection.proration}
          onSubmit={(details) => checkoutMutation.mutate({ plan: selection.plan, details })}
          onCancel={closeSelection}
          isLoading={isChangingPlan}
          error={errorText}
        />
      )}

      {selection?.step === 'change' && subscription && (
        <PlanChange
          currentSubscription={subscription}
          targetPlan={selection.plan}
          proration={selection.proration}
          onUpgrade={() => {
            const { tier } = selection.plan;
            if (tier !== 'free') upgradeMutation.mutate(tier);
          }}
          onDowngrade={() => downgradeMutation.mutate(selection.plan.tier)}
          onClose={closeSelection}
          isLoading={isChangingPlan}
          error={errorText}
        />
      )}

      {isReactivating && subscription && (
        <AutoRenewDialog
          mode="enable"
          subscription={subscription}
          onConfirm={() => reactivateMutation.mutateAsync()}
          onClose={() => setIsReactivating(false)}
        />
      )}
    </div>
  );
}

export default function SubscriptionPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <SubscriptionContent />
    </Suspense>
  );
}
