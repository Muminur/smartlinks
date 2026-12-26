'use client';

import dynamic from 'next/dynamic';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Clock, Activity, Globe2, Building2 } from 'lucide-react';
import { CHART_COLORS } from '@/lib/constants';
import { fillDistributions, getPerformance } from '@/lib/api/analytics';
import { historyLabel } from '@/lib/analytics-retention';
import { usePlanHistory } from '@/hooks/usePlanHistory';
import { errorWithWait } from '@/lib/utils/format-wait';
import type { DateRange } from '@/types/analytics';

// Dynamically import Recharts components
const BarChart = dynamic(() => import('recharts').then((mod) => mod.BarChart), { ssr: false });
const Bar = dynamic(() => import('recharts').then((mod) => mod.Bar), { ssr: false });
const XAxis = dynamic(() => import('recharts').then((mod) => mod.XAxis), { ssr: false });
const YAxis = dynamic(() => import('recharts').then((mod) => mod.YAxis), { ssr: false });
const CartesianGrid = dynamic(() => import('recharts').then((mod) => mod.CartesianGrid), { ssr: false });
const Tooltip = dynamic(() => import('recharts').then((mod) => mod.Tooltip), { ssr: false });
const ResponsiveContainer = dynamic(() => import('recharts').then((mod) => mod.ResponsiveContainer), { ssr: false });

interface PerformanceMetricsProps {
  linkId: string;
  dateRange: DateRange;
}

function DistributionChart({
  title,
  data,
  dataKey,
}: {
  title: string;
  data: Array<Record<string, string | number>>;
  dataKey: string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {data.some((row) => Number(row.clicks) > 0) ? (
          <ResponsiveContainer width="100%" height={300}>
            <BarChart data={data}>
              <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
              <XAxis dataKey={dataKey} className="text-xs" />
              <YAxis className="text-xs" />
              <Tooltip
                contentStyle={{
                  backgroundColor: 'hsl(var(--card))',
                  border: '1px solid hsl(var(--border))',
                  borderRadius: '8px',
                }}
              />
              <Bar dataKey="clicks" fill={CHART_COLORS.primary} radius={[8, 8, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        ) : (
          <div className="flex h-[300px] items-center justify-center">
            <p className="text-muted-foreground">No clicks</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function PerformanceMetrics({ linkId, dateRange }: PerformanceMetricsProps) {
  const isAllLinks = linkId === 'all';
  const history = usePlanHistory();
  const { data, isLoading, error } = useQuery({
    queryKey: ['analytics-performance', linkId, isAllLinks ? dateRange : null],
    queryFn: () => getPerformance(linkId, dateRange),
  });

  if (error) {
    return (
      <Card>
        <CardContent className="p-6">
          <p role="alert" className="text-sm text-red-500">
            {errorWithWait(error, 'Failed to load performance metrics')}
          </p>
        </CardContent>
      </Card>
    );
  }

  const cards = [
    {
      title: 'Peak Hour (UTC)',
      value: data?.peakHour == null ? 'N/A' : `${data.peakHour}:00`,
      icon: Clock,
    },
    { title: 'Engagement Rate', value: `${(data?.engagementRate ?? 0).toFixed(1)}%`, icon: Activity },
    { title: 'Countries', value: data?.geographicDiversity.uniqueCountries ?? 0, icon: Globe2 },
    { title: 'Cities', value: data?.geographicDiversity.uniqueCities ?? 0, icon: Building2 },
  ];

  const { byHour, byDay } = fillDistributions(
    data ?? { hourlyDistribution: [], dayOfWeekDistribution: [] }
  );

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">
        {isAllLinks
          ? 'All your links, in the selected period.'
          : // In "last 30 days" the article reads well; in "within your analytics history" it does not
            `Figures for this link ${history ? `over the ${historyLabel(history)}` : historyLabel(history)}, not the selected period.`}
      </p>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
        {cards.map(({ title, value, icon: Icon }) => (
          <Card key={title}>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">{title}</CardTitle>
              <Icon className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              {isLoading ? (
                <Skeleton className="h-8 w-20" />
              ) : (
                <div className="text-2xl font-bold">{value}</div>
              )}
            </CardContent>
          </Card>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <DistributionChart title="Clicks by Hour (UTC)" data={byHour} dataKey="hour" />
        <DistributionChart
          title="Clicks by Day of Week"
          data={byDay}
          dataKey="day"
        />
      </div>
    </div>
  );
}
