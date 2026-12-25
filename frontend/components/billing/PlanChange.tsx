'use client';

import { ArrowRight } from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  formatBillingDate,
  formatMoney,
  formatPlanPrice,
  listFeatures,
  TIER_ORDER,
  type Plan,
  type Proration,
  type Subscription,
} from '@/lib/api/billing';

export interface PlanChangeProps {
  currentSubscription: Subscription;
  targetPlan: Plan;
  proration?: Proration;
  onUpgrade: () => void;
  onDowngrade: () => void;
  onClose: () => void;
  isLoading?: boolean;
  error?: string;
}

/** Confirms a move between plans. An upgrade continues at the hosted checkout. */
export function PlanChange({
  currentSubscription,
  targetPlan,
  proration,
  onUpgrade,
  onDowngrade,
  onClose,
  isLoading = false,
  error,
}: PlanChangeProps) {
  const { currentPlan, planDetails } = currentSubscription;
  const isDowngrade = TIER_ORDER.indexOf(targetPlan.tier) < TIER_ORDER.indexOf(currentPlan);
  const endDate = formatBillingDate(currentSubscription.endDate);

  const currentFeatures = planDetails ? listFeatures(planDetails.features) : [];
  const changes = listFeatures(targetPlan.features).flatMap(({ key, label, value }) => {
    const before = currentFeatures.find((feature) => feature.key === key)?.value;
    return before && before !== value ? [{ key, label, before, after: value }] : [];
  });

  return (
    <Dialog open onOpenChange={(open) => !open && !isLoading && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {isDowngrade ? 'Downgrade' : 'Upgrade'} to {targetPlan.name}
          </DialogTitle>
          <DialogDescription>
            {isDowngrade
              ? `You keep your current plan until ${endDate ?? 'the end of the current period'}.`
              : 'You pay on 2Checkout’s secure page. Your plan changes once the payment is confirmed.'}
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-between gap-4 rounded-lg border border-border p-4">
          <div>
            <p className="text-sm text-muted-foreground">Current plan</p>
            <p className="font-semibold capitalize text-foreground">
              {planDetails?.name ?? currentPlan}
            </p>
            {planDetails && (
              <p className="text-sm text-muted-foreground">{formatPlanPrice(planDetails)}</p>
            )}
          </div>
          <ArrowRight className="h-5 w-5 text-primary" aria-hidden="true" />
          <div className="text-right">
            <p className="text-sm text-muted-foreground">New plan</p>
            <p className="font-semibold text-foreground">{targetPlan.name}</p>
            <p className="text-sm text-muted-foreground">{formatPlanPrice(targetPlan)}</p>
          </div>
        </div>

        {isDowngrade && targetPlan.price > 0 && (
          <Alert variant="warning">
            {targetPlan.name} is a paid plan. When your current plan ends, your account moves to
            Free until you subscribe to {targetPlan.name}.
          </Alert>
        )}

        {!isDowngrade && (
          <p className="text-sm text-muted-foreground">
            {proration
              ? `Due today: ${formatMoney(proration.totalDue, proration.currency)}`
              : 'We could not calculate the amount due today. The payment page shows it before you pay.'}
          </p>
        )}

        {changes.length > 0 && (
          <div>
            <h3 className="mb-2 text-sm font-medium text-foreground">What changes</h3>
            <ul className="space-y-1 text-sm text-muted-foreground">
              {changes.map(({ key, label, before, after }) => (
                <li key={key}>
                  {label}: {before} to {after}
                </li>
              ))}
            </ul>
          </div>
        )}

        {error && (
          <Alert variant="error" role="alert">
            {error}
          </Alert>
        )}

        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" onClick={onClose} disabled={isLoading}>
            Keep current plan
          </Button>
          <Button onClick={isDowngrade ? onDowngrade : onUpgrade} isLoading={isLoading}>
            {isDowngrade ? 'Schedule downgrade' : 'Continue to secure payment'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
