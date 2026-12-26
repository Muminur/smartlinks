'use client';

import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  MousePointerClick,
  Users,
  Globe,
  Smartphone,
  AppWindow,
  Link2,
} from 'lucide-react';
import { isAccountAnalyticsTimeout } from '@/lib/query-retry';
import { errorWithWait } from '@/lib/utils/format-wait';
import { getLinkSummary, getUserAnalytics } from '@/lib/api/analytics';
import { historyLabel } from '@/lib/analytics-retention';
import { usePlanHistory } from '@/hooks/usePlanHistory';
import type { DateRange } from '@/types/analytics';

interface OverviewCardsProps {
  linkId: string;
  dateRange: DateRange;
}

interface MetricCardProps {
  title: string;
  value: string | number;
  icon: React.ReactNode;
  description?: string;
  isLoading?: boolean;
}

function MetricCard({ title, value, icon, description, isLoading }: MetricCardProps) {
  if (isLoading) {
    return (
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
          <CardTitle className="text-sm font-medium">
            <Skeleton className="h-4 w-24" />
          </CardTitle>
          <Skeleton className="h-4 w-4" />
        </CardHeader>
        <CardContent>
          <Skeleton className="h-8 w-20 mb-2" />
          <Skeleton className="h-3 w-16" />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">{title}</CardTitle>
        {icon}
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold">{value.toLocaleString()}</div>
        <div className="flex items-center gap-2 mt-1">
          {description && (
            <p className="text-xs text-muted-foreground">{description}</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export default function OverviewCards({ linkId, dateRange }: OverviewCardsProps) {
  const isAllLinks = linkId === 'all';
  const history = usePlanHistory();
  const { data, isLoading, error } = useQuery({
    queryKey: ['analytics-summary', linkId, dateRange],
    queryFn: async () => {
      if (!isAllLinks) {
        const link = await getLinkSummary(linkId, dateRange);
        return {
          ...link,
          country: link.topCountries[0],
          device: link.topDevices[0]?.device,
          browser: link.topBrowsers[0]?.browser,
          extra: { title: 'Top Referrer', value: link.topReferrers[0]?.referrer || 'Direct' },
        };
      }
      const user = await getUserAnalytics();
      return {
        ...user,
        country: user.geoDistribution[0],
        device: user.deviceStats[0]?.deviceType,
        browser: user.browserStats[0]?.browser,
        extra: { title: 'Total Links', value: user.totalLinks },
      };
    },
    // Polling would repeat a query the server has just given up on
    refetchInterval: (query) => (isAccountAnalyticsTimeout(query.state.error) ? false : 60000),
  });

  if (error) {
    return (
      <Card className="p-6">
        <p role="alert" className="text-sm text-red-500">
          {errorWithWait(error, 'Failed to load analytics summary')}
        </p>
      </Card>
    );
  }

  // The all-links endpoint has no date filter: it counts over the history of the plan
  const period = isAllLinks ? historyLabel(history) : 'in the selected period';

  const metrics = [
    {
      title: 'Total Clicks',
      value: data?.totalClicks ?? 0,
      icon: <MousePointerClick className="h-4 w-4 text-muted-foreground" />,
      description: period,
    },
    {
      title: 'Unique Visitors',
      value: data?.uniqueVisitors ?? 0,
      icon: <Users className="h-4 w-4 text-muted-foreground" />,
      description: isAllLinks ? period : 'recent visitors',
    },
    {
      title: 'Top Country',
      value: data?.country?.country || 'N/A',
      icon: <Globe className="h-4 w-4 text-muted-foreground" />,
      description: `${data?.country?.clicks ?? 0} clicks`,
    },
    {
      title: 'Top Device',
      value: data?.device || 'N/A',
      icon: <Smartphone className="h-4 w-4 text-muted-foreground" />,
      description: period,
    },
    {
      title: 'Top Browser',
      value: data?.browser || 'N/A',
      icon: <AppWindow className="h-4 w-4 text-muted-foreground" />,
      description: period,
    },
    {
      title: data?.extra.title ?? (isAllLinks ? 'Total Links' : 'Top Referrer'),
      value: data?.extra.value ?? 'N/A',
      icon: <Link2 className="h-4 w-4 text-muted-foreground" />,
      description: isAllLinks ? 'in your account' : period,
    },
  ];

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
      {metrics.map((metric, index) => (
        <MetricCard
          key={index}
          title={metric.title}
          value={metric.value}
          icon={metric.icon}
          description={metric.description}
          isLoading={isLoading}
        />
      ))}
    </div>
  );
}
