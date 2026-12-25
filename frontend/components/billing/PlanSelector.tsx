'use client';

import { Check, Minus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { formatPlanPrice, listFeatures, TIER_ORDER, type Plan, type Tier } from '@/lib/api/billing';
import { cn } from '@/lib/utils';

export interface PlanSelectorProps {
  plans: Plan[];
  currentPlanTier: Tier;
  onSelectPlan: (plan: Plan) => void;
  /** Disables every button while a plan change is being prepared */
  isLoading?: boolean;
  /** Lets the current paid plan be bought: it is a trial or has lapsed */
  canBuyCurrentPlan?: boolean;
}

export function PlanSelector({
  plans,
  currentPlanTier,
  onSelectPlan,
  isLoading = false,
  canBuyCurrentPlan = false,
}: PlanSelectorProps) {
  if (plans.length === 0) {
    return (
      <Card>
        <CardContent className="py-12 text-center">
          <p className="font-medium text-foreground">No plans are available right now</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Your current plan is not affected. Please check back later.
          </p>
        </CardContent>
      </Card>
    );
  }

  const sorted = [...plans].sort(
    (a, b) =>
      a.displayOrder - b.displayOrder || TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier)
  );

  return (
    <ul className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-4" aria-label="Plans">
      {sorted.map((plan) => {
        const isCurrent = plan.tier === currentPlanTier;
        const isUpgrade = TIER_ORDER.indexOf(plan.tier) > TIER_ORDER.indexOf(currentPlanTier);
        const canBuy = !isCurrent || (canBuyCurrentPlan && plan.price > 0);
        const action = !canBuy
          ? 'Current plan'
          : isCurrent
            ? `Subscribe to ${plan.name}`
            : `${isUpgrade ? 'Upgrade' : 'Downgrade'} to ${plan.name}`;

        return (
          <li key={plan._id}>
            <Card
              className={cn('flex h-full flex-col', isCurrent && 'border-primary ring-1 ring-primary')}
            >
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-xl">{plan.name}</CardTitle>
                  {isCurrent && <Badge>Your plan</Badge>}
                </div>
                <p className="text-2xl font-bold text-foreground">{formatPlanPrice(plan)}</p>
                {plan.billingCycle === 'yearly' && plan.yearlyDiscount > 0 && (
                  <p className="text-sm text-muted-foreground">
                    Includes the discount for yearly billing
                  </p>
                )}
              </CardHeader>
              <CardContent className="flex-1">
                <ul className="space-y-2 text-sm" aria-label={`${plan.name} features`}>
                  {listFeatures(plan.features).map(({ key, label, value, included }) => {
                    const Icon = included ? Check : Minus;
                    return (
                      <li
                        key={key}
                        className={cn(
                          'flex items-start gap-2',
                          included ? 'text-foreground' : 'text-muted-foreground'
                        )}
                      >
                        <Icon
                          className={cn('mt-0.5 h-4 w-4 flex-shrink-0', included && 'text-primary')}
                          aria-hidden="true"
                        />
                        <span>
                          {label}: {value}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </CardContent>
              <CardFooter>
                <Button
                  className="w-full"
                  variant={isUpgrade || (isCurrent && canBuy) ? 'default' : 'outline'}
                  disabled={!canBuy || isLoading}
                  onClick={() => onSelectPlan(plan)}
                >
                  {action}
                </Button>
              </CardFooter>
            </Card>
          </li>
        );
      })}
    </ul>
  );
}
