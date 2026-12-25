'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/Button';
import { ArrowLeftRight, Download } from 'lucide-react';
import { CHART_COLORS } from '@/lib/constants';
import { compareLinks, getClicks } from '@/lib/api/analytics';
import type { DateRange } from '@/types/analytics';
import { format } from 'date-fns';
import { getLinks } from '@/lib/api/links';

// Dynamically import Recharts components
const LineChart = dynamic(() => import('recharts').then((mod) => mod.LineChart), { ssr: false });
const Line = dynamic(() => import('recharts').then((mod) => mod.Line), { ssr: false });
const XAxis = dynamic(() => import('recharts').then((mod) => mod.XAxis), { ssr: false });
const YAxis = dynamic(() => import('recharts').then((mod) => mod.YAxis), { ssr: false });
const CartesianGrid = dynamic(() => import('recharts').then((mod) => mod.CartesianGrid), { ssr: false });
const Tooltip = dynamic(() => import('recharts').then((mod) => mod.Tooltip), { ssr: false });
const Legend = dynamic(() => import('recharts').then((mod) => mod.Legend), { ssr: false });
const ResponsiveContainer = dynamic(() => import('recharts').then((mod) => mod.ResponsiveContainer), { ssr: false });

interface ComparisonViewProps {
  dateRange: DateRange;
}

export default function ComparisonView({ dateRange }: ComparisonViewProps) {
  const [link1Id, setLink1Id] = useState<string>('');
  const [link2Id, setLink2Id] = useState<string>('');

  // Fetch user's links for selectors
  const { data: linksData } = useQuery({
    queryKey: ['links', 'analytics-selector'],
    queryFn: () => getLinks({ limit: 100 }),
  });

  // Fetch comparison data
  const { data: comparisonData, isLoading } = useQuery({
    queryKey: ['analytics-comparison', link1Id, link2Id, dateRange],
    queryFn: async () => {
      const ids = [link1Id, link2Id];
      const [compared, ...series] = await Promise.all([
        compareLinks(ids, dateRange),
        ...ids.map((id) => getClicks(id, 'day', dateRange)),
      ]);
      return { compared, series };
    },
    enabled: !!link1Id && !!link2Id,
  });

  const handleSwapLinks = () => {
    const temp = link1Id;
    setLink1Id(link2Id);
    setLink2Id(temp);
  };

  const links = linksData?.data || [];
  // A link with no clicks is absent from the response
  const statsFor = (id: string) => ({
    slug: links.find((link) => link._id === id)?.slug ?? id,
    clicks: 0,
    uniqueVisitors: 0,
    uniqueCountries: 0,
    topCountries: [] as Array<{ country: string; clicks: number }>,
    ...comparisonData?.compared.find((item) => item.linkId === id),
  });
  const comparison = comparisonData && { link1: statsFor(link1Id), link2: statsFor(link2Id) };

  const days = new Map<string, { date: string; link1Clicks: number; link2Clicks: number }>();
  comparisonData?.series.forEach((points, index) => {
    points.forEach(({ timestamp, clicks }) => {
      const row = days.get(timestamp) ?? { date: timestamp, link1Clicks: 0, link2Clicks: 0 };
      row[index === 0 ? 'link1Clicks' : 'link2Clicks'] = clicks;
      days.set(timestamp, row);
    });
  });
  const mergedTimeSeries = [...days.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((row) => ({ ...row, date: format(new Date(row.date), 'MMM dd') }));

  return (
    <div className="space-y-6">
      {/* Link Selectors */}
      <Card>
        <CardHeader>
          <CardTitle>Compare Links</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
            <div className="min-w-0 sm:flex-1">
              <label htmlFor="compare-link-1" className="text-sm font-medium mb-2 block">Link 1</label>
              <Select value={link1Id} onValueChange={setLink1Id}>
                <SelectTrigger id="compare-link-1">
                  <SelectValue placeholder="Select first link" />
                </SelectTrigger>
                <SelectContent>
                  {links.map((link: { _id: string; slug: string; originalUrl: string }) => (
                    <SelectItem key={link._id} value={link._id} disabled={link._id === link2Id}>
                      {link.slug} - {link.originalUrl.substring(0, 40)}...
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <Button
              variant="outline"
              size="icon"
              onClick={handleSwapLinks}
              disabled={!link1Id || !link2Id}
              className="self-center sm:mt-7"
            >
              <ArrowLeftRight className="h-4 w-4" />
            </Button>

            <div className="min-w-0 sm:flex-1">
              <label htmlFor="compare-link-2" className="text-sm font-medium mb-2 block">Link 2</label>
              <Select value={link2Id} onValueChange={setLink2Id}>
                <SelectTrigger id="compare-link-2">
                  <SelectValue placeholder="Select second link" />
                </SelectTrigger>
                <SelectContent>
                  {links.map((link: { _id: string; slug: string; originalUrl: string }) => (
                    <SelectItem key={link._id} value={link._id} disabled={link._id === link1Id}>
                      {link.slug} - {link.originalUrl.substring(0, 40)}...
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      {!link1Id || !link2Id ? (
        <Card>
          <CardContent className="p-12 text-center">
            <p className="text-muted-foreground">
              Select two links to compare their performance
            </p>
          </CardContent>
        </Card>
      ) : isLoading ? (
        <div className="space-y-6">
          <Skeleton className="h-[400px] w-full" />
          <Skeleton className="h-[300px] w-full" />
        </div>
      ) : comparison ? (
        <>
          {/* Metrics Comparison Table */}
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle>Metrics Comparison</CardTitle>
                <Button variant="outline" size="sm">
                  <Download className="h-4 w-4 mr-2" />
                  Export Report
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b">
                      <th className="text-left p-3 font-medium">Metric</th>
                      <th className="text-right p-3 font-medium">{comparison.link1.slug}</th>
                      <th className="text-right p-3 font-medium">{comparison.link2.slug}</th>
                      <th className="text-right p-3 font-medium">Difference</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(
                      [
                        ['Total Clicks', 'clicks'],
                        ['Unique Visitors (recent)', 'uniqueVisitors'],
                        ['Countries', 'uniqueCountries'],
                      ] as const
                    ).map(([label, key]) => {
                      const a = comparison.link1[key];
                      const b = comparison.link2[key];
                      return (
                        <tr key={key} className="border-b">
                          <td className="p-3">{label}</td>
                          <td className="text-right p-3">{a.toLocaleString()}</td>
                          <td className="text-right p-3">{b.toLocaleString()}</td>
                          <td className="text-right p-3">{(a - b).toLocaleString()}</td>
                        </tr>
                      );
                    })}
                    <tr>
                      <td className="p-3">Top Country</td>
                      <td className="text-right p-3">
                        {comparison.link1.topCountries[0]?.country ?? 'N/A'}
                      </td>
                      <td className="text-right p-3">
                        {comparison.link2.topCountries[0]?.country ?? 'N/A'}
                      </td>
                      <td className="text-right p-3">-</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          {/* Clicks Comparison Chart */}
          <Card>
            <CardHeader>
              <CardTitle>Clicks Over Time Comparison</CardTitle>
            </CardHeader>
            <CardContent>
              <ResponsiveContainer width="100%" height={400}>
                <LineChart data={mergedTimeSeries} margin={{ top: 5, right: 30, left: 20, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                  <XAxis
                    dataKey="timestamp"
                    tickFormatter={(value) => format(new Date(value), 'MMM dd')}
                    className="text-xs"
                  />
                  <YAxis className="text-xs" />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'hsl(var(--card))',
                      border: '1px solid hsl(var(--border))',
                      borderRadius: '8px',
                    }}
                    labelFormatter={(value) => format(new Date(value), 'PPP')}
                  />
                  <Legend />
                  <Line
                    type="monotone"
                    dataKey="link1Clicks"
                    name={comparison.link1.slug}
                    stroke={CHART_COLORS.primary}
                    strokeWidth={2}
                    dot={false}
                    activeDot={{ r: 6 }}
                  />
                  <Line
                    type="monotone"
                    dataKey="link2Clicks"
                    name={comparison.link2.slug}
                    stroke={CHART_COLORS.success}
                    strokeWidth={2}
                    dot={false}
                    activeDot={{ r: 6 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>
        </>
      ) : null}
    </div>
  );
}
