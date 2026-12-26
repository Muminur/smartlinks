'use client';

import { AlertTriangle, Globe, Link2, MousePointerClick } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import {
  formatBillingDate,
  formatLimit,
  type Metric,
  type QuotaWarning,
  type Usage,
} from '@/lib/api/billing';
import { UNLIMITED } from '@/lib/constants';
import { cn } from '@/lib/utils';

export interface UsageQuotaProps {
  usage: Usage;
  warnings?: QuotaWarning[];
  onUpgrade?: () => void;
  /** Only the meters, for use inside another card */
  compact?: boolean;
}

const metrics = [
  { type: 'links', label: 'Active links', icon: Link2 },
  { type: 'clicks', label: 'Tracked clicks', icon: MousePointerClick },
  { type: 'domains', label: 'Custom domains', icon: Globe },
] as const;

const levelLabels = {
  warning: 'Running low',
  critical: 'Almost used up',
  exceeded: 'Limit reached',
};

function UsageMeter({
  label,
  icon: Icon,
  metric,
  warning,
}: {
  label: string;
  icon: typeof Link2;
  metric: Metric;
  warning?: QuotaWarning;
}) {
  const { used, limit } = metric;
  const unlimited = limit === UNLIMITED;
  const percentage = Number.isFinite(metric.percentage)
    ? Math.round(Math.min(100, Math.max(0, metric.percentage)))
    : 0;
  const amount = unlimited
    ? `${used.toLocaleString('en-US')} used`
    : `${used.toLocaleString('en-US')} of ${formatLimit(limit)}`;

  return (
    <div className="space-y-2 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-sm font-medium text-foreground">
          <Icon className="h-4 w-4 text-primary" aria-hidden="true" />
          {label}
        </span>
        {warning && (
          <Badge variant={warning.level === 'warning' ? 'secondary' : 'destructive'}>
            {levelLabels[warning.level]}
          </Badge>
        )}
      </div>
      <p className="text-sm text-muted-foreground">{amount}</p>
      {unlimited ? (
        <p className="text-sm font-medium text-foreground">Unlimited</p>
      ) : limit === 0 ? (
        <p className="text-sm font-medium text-foreground">Not included in your plan</p>
      ) : (
        <>
          <Progress
            value={percentage}
            aria-label={`${label} used`}
            aria-valuenow={percentage}
            aria-valuetext={`${amount} (${percentage}%)`}
            className={cn(
              warning?.level === 'warning' && '[&>div]:bg-yellow-500',
              warning && warning.level !== 'warning' && '[&>div]:bg-red-500'
            )}
          />
          <p className="text-xs text-muted-foreground">{percentage}% used</p>
        </>
      )}
    </div>
  );
}

export function UsageQuota({
  usage,
  warnings = [],
  onUpgrade,
  compact = false,
}: UsageQuotaProps) {
  const meters = (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
      {metrics.map(({ type, label, icon }) => (
        <UsageMeter
          key={type}
          label={label}
          icon={icon}
          metric={usage[type]}
          warning={warnings.find((warning) => warning.type === type)}
        />
      ))}
    </div>
  );

  const warningList = warnings.length > 0 && (
    <div
      role="status"
      className="flex flex-col gap-3 rounded-lg border border-yellow-200 bg-yellow-50 p-4 text-yellow-800 dark:border-yellow-800 dark:bg-yellow-950 dark:text-yellow-200 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="h-5 w-5 flex-shrink-0" aria-hidden="true" />
        <ul className="space-y-1 text-sm">
          {warnings.map(({ type, message }) => (
            <li key={type}>{message}</li>
          ))}
        </ul>
      </div>
      {onUpgrade && usage.plan !== 'enterprise' && (
        <Button size="sm" onClick={onUpgrade}>
          See plans
        </Button>
      )}
    </div>
  );

  if (compact) {
    return (
      <div className="space-y-4">
        {warningList}
        {meters}
      </div>
    );
  }

  const start = formatBillingDate(usage.periodStart);
  const end = formatBillingDate(usage.periodEnd);
  const nextBilling = formatBillingDate(usage.nextBillingDate);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Usage</CardTitle>
        <CardDescription>
          {start && end ? `Billing period: ${start} to ${end}` : 'What you have used on your plan'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {warningList}
        {meters}
        {nextBilling && (
          <p className="text-sm text-muted-foreground">Next billing date: {nextBilling}</p>
        )}
      </CardContent>
    </Card>
  );
}
