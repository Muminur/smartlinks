'use client';

import React from 'react';
import { useParams, useRouter } from 'next/navigation';
import {
  ChevronLeft,
  Calendar,
  Download,
  RefreshCw,
  TrendingUp,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { DomainAnalytics } from '@/components/domains/DomainAnalytics';
import ExportDialog from '@/components/analytics/ExportDialog';
import { exportDomainAnalytics } from '@/lib/api/domains';
import { useDomain } from '@/hooks/useDomains';
import { usePlanHistory } from '@/hooks/usePlanHistory';
import { HistoryCut, HistoryReach } from '@/components/analytics/HistoryReach';
import { toast } from 'sonner';
import { format, subDays, subMonths } from 'date-fns';

export default function DomainAnalyticsPage() {
  const params = useParams();
  const router = useRouter();
  const domainId = params.id as string;

  // Date range state
  const [dateRange, setDateRange] = React.useState<{
    start: Date;
    end: Date;
    label: string;
  }>({
    start: subDays(new Date(), 30),
    end: new Date(),
    label: 'Last 30 Days',
  });

  // Fetch domain
  const { data: domain, isLoading, error, refetch } = useDomain(domainId);

  // A range that starts before the analytics history of the plan would come
  // back shorter than its label says, so it is not offered
  const earliest = usePlanHistory()?.earliest;

  // Predefined date ranges
  const dateRanges = [
    {
      label: 'Last 7 Days',
      start: subDays(new Date(), 7),
      end: new Date(),
    },
    {
      label: 'Last 30 Days',
      start: subDays(new Date(), 30),
      end: new Date(),
    },
    {
      label: 'Last 90 Days',
      start: subDays(new Date(), 90),
      end: new Date(),
    },
    {
      label: 'Last 6 Months',
      start: subMonths(new Date(), 6),
      end: new Date(),
    },
    {
      label: 'Last Year',
      start: subMonths(new Date(), 12),
      end: new Date(),
    },
  ].filter((range) => !earliest || range.start >= earliest);

  const handleRefresh = () => {
    refetch();
    toast.success('Analytics refreshed');
  };

  const [exportOpen, setExportOpen] = React.useState(false);

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-[600px] w-full" />
      </div>
    );
  }

  if (error || !domain) {
    return (
      <div className="space-y-6">
        <Button
          variant="ghost"
          onClick={() => router.push('/dashboard/domains')}
          className="gap-2"
        >
          <ChevronLeft className="h-4 w-4" />
          Back to Domains
        </Button>

        <Card className="border-red-500/50 bg-red-500/10">
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <TrendingUp className="h-5 w-5 text-red-600" />
              <div className="flex-1">
                <p className="font-medium text-red-600">Failed to load domain</p>
                <p className="text-sm text-muted-foreground">
                  {error instanceof Error ? error.message : 'Domain not found'}
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={() => refetch()}>
                Try Again
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header with gradient background */}
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-orange-600 via-amber-600 to-yellow-500 p-8 text-white shadow-2xl">
        <div className="absolute inset-0 bg-[url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNjAiIGhlaWdodD0iNjAiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PGRlZnM+PHBhdHRlcm4gaWQ9ImdyaWQiIHdpZHRoPSI2MCIgaGVpZ2h0PSI2MCIgcGF0dGVyblVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+PHBhdGggZD0iTSAxMCAwIEwgMCAwIDAgMTAiIGZpbGw9Im5vbmUiIHN0cm9rZT0id2hpdGUiIHN0cm9rZS1vcGFjaXR5PSIwLjA1IiBzdHJva2Utd2lkdGg9IjEiLz48L3BhdHRlcm4+PC9kZWZzPjxyZWN0IHdpZHRoPSIxMDAlIiBoZWlnaHQ9IjEwMCUiIGZpbGw9InVybCgjZ3JpZCkiLz48L3N2Zz4=')] opacity-30" />

        <div className="relative space-y-4">
          {/* Breadcrumb */}
          <Button
            variant="ghost"
            onClick={() => router.push('/dashboard/domains')}
            className="gap-2 text-white hover:bg-white/20 hover:text-white -ml-2"
          >
            <ChevronLeft className="h-4 w-4" />
            Back to Domains
          </Button>

          {/* Title Section */}
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h1 className="text-4xl font-bold tracking-tight">{domain.domain}</h1>
              <p className="mt-2 text-lg text-white/90">
                Analytics for your custom domain
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <Button
                variant="outline"
                onClick={handleRefresh}
                className="border-white/20 bg-white/10 text-white hover:bg-white/20 hover:text-white backdrop-blur-sm"
              >
                <RefreshCw className="mr-2 h-4 w-4" />
                Refresh
              </Button>
              <Button
                variant="outline"
                onClick={() => setExportOpen(true)}
                className="border-white/20 bg-white/10 text-white hover:bg-white/20 hover:text-white backdrop-blur-sm"
              >
                <Download className="mr-2 h-4 w-4" />
                Export
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* Date Range Selector */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Calendar className="h-5 w-5 text-orange-600" />
            Date Range
          </CardTitle>
          <CardDescription>
            Select a time period to view analytics
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-2">
            {dateRanges.map((range) => (
              <Button
                key={range.label}
                variant={dateRange.label === range.label ? 'default' : 'outline'}
                size="sm"
                onClick={() => setDateRange(range)}
                className={
                  dateRange.label === range.label
                    ? 'bg-orange-600 text-white hover:bg-orange-700'
                    : ''
                }
              >
                {range.label}
              </Button>
            ))}
          </div>
          <p className="mt-4 text-sm text-muted-foreground">
            Showing data from {format(dateRange.start, 'PPP')} to{' '}
            {format(dateRange.end, 'PPP')}
          </p>
          <HistoryReach className="mt-1" />
          <HistoryCut start={dateRange.start} className="mt-1" />
        </CardContent>
      </Card>

      {/* Analytics Component */}
      <DomainAnalytics
        domain={domain}
        startDate={dateRange.start}
        endDate={dateRange.end}
      />

      {/* The clicks of the period that is shown, as a file */}
      {exportOpen && (
        <ExportDialog
          open
          onClose={() => setExportOpen(false)}
          dateRange={dateRange}
          download={(format, range) => exportDomainAnalytics(domainId, format, range)}
        />
      )}
    </div>
  );
}
