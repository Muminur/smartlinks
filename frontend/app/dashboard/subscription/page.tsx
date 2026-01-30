'use client';

import { useState, useEffect } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { motion } from 'framer-motion';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CreditCardIcon,
  SparklesIcon,
  ArrowTrendingUpIcon,
  CalendarDaysIcon,
  ShieldCheckIcon,
  ExclamationTriangleIcon,
  CheckCircleIcon,
} from '@heroicons/react/24/outline';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PlanSelector } from '@/components/billing/PlanSelector';
import { PaymentForm } from '@/components/billing/PaymentForm';
import { PlanChange } from '@/components/billing/PlanChange';
import { UsageQuota } from '@/components/billing/UsageQuota';
import { BillingSettings } from '@/components/billing/BillingSettings';
import {
  PaymentNotifications,
  usePaymentNotifications,
} from '@/components/billing/PaymentNotifications';
import { useToast } from '@/hooks/use-toast';
import { useAuthStore } from '@/stores/auth-store';
import { cn } from '@/lib/utils';
import {
  getPlans,
  getCurrentSubscription,
  getUsageStats,
  getQuotaWarnings,
  calculateProration,
  upgradePlan,
  downgradePlan,
  cancelSubscription,
  reactivateSubscription,
  updatePaymentMethod,
  type Plan,
  type Subscription,
  type Proration,
} from '@/lib/api/billing';

export default function SubscriptionPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { user } = useAuthStore();
  const {
    notifications,
    dismissNotification,
    notifyPaymentSuccess,
    notifyPaymentFailed,
  } = usePaymentNotifications();

  const [selectedPlan, setSelectedPlan] = useState<Plan | null>(null);
  const [proration, setProration] = useState<Proration | null>(null);
  const [showPaymentForm, setShowPaymentForm] = useState(false);
  const [showPlanChange, setShowPlanChange] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState('overview');

  // Handle URL parameters for upgrade/downgrade actions
  useEffect(() => {
    const action = searchParams.get('action');
    const tier = searchParams.get('tier');

    if (action && tier) {
      // Clear URL params
      router.replace('/dashboard/subscription');

      // Handle action
      if (action === 'upgrade') {
        toast({
          title: 'Select a Plan',
          description: `Choose ${tier} plan to proceed with upgrade.`,
        });
        setActiveTab('plans');
      } else if (action === 'downgrade') {
        toast({
          title: 'Downgrade Request',
          description: 'Review the downgrade options below.',
        });
        setActiveTab('plans');
      }
    }
  }, [searchParams, router, toast]);

  // Fetch subscription data
  const {
    data: subscription,
    isLoading: isLoadingSubscription,
    refetch: refetchSubscription,
  } = useQuery({
    queryKey: ['current-subscription'],
    queryFn: getCurrentSubscription,
    staleTime: 1000 * 60 * 2,
  });

  // Fetch plans
  const { data: plans, isLoading: isLoadingPlans } = useQuery({
    queryKey: ['subscription-plans'],
    queryFn: getPlans,
    staleTime: 1000 * 60 * 10,
  });

  // Fetch usage stats
  const { data: usage } = useQuery({
    queryKey: ['usage-stats'],
    queryFn: getUsageStats,
    staleTime: 1000 * 60 * 2,
  });

  // Fetch quota warnings
  const { data: quotaData } = useQuery({
    queryKey: ['quota-warnings'],
    queryFn: getQuotaWarnings,
    staleTime: 1000 * 60 * 2,
  });

  // Upgrade mutation
  const upgradeMutation = useMutation({
    mutationFn: (data: { targetTier: string; transactionId?: string }) =>
      upgradePlan(data),
    onSuccess: (result) => {
      notifyPaymentSuccess(selectedPlan?.price || 0, selectedPlan?.name || '');
      queryClient.invalidateQueries({ queryKey: ['current-subscription'] });
      queryClient.invalidateQueries({ queryKey: ['user-analytics'] });
      setShowPaymentForm(false);
      setShowPlanChange(false);
      setSelectedPlan(null);
      toast({
        title: 'Upgrade Successful',
        description: result.message,
      });
    },
    onError: (error: Error) => {
      setPaymentError(error.message);
      notifyPaymentFailed(error.message, () => {
        setPaymentError(null);
      });
    },
  });

  // Downgrade mutation
  const downgradeMutation = useMutation({
    mutationFn: (targetTier: string) => downgradePlan(targetTier),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['current-subscription'] });
      setShowPlanChange(false);
      setSelectedPlan(null);
      toast({
        title: 'Downgrade Scheduled',
        description: result.message,
      });
    },
    onError: (error: Error) => {
      toast({
        title: 'Downgrade Failed',
        description: error.message,
        variant: 'destructive',
      });
    },
  });

  // Cancel subscription mutation
  const cancelMutation = useMutation({
    mutationFn: (reason: string) => cancelSubscription({ reason }),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['current-subscription'] });
      toast({
        title: 'Subscription Cancelled',
        description: result.message,
      });
    },
    onError: (error: Error) => {
      toast({
        title: 'Cancellation Failed',
        description: error.message,
        variant: 'destructive',
      });
    },
  });

  // Reactivate mutation
  const reactivateMutation = useMutation({
    mutationFn: reactivateSubscription,
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['current-subscription'] });
      toast({
        title: 'Subscription Reactivated',
        description: result.message,
      });
    },
    onError: (error: Error) => {
      toast({
        title: 'Reactivation Failed',
        description: error.message,
        variant: 'destructive',
      });
    },
  });

  // Handle plan selection
  const handleSelectPlan = async (plan: Plan) => {
    if (plan.tier === subscription?.currentPlan) return;

    setSelectedPlan(plan);
    setPaymentError(null);

    const tierOrder = ['free', 'pro', 'business', 'enterprise'];
    const currentIndex = tierOrder.indexOf(subscription?.currentPlan || 'free');
    const targetIndex = tierOrder.indexOf(plan.tier);

    if (targetIndex > currentIndex) {
      // Upgrade - calculate proration
      try {
        const prorationData = await calculateProration(plan.tier);
        setProration(prorationData);
        if (plan.price > 0) {
          setShowPaymentForm(true);
        } else {
          setShowPlanChange(true);
        }
      } catch {
        setShowPlanChange(true);
      }
    } else {
      // Downgrade
      setShowPlanChange(true);
    }
  };

  // Handle payment submission
  const handlePaymentSubmit = async (data: {
    cardholderName: string;
    cardNumber: string;
    expiryMonth: string;
    expiryYear: string;
    cvv: string;
    billingAddress: {
      line1: string;
      line2?: string;
      city: string;
      state: string;
      postalCode: string;
      country: string;
    };
    email: string;
  }) => {
    if (!selectedPlan) return;

    // In production, you would tokenize the card with the payment gateway
    // For now, we just pass the tier and let the backend handle it
    await upgradeMutation.mutateAsync({
      targetTier: selectedPlan.tier,
    });
  };

  const formatDate = (dateString?: string) => {
    if (!dateString) return 'N/A';
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  };

  const currentPlanTier = subscription?.currentPlan || 'free';

  return (
    <div className="space-y-8">
      {/* Notifications */}
      <PaymentNotifications
        notifications={notifications}
        onDismiss={dismissNotification}
      />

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
                <SparklesIcon className="h-5 w-5 text-primary" />
                Current Plan
              </CardTitle>
            </CardHeader>
            <CardContent>
              {isLoadingSubscription ? (
                <div className="space-y-3">
                  <Skeleton className="h-10 w-40" />
                  <Skeleton className="h-4 w-64" />
                  <Skeleton className="h-4 w-48" />
                </div>
              ) : subscription ? (
                <div className="space-y-6">
                  <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-3 mb-2">
                        <h2 className="text-3xl font-bold text-foreground capitalize">
                          {subscription.planDetails?.name || currentPlanTier}
                        </h2>
                        {subscription.isTrial && (
                          <Badge className="bg-purple-500">Trial</Badge>
                        )}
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
                      <p className="text-muted-foreground">
                        {subscription.planDetails?.price !== undefined && (
                          <>
                            <span className="text-foreground font-semibold">
                              ${subscription.planDetails.price}/month
                            </span>
                            {' - '}
                          </>
                        )}
                        {subscription.autoRenew ? 'Auto-renews' : 'Ends'} on{' '}
                        {formatDate(subscription.endDate)}
                      </p>
                    </div>
                    <div className="flex gap-3">
                      {subscription.cancelledAt && subscription.isActive && (
                        <Button
                          variant="outline"
                          onClick={() => reactivateMutation.mutate()}
                          isLoading={reactivateMutation.isPending}
                        >
                          Reactivate
                        </Button>
                      )}
                      <Button onClick={() => setActiveTab('plans')}>
                        {currentPlanTier === 'enterprise' ? 'Manage Plan' : 'Upgrade'}
                      </Button>
                    </div>
                  </div>

                  {/* Trial Warning */}
                  {subscription.isTrial && subscription.trialEndsAt && (
                    <motion.div
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="rounded-lg border border-purple-200 bg-purple-50 p-4 dark:border-purple-800 dark:bg-purple-950"
                    >
                      <div className="flex items-start gap-3">
                        <CalendarDaysIcon className="h-5 w-5 text-purple-600 dark:text-purple-400 flex-shrink-0" />
                        <div>
                          <p className="font-medium text-purple-800 dark:text-purple-200">
                            Trial Period
                          </p>
                          <p className="text-sm text-purple-700 dark:text-purple-300">
                            Your trial ends on {formatDate(subscription.trialEndsAt)}.
                            Upgrade now to keep all your features.
                          </p>
                        </div>
                      </div>
                    </motion.div>
                  )}

                  {/* Cancellation Warning */}
                  {subscription.cancelledAt && subscription.isActive && (
                    <motion.div
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="rounded-lg border border-yellow-200 bg-yellow-50 p-4 dark:border-yellow-800 dark:bg-yellow-950"
                    >
                      <div className="flex items-start gap-3">
                        <ExclamationTriangleIcon className="h-5 w-5 text-yellow-600 dark:text-yellow-400 flex-shrink-0" />
                        <div>
                          <p className="font-medium text-yellow-800 dark:text-yellow-200">
                            Subscription Cancelled
                          </p>
                          <p className="text-sm text-yellow-700 dark:text-yellow-300">
                            Your subscription will end on {formatDate(subscription.endDate)}.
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
              ) : (
                <div className="text-center py-8 text-muted-foreground">
                  <p>Unable to load subscription information</p>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Plan Features */}
          {subscription?.planDetails && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <ShieldCheckIcon className="h-5 w-5 text-primary" />
                  Plan Features
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {Object.entries(subscription.planDetails.features).map(([key, value]) => {
                    const isEnabled = typeof value === 'boolean' ? value : true;
                    const displayValue =
                      typeof value === 'number'
                        ? value === -1
                          ? 'Unlimited'
                          : value.toLocaleString()
                        : typeof value === 'boolean'
                        ? value
                          ? 'Included'
                          : 'Not included'
                        : value;

                    return (
                      <div
                        key={key}
                        className={cn(
                          'flex items-center gap-3 rounded-lg border p-3',
                          isEnabled
                            ? 'border-green-200 bg-green-50 dark:border-green-800 dark:bg-green-950'
                            : 'border-gray-200 bg-gray-50 dark:border-gray-800 dark:bg-gray-950'
                        )}
                      >
                        <CheckCircleIcon
                          className={cn(
                            'h-5 w-5',
                            isEnabled
                              ? 'text-green-500'
                              : 'text-gray-400'
                          )}
                        />
                        <div>
                          <p className="text-sm font-medium text-foreground capitalize">
                            {key.replace(/([A-Z])/g, ' $1').trim()}
                          </p>
                          <p className="text-xs text-muted-foreground">{displayValue}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Plans Tab */}
        <TabsContent value="plans" className="mt-6">
          {isLoadingPlans ? (
            <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
              {[1, 2, 3, 4].map((i) => (
                <Skeleton key={i} className="h-96" />
              ))}
            </div>
          ) : plans ? (
            <PlanSelector
              plans={plans}
              currentPlanTier={currentPlanTier}
              onSelectPlan={handleSelectPlan}
              isLoading={upgradeMutation.isPending || downgradeMutation.isPending}
            />
          ) : (
            <div className="text-center py-12 text-muted-foreground">
              <p>Unable to load plans</p>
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
          ) : (
            <Card>
              <CardContent className="py-12 text-center text-muted-foreground">
                <ArrowTrendingUpIcon className="h-12 w-12 mx-auto mb-4 opacity-50" />
                <p>Usage statistics will appear here</p>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Settings Tab */}
        <TabsContent value="settings" className="mt-6">
          {subscription && (
            <BillingSettings
              subscription={subscription}
              onUpdatePaymentMethod={async (data) => {
                await updatePaymentMethod({
                  type: 'card',
                  cardNumber: data.cardNumber,
                  expiryMonth: data.expiryMonth,
                  expiryYear: data.expiryYear,
                  cardholderName: data.cardholderName,
                });
              }}
              onCancelSubscription={async (reason) => {
                await cancelMutation.mutateAsync(reason);
              }}
              onToggleAutoRenew={async (enabled) => {
                // This would call an API to update auto-renew
                toast({
                  title: enabled ? 'Auto-renew enabled' : 'Auto-renew disabled',
                  description: enabled
                    ? 'Your subscription will automatically renew.'
                    : 'Your subscription will not auto-renew.',
                });
              }}
            />
          )}
        </TabsContent>
      </Tabs>

      {/* Payment Form Modal */}
      {showPaymentForm && selectedPlan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-4">
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            className="w-full max-w-2xl max-h-[90vh] overflow-y-auto"
          >
            <PaymentForm
              plan={selectedPlan}
              proration={proration ? { creditAmount: proration.creditAmount, totalDue: proration.totalDue } : undefined}
              onSubmit={handlePaymentSubmit}
              onCancel={() => {
                setShowPaymentForm(false);
                setSelectedPlan(null);
                setPaymentError(null);
              }}
              isLoading={upgradeMutation.isPending}
              error={paymentError || undefined}
            />
          </motion.div>
        </div>
      )}

      {/* Plan Change Modal */}
      {showPlanChange && selectedPlan && subscription && (
        <PlanChange
          currentSubscription={subscription}
          targetPlan={selectedPlan}
          proration={proration || undefined}
          onUpgrade={async () => {
            await upgradeMutation.mutateAsync({ targetTier: selectedPlan.tier });
          }}
          onDowngrade={async () => {
            await downgradeMutation.mutateAsync(selectedPlan.tier);
          }}
          onClose={() => {
            setShowPlanChange(false);
            setSelectedPlan(null);
          }}
          isLoading={upgradeMutation.isPending || downgradeMutation.isPending}
          error={paymentError || undefined}
        />
      )}
    </div>
  );
}
