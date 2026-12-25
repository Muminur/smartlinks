'use client';

import React from 'react';
import dynamic from 'next/dynamic';
import {
  TrendingUp,
  Users,
  MousePointerClick,
  ExternalLink,
  Calendar,
  Globe,
  ArrowUpRight,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/skeleton';
import { useDomainAnalytics } from '@/hooks/useDomains';
import type { Domain } from '@/lib/api/domains';
import { format, subDays } from 'date-fns';

// Dynamically import Recharts components
const LineChart = dynamic(() => import('recharts').then((mod) => mod.LineChart), { ssr: false });
const Line = dynamic(() => import('recharts').then((mod) => mod.Line), { ssr: false });
const AreaChart = dynamic(() => import('recharts').then((mod) => mod.AreaChart), { ssr: false });
const Area = dynamic(() => import('recharts').then((mod) => mod.Area), { ssr: false });
const BarChart = dynamic(() => import('recharts').then((mod) => mod.BarChart), { ssr: false });
const Bar = dynamic(() => import('recharts').then((mod) => mod.Bar), { ssr: false });
const XAxis = dynamic(() => import('recharts').then((mod) => mod.XAxis), { ssr: false });
const YAxis = dynamic(() => import('recharts').then((mod) => mod.YAxis), { ssr: false });
const CartesianGrid = dynamic(() => import('recharts').then((mod) => mod.CartesianGrid), { ssr: false });
const Tooltip = dynamic(() => import('recharts').then((mod) => mod.Tooltip), { ssr: false });
const ResponsiveContainer = dynamic(() => import('recharts').then((mod) => mod.ResponsiveContainer), { ssr: false });
const Legend = dynamic(() => import('recharts').then((mod) => mod.Legend), { ssr: false });

interface DomainAnalyticsProps {
  domain: Domain;
  startDate?: Date;
  endDate?: Date;
}

// Custom tooltip component
const CustomTooltip = ({ active, payload }: { active?: boolean; payload?: unknown[] }) => {
  if (active && payload && payload.length) {
    const data = payload[0] as { value: number; payload: { date: string } };
    return (
      <div className="rounded-lg border border-orange-500/20 bg-white/95 p-3 shadow-lg backdrop-blur-sm dark:bg-gray-900/95">
        <p className="text-sm font-medium">{data.payload.date}</p>
        <p className="text-lg font-bold text-orange-600">
          {data.value.toLocaleString()} clicks
        </p>
      </div>
    );
  }
  return null;
};

export function DomainAnalytics({ domain, startDate, endDate }: DomainAnalyticsProps) {
  const { data: analytics, isLoading, error } = useDomainAnalytics(
    domain._id,
    {
      startDate: startDate?.toISOString(),
      endDate: endDate?.toISOString(),
    }
  );

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {[...Array(3)].map((_, i) => (
            <Card key={i}>
              <CardContent className="pt-6">
                <Skeleton className="h-20 w-full" />
              </CardContent>
            </Card>
          ))}
        </div>
        <Card>
          <CardContent className="pt-6">
            <Skeleton className="h-[300px] w-full" />
          </CardContent>
        </Card>
      </div>
    );
  }

  if (error) {
    return (
      <Card className="border-red-500/50 bg-red-500/10">
        <CardContent className="pt-6">
          <div className="flex items-center gap-3">
            <TrendingUp className="h-5 w-5 text-red-600" />
            <div>
              <p className="font-medium text-red-600">Failed to load analytics</p>
              <p className="text-sm text-muted-foreground">
                {error instanceof Error ? error.message : 'An unexpected error occurred'}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (!analytics) {
    return null;
  }

  // Format chart data
  const chartData = analytics.clickTrend.map((item) => ({
    date: format(new Date(item.date), 'MMM dd'),
    clicks: item.count,
  }));

  return (
    <div className="space-y-6">
      {/* Stats Cards */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Card className="border-orange-500/20 bg-gradient-to-br from-orange-500/5 to-orange-500/10 hover:shadow-lg transition-all duration-300">
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-muted-foreground">Total Clicks</p>
                <p className="mt-2 text-3xl font-bold text-orange-600">
                  {analytics.totalClicks.toLocaleString()}
                </p>
              </div>
              <div className="rounded-lg bg-orange-100 p-3 dark:bg-orange-950">
                <MousePointerClick className="h-6 w-6 text-orange-600 dark:text-orange-400" />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="border-blue-500/20 bg-gradient-to-br from-blue-500/5 to-blue-500/10 hover:shadow-lg transition-all duration-300">
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-muted-foreground">Unique Visitors</p>
                <p className="mt-2 text-3xl font-bold text-blue-600">
                  {analytics.uniqueVisitors.toLocaleString()}
                </p>
              </div>
              <div className="rounded-lg bg-blue-100 p-3 dark:bg-blue-950">
                <Users className="h-6 w-6 text-blue-600 dark:text-blue-400" />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="border-purple-500/20 bg-gradient-to-br from-purple-500/5 to-purple-500/10 hover:shadow-lg transition-all duration-300">
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-muted-foreground">Avg. CTR</p>
                <p className="mt-2 text-3xl font-bold text-purple-600">
                  {analytics.totalClicks > 0
                    ? ((analytics.uniqueVisitors / analytics.totalClicks) * 100).toFixed(1)
                    : '0'}
                  %
                </p>
              </div>
              <div className="rounded-lg bg-purple-100 p-3 dark:bg-purple-950">
                <TrendingUp className="h-6 w-6 text-purple-600 dark:text-purple-400" />
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Charts */}
      <Tabs defaultValue="trend" className="space-y-4">
        <TabsList className="grid w-full grid-cols-3">
          <TabsTrigger value="trend">Click Trend</TabsTrigger>
          <TabsTrigger value="links">Top Links</TabsTrigger>
          <TabsTrigger value="sources">Traffic Sources</TabsTrigger>
        </TabsList>

        {/* Click Trend Chart */}
        <TabsContent value="trend" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Calendar className="h-5 w-5 text-orange-600" />
                Click Trend Over Time
              </CardTitle>
              <CardDescription>
                Daily clicks for {domain.domain} over the selected period
              </CardDescription>
            </CardHeader>
            <CardContent>
              {chartData.length === 0 ? (
                <div className="flex h-[300px] items-center justify-center text-muted-foreground">
                  <p>No click data available for this period</p>
                </div>
              ) : (
                <ResponsiveContainer width="100%" height={300}>
                  <AreaChart data={chartData}>
                    <defs>
                      <linearGradient id="colorClicks" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#f97316" stopOpacity={0.3} />
                        <stop offset="95%" stopColor="#f97316" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                    <XAxis
                      dataKey="date"
                      className="text-xs text-muted-foreground"
                      tick={{ fill: 'currentColor' }}
                    />
                    <YAxis
                      className="text-xs text-muted-foreground"
                      tick={{ fill: 'currentColor' }}
                    />
                    <Tooltip content={<CustomTooltip />} />
                    <Area
                      type="monotone"
                      dataKey="clicks"
                      stroke="#f97316"
                      strokeWidth={2}
                      fill="url(#colorClicks)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Top Links */}
        <TabsContent value="links" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <ExternalLink className="h-5 w-5 text-orange-600" />
                Top Performing Links
              </CardTitle>
              <CardDescription>
                Links on {domain.domain} with the most clicks
              </CardDescription>
            </CardHeader>
            <CardContent>
              {analytics.topLinks.length === 0 ? (
                <div className="flex h-[300px] items-center justify-center text-muted-foreground">
                  <p>No links found for this domain</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {analytics.topLinks.slice(0, 10).map((link, index) => (
                    <div
                      key={link.linkId}
                      className="flex items-center justify-between rounded-lg border border-border p-4 transition-all hover:border-orange-500/50 hover:bg-orange-500/5"
                    >
                      <div className="flex items-center gap-4">
                        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-orange-100 text-lg font-bold text-orange-600 dark:bg-orange-950">
                          {index + 1}
                        </div>
                        <div>
                          <p className="font-mono font-medium">/{link.slug}</p>
                          <p className="text-sm text-muted-foreground">
                            {link.clicks.toLocaleString()} clicks
                          </p>
                        </div>
                      </div>
                      <div className="rounded-lg bg-gradient-to-r from-orange-500 to-amber-500 px-4 py-2 font-bold text-white shadow-lg">
                        {link.clicks.toLocaleString()}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Traffic Sources */}
        <TabsContent value="sources" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Globe className="h-5 w-5 text-orange-600" />
                Traffic Sources
              </CardTitle>
              <CardDescription>
                Where your visitors are coming from
              </CardDescription>
            </CardHeader>
            <CardContent>
              {(!analytics.referrers || analytics.referrers.length === 0) &&
              (!analytics.countries || analytics.countries.length === 0) ? (
                <div className="flex h-[300px] items-center justify-center text-muted-foreground">
                  <p>Traffic source data not available</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                  {/* Referrers */}
                  {analytics.referrers && analytics.referrers.length > 0 && (
                    <div className="space-y-4">
                      <h3 className="font-semibold">Top Referrers</h3>
                      {analytics.referrers.slice(0, 5).map((referrer, index) => (
                        <div
                          key={index}
                          className="flex items-center justify-between rounded-lg border border-border p-3 transition-all hover:border-orange-500/50"
                        >
                          <span className="text-sm font-medium truncate flex-1 mr-3">
                            {referrer.source || 'Direct'}
                          </span>
                          <span className="font-bold text-orange-600">
                            {referrer.count.toLocaleString()}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Countries */}
                  {analytics.countries && analytics.countries.length > 0 && (
                    <div className="space-y-4">
                      <h3 className="font-semibold">Top Countries</h3>
                      {analytics.countries.slice(0, 5).map((country, index) => (
                        <div
                          key={index}
                          className="flex items-center justify-between rounded-lg border border-border p-3 transition-all hover:border-orange-500/50"
                        >
                          <span className="text-sm font-medium">
                            {country.country || 'Unknown'}
                          </span>
                          <span className="font-bold text-orange-600">
                            {country.count.toLocaleString()}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Domain Info */}
      <Card className="border-orange-500/20 bg-gradient-to-r from-orange-50 to-amber-50 dark:from-orange-950/20 dark:to-amber-950/20">
        <CardContent className="pt-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Globe className="h-5 w-5 text-orange-600" />
              <div>
                <p className="font-semibold">{domain.domain}</p>
                <p className="text-sm text-muted-foreground">
                  Added on {format(new Date(domain.createdAt), 'PPP')}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <ArrowUpRight className="h-4 w-4" />
              <span>
                {analytics.topLinks.length} link{analytics.topLinks.length !== 1 ? 's' : ''}
              </span>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
