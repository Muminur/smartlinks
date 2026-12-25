'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Share2 } from 'lucide-react';
import { CHART_COLORS_ARRAY } from '@/lib/constants';
import { errorWithWait } from '@/lib/utils/format-wait';
import { getReferrerAnalytics } from '@/lib/api/analytics';
import type { DateRange } from '@/types/analytics';

// Dynamically import Recharts components
const PieChart = dynamic(() => import('recharts').then((mod) => mod.PieChart), { ssr: false });
const Pie = dynamic(() => import('recharts').then((mod) => mod.Pie), { ssr: false });
const Cell = dynamic(() => import('recharts').then((mod) => mod.Cell), { ssr: false });
const ResponsiveContainer = dynamic(() => import('recharts').then((mod) => mod.ResponsiveContainer), { ssr: false });
const Legend = dynamic(() => import('recharts').then((mod) => mod.Legend), { ssr: false });
const Tooltip = dynamic(() => import('recharts').then((mod) => mod.Tooltip), { ssr: false });

interface TrafficSourcesChartProps {
  linkId: string;
  dateRange: DateRange;
}

interface TrafficSource {
  name: string;
  value: number;
  percentage: number;
  color: string;
  [key: string]: string | number;
}

export default function TrafficSourcesChart({ linkId, dateRange }: TrafficSourcesChartProps) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ['analytics-traffic-sources', linkId, dateRange],
    queryFn: () => getReferrerAnalytics(linkId, dateRange),
  });

  // The backend already classifies each click (direct, search, social, email, other)
  const trafficSources: TrafficSource[] = (data?.referrerTypeBreakdown ?? []).map(
    (source, index) => ({
      name: source.type.charAt(0).toUpperCase() + source.type.slice(1),
      value: source.clicks,
      percentage: source.percentage,
      color: CHART_COLORS_ARRAY[index % CHART_COLORS_ARRAY.length] || '#3b82f6',
    })
  );

  const onPieEnter = (_: unknown, index: number) => {
    setActiveIndex(index);
  };

  const onPieLeave = () => {
    setActiveIndex(null);
  };

  if (error) {
    return (
      <Card>
        <CardContent className="p-6">
          <p role="alert" className="text-sm text-red-500">
            {errorWithWait(error, 'Failed to load traffic sources')}
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Share2 className="h-5 w-5 text-muted-foreground" />
          <CardTitle>Traffic Sources</CardTitle>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="h-[300px] flex items-center justify-center">
            <Skeleton className="h-full w-full" />
          </div>
        ) : trafficSources.length > 0 ? (
          <div className="space-y-4">
            <ResponsiveContainer width="100%" height={300}>
              <PieChart>
                <Pie
                  data={trafficSources}
                  cx="50%"
                  cy="50%"
                  labelLine={false}
                  label={(props) => {
                    const entry = trafficSources[props.index];
                    return entry ? `${entry.percentage.toFixed(1)}%` : '';
                  }}
                  outerRadius={100}
                  innerRadius={60}
                  fill="#8884d8"
                  dataKey="value"
                  onMouseEnter={onPieEnter}
                  onMouseLeave={onPieLeave}
                >
                  {trafficSources.map((entry, index) => (
                    <Cell
                      key={`cell-${index}`}
                      fill={entry.color}
                      opacity={activeIndex === null || activeIndex === index ? 1 : 0.6}
                    />
                  ))}
                </Pie>
                <Tooltip
                  contentStyle={{
                    backgroundColor: 'hsl(var(--card))',
                    border: '1px solid hsl(var(--border))',
                    borderRadius: '8px',
                  }}
                  formatter={(value) => [Number(value).toLocaleString(), 'Clicks']}
                />
                <Legend />
              </PieChart>
            </ResponsiveContainer>

            {/* Detailed breakdown table */}
            <div className="space-y-2">
              <h4 className="text-sm font-semibold">Breakdown</h4>
              <div className="space-y-2">
                {trafficSources.map((source, index) => (
                  <div
                    key={index}
                    className="flex items-center justify-between rounded-lg border p-3 hover:bg-muted/50 transition-colors"
                  >
                    <div className="flex items-center gap-3">
                      <div
                        className="h-3 w-3 rounded-full"
                        style={{ backgroundColor: source.color }}
                      />
                      <span className="font-medium">{source.name}</span>
                    </div>
                    <div className="flex items-center gap-4 text-sm">
                      <span className="text-muted-foreground">
                        {source.value.toLocaleString()} clicks
                      </span>
                      <span className="font-medium min-w-[60px] text-right">
                        {source.percentage.toFixed(1)}%
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="h-[300px] flex items-center justify-center">
            <p className="text-muted-foreground">No traffic source data available</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
