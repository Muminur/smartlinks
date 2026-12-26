import { useQuery } from '@tanstack/react-query';
import { billingKeys, getPlans, getUsageStats, type PlanFeatures } from '@/lib/api/billing';

type Switch = {
  [Key in keyof PlanFeatures]: PlanFeatures[Key] extends boolean ? Key : never;
}[keyof PlanFeatures];

const STALE_TIME = 1000 * 60 * 2;

/**
 * Whether the plan in force includes a feature that a plan either has or has
 * not, according to the plans API.
 * @returns `included` is undefined until the caller's plan and the plans are
 *   both known; `availableIn` names the plans that have the feature, in the
 *   order the API lists them
 */
export function usePlanFeature(feature: Switch): { included?: boolean; availableIn: string[] } {
  const usage = useQuery({
    queryKey: billingKeys.usage,
    queryFn: getUsageStats,
    staleTime: STALE_TIME,
  });
  const plans = useQuery({ queryKey: billingKeys.plans, queryFn: getPlans, staleTime: STALE_TIME });

  const own = plans.data?.find((plan) => plan.tier === usage.data?.plan);
  // The API lists a tier once per billing cycle
  const availableIn = [
    ...new Set((plans.data ?? []).filter((plan) => plan.features[feature]).map((plan) => plan.name)),
  ];
  return { included: own?.features[feature], availableIn };
}
