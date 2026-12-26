'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Label } from '@/components/ui';
import { DomainSwitcher } from '@/components/domains/DomainSwitcher';
import { PlansLink } from '@/components/billing/PlanRefusalNotice';
import { useDomains } from '@/hooks/useDomains';
import { billingKeys, getUsageStats } from '@/lib/api/billing';

const linkClass =
  'whitespace-nowrap rounded font-medium text-foreground underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

interface LinkDomainFieldProps {
  /** The chosen hostname, or '' for the service's own domain */
  value: string;
  onChange: (hostname: string) => void;
}

/**
 * The domain a new link goes under. The server accepts only verified, active
 * domains of the account, and only on a plan with custom domains, so nothing
 * else is offered; where there is nothing to choose, the reason is given.
 */
export function LinkDomainField({ value, onChange }: LinkDomainFieldProps) {
  const usage = useQuery({
    queryKey: billingKeys.usage,
    queryFn: getUsageStats,
    staleTime: 1000 * 60 * 2,
  });
  // A limit of 0 means the plan has no custom domains. If the usage cannot be
  // read, the domains are offered and the server has the last word.
  const isInPlan = usage.data ? usage.data.domains.limit !== 0 : usage.isError;
  const verified = useDomains({ status: 'verified', limit: 100 }, { enabled: isInPlan });

  if (usage.isPending) return null;

  let explanation: React.ReactNode;
  if (!isInPlan) {
    explanation = (
      <>
        Custom domains are not included in your plan, so this link goes on the default domain.{' '}
        <PlansLink className="text-foreground" />
      </>
    );
  } else if (verified.isPending) {
    return null;
  } else if (verified.isError) {
    explanation = (
      <>
        Your custom domains could not be loaded, so this link goes on the default domain.{' '}
        <button type="button" onClick={() => verified.refetch()} className={linkClass}>
          Try again
        </button>
      </>
    );
  } else if (verified.data.data.length === 0) {
    explanation = (
      <>
        You have no verified custom domain yet, so this link goes on the default domain.{' '}
        <Link href="/dashboard/domains" className={linkClass}>
          Manage domains
        </Link>
      </>
    );
  }

  if (explanation) {
    return <p className="text-sm text-muted-foreground">{explanation}</p>;
  }

  return (
    <div className="space-y-2">
      <Label htmlFor="link-domain">Domain</Label>
      <DomainSwitcher
        id="link-domain"
        domains={verified.data?.data.map((domain) => domain.domain) ?? []}
        value={value}
        onValueChange={onChange}
      />
      <p className="text-sm text-muted-foreground">
        A custom domain serves only the links created on it. The domain of a link cannot be
        changed later.
      </p>
    </div>
  );
}
