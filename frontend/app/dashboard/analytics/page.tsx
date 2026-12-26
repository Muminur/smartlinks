'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { useQuery } from '@tanstack/react-query';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/Button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { BarChart3, Download, Calendar, TrendingUp, Globe2, Monitor } from 'lucide-react';
import { ChartSkeleton } from '@/components/ui/ChartSkeleton';
import type { DateRange } from '@/types/analytics';
import { exportAnalytics, rangeNotice } from '@/lib/api/analytics';
import { HistoryCut, HistoryReach } from '@/components/analytics/HistoryReach';
import type { Link } from '@/types';
import { subDays } from 'date-fns';
import { getLinks } from '@/lib/api/links';

// Dynamically import heavy chart components with loading states
const OverviewCards = dynamic(() => import('@/components/analytics/OverviewCards'), {
  loading: () => <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4"><ChartSkeleton height="h-32" /><ChartSkeleton height="h-32" /><ChartSkeleton height="h-32" /><ChartSkeleton height="h-32" /></div>,
});

const ClicksChart = dynamic(() => import('@/components/analytics/ClicksChart'), {
  loading: () => <ChartSkeleton height="h-96" />,
  ssr: false,
});

const DeviceStatsCharts = dynamic(() => import('@/components/analytics/DeviceStatsCharts'), {
  loading: () => <ChartSkeleton height="h-96" />,
  ssr: false,
});

const ReferrerTable = dynamic(() => import('@/components/analytics/ReferrerTable'), {
  loading: () => <ChartSkeleton height="h-64" />,
});

const HourlyHeatmap = dynamic(() => import('@/components/analytics/HourlyHeatmap'), {
  loading: () => <ChartSkeleton height="h-96" />,
  ssr: false,
});

const ComparisonView = dynamic(() => import('@/components/analytics/ComparisonView'), {
  loading: () => <ChartSkeleton height="h-96" />,
  ssr: false,
});

const GeographicView = dynamic(() => import('@/components/analytics/GeographicView'), {
  loading: () => <ChartSkeleton height="h-96" />,
});

const DateRangePicker = dynamic(() => import('@/components/analytics/DateRangePicker'));

const ExportDialog = dynamic(() => import('@/components/analytics/ExportDialog'), {
  ssr: false,
});

const TopLinksWidget = dynamic(() => import('@/components/analytics/TopLinksWidget'), {
  loading: () => <ChartSkeleton height="h-96" />,
});

const RealtimePanel = dynamic(() => import('@/components/analytics/RealtimePanel'), {
  loading: () => <ChartSkeleton height="h-96" />,
  ssr: false,
});

const PerformanceMetrics = dynamic(() => import('@/components/analytics/PerformanceMetrics'), {
  loading: () => <ChartSkeleton height="h-96" />,
  ssr: false,
});

const TrafficSourcesChart = dynamic(() => import('@/components/analytics/TrafficSourcesChart'), {
  loading: () => <ChartSkeleton height="h-96" />,
  ssr: false,
});

export default function AnalyticsPage() {
  const [selectedLink, setSelectedLink] = useState<string>('all');
  const [dateRange, setDateRange] = useState<DateRange>({
    start: subDays(new Date(), 30),
    end: new Date(),
    preset: 'last_30_days',
  });
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('overview');

  // Fetch user's links for selector
  const { data: links } = useQuery({
    queryKey: ['links', 'analytics-selector'],
    queryFn: () => getLinks({ limit: 100 }),
  });

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Analytics Dashboard</h1>
          <p className="text-muted-foreground">
            Comprehensive insights into your link performance
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DateRangePicker value={dateRange} onChange={setDateRange} />
          <Button
            variant="outline"
            size="icon"
            onClick={() => setExportDialogOpen(true)}
            title="Export analytics"
          >
            <Download className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="space-y-1 sm:text-right">
        <HistoryReach />
        <HistoryCut start={dateRange.start} />
        {rangeNotice(dateRange) && (
          <p role="status" className="text-sm text-muted-foreground">
            {rangeNotice(dateRange)}
          </p>
        )}
      </div>

      {/* Link Selector */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-4">
          <BarChart3 className="h-5 w-5 text-muted-foreground" />
          <Select value={selectedLink} onValueChange={setSelectedLink}>
            <SelectTrigger className="min-w-0 flex-1 sm:w-[300px] sm:flex-none" aria-label="Link">
              <SelectValue placeholder="Select a link" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Links</SelectItem>
              {links?.data?.map((link: Link) => (
                <SelectItem key={link._id} value={link._id}>
                  {link.slug} - {link.originalUrl.substring(0, 50)}...
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="ml-auto text-sm text-muted-foreground">
            {dateRange.start.toLocaleDateString()} - {dateRange.end.toLocaleDateString()}
          </div>
        </div>
      </Card>

      {/* Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6">
        {/* Six tabs do not fit a phone: the strip scrolls by itself */}
        <TabsList className="flex w-full justify-start overflow-x-auto lg:grid lg:w-auto lg:grid-cols-6">
          <TabsTrigger
            value="overview"
            className="shrink-0 gap-2 data-[state=active]:bg-orange-500 data-[state=active]:text-white"
          >
            <TrendingUp className="h-4 w-4" />
            Overview
          </TabsTrigger>
          <TabsTrigger
            value="geographic"
            className="shrink-0 gap-2 data-[state=active]:bg-orange-500 data-[state=active]:text-white"
          >
            <Globe2 className="h-4 w-4" />
            Geographic
          </TabsTrigger>
          <TabsTrigger
            value="devices"
            className="shrink-0 gap-2 data-[state=active]:bg-orange-500 data-[state=active]:text-white"
          >
            <Monitor className="h-4 w-4" />
            Devices
          </TabsTrigger>
          <TabsTrigger
            value="performance"
            className="shrink-0 gap-2 data-[state=active]:bg-orange-500 data-[state=active]:text-white"
          >
            <BarChart3 className="h-4 w-4" />
            Performance
          </TabsTrigger>
          <TabsTrigger
            value="realtime"
            className="shrink-0 gap-2 data-[state=active]:bg-orange-500 data-[state=active]:text-white"
          >
            <Calendar className="h-4 w-4" />
            Real-time
          </TabsTrigger>
          <TabsTrigger
            value="compare"
            className="shrink-0 data-[state=active]:bg-orange-500 data-[state=active]:text-white"
          >
            Compare
          </TabsTrigger>
        </TabsList>

        {/* Overview Tab */}
        <TabsContent value="overview" className="space-y-6">
          <OverviewCards linkId={selectedLink} dateRange={dateRange} />

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <ClicksChart linkId={selectedLink} dateRange={dateRange} />
            </div>
            <div>
              <TopLinksWidget dateRange={dateRange} />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <TrafficSourcesChart linkId={selectedLink} dateRange={dateRange} />
            <HourlyHeatmap linkId={selectedLink} dateRange={dateRange} />
          </div>

          <ReferrerTable linkId={selectedLink} dateRange={dateRange} />
        </TabsContent>

        {/* Geographic Tab */}
        <TabsContent value="geographic" className="space-y-6">
          <GeographicView linkId={selectedLink} dateRange={dateRange} />
        </TabsContent>

        {/* Devices Tab */}
        <TabsContent value="devices" className="space-y-6">
          <DeviceStatsCharts linkId={selectedLink} dateRange={dateRange} />
        </TabsContent>

        {/* Performance Tab */}
        <TabsContent value="performance" className="space-y-6">
          <PerformanceMetrics linkId={selectedLink} dateRange={dateRange} />
        </TabsContent>

        {/* Real-time Tab */}
        <TabsContent value="realtime" className="space-y-6">
          <RealtimePanel linkId={selectedLink} />
        </TabsContent>

        {/* Compare Tab */}
        <TabsContent value="compare" className="space-y-6">
          <ComparisonView dateRange={dateRange} />
        </TabsContent>
      </Tabs>

      {/* Export Dialog */}
      <ExportDialog
        open={exportDialogOpen}
        onClose={() => setExportDialogOpen(false)}
        dateRange={dateRange}
        download={(format, range) => exportAnalytics(selectedLink, format, range)}
      />
    </div>
  );
}
