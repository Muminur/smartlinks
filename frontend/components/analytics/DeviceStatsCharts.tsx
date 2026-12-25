'use client';

import dynamic from 'next/dynamic';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Monitor, Smartphone, Globe } from 'lucide-react';
import { CHART_COLORS_ARRAY } from '@/lib/constants';
import { errorWithWait } from '@/lib/utils/format-wait';
import { getDeviceAnalytics } from '@/lib/api/analytics';
import type { DateRange, DeviceData, BrowserData, OSData } from '@/types/analytics';

// Dynamically import Recharts components
const BarChart = dynamic(() => import('recharts').then((mod) => mod.BarChart), { ssr: false });
const Bar = dynamic(() => import('recharts').then((mod) => mod.Bar), { ssr: false });
const XAxis = dynamic(() => import('recharts').then((mod) => mod.XAxis), { ssr: false });
const YAxis = dynamic(() => import('recharts').then((mod) => mod.YAxis), { ssr: false });
const CartesianGrid = dynamic(() => import('recharts').then((mod) => mod.CartesianGrid), { ssr: false });
const Tooltip = dynamic(() => import('recharts').then((mod) => mod.Tooltip), { ssr: false });
const ResponsiveContainer = dynamic(() => import('recharts').then((mod) => mod.ResponsiveContainer), { ssr: false });
const Cell = dynamic(() => import('recharts').then((mod) => mod.Cell), { ssr: false });

interface DeviceStatsChartsProps {
  linkId: string;
  dateRange: DateRange;
}

function DeviceChart({ data, isLoading }: { data?: DeviceData[]; isLoading: boolean }) {
  if (isLoading) {
    return <Skeleton className="h-[250px] w-full" />;
  }

  if (!data || data.length === 0) {
    return (
      <div className="h-[250px] flex items-center justify-center">
        <p className="text-muted-foreground">No device data available</p>
      </div>
    );
  }

  return (
    <ResponsiveContainer width="100%" height={250}>
      <BarChart data={data} margin={{ top: 5, right: 30, left: 20, bottom: 5 }}>
        <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
        <XAxis dataKey="device" className="text-xs" />
        <YAxis className="text-xs" />
        <Tooltip
          contentStyle={{
            backgroundColor: 'hsl(var(--card))',
            border: '1px solid hsl(var(--border))',
            borderRadius: '8px',
          }}
          formatter={(value) => [
            `${Number(value).toLocaleString()} (${data.find(d => d.clicks === Number(value))?.percentage.toFixed(1)}%)`,
            'Clicks',
          ]}
        />
        <Bar dataKey="clicks" radius={[8, 8, 0, 0]}>
          {data.map((_, index) => (
            <Cell key={`cell-${index}`} fill={CHART_COLORS_ARRAY[index % CHART_COLORS_ARRAY.length]} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

function BrowserChart({ data, isLoading }: { data?: BrowserData[]; isLoading: boolean }) {
  if (isLoading) {
    return <Skeleton className="h-[250px] w-full" />;
  }

  if (!data || data.length === 0) {
    return (
      <div className="h-[250px] flex items-center justify-center">
        <p className="text-muted-foreground">No browser data available</p>
      </div>
    );
  }

  return (
    <ResponsiveContainer width="100%" height={250}>
      <BarChart data={data} margin={{ top: 5, right: 30, left: 20, bottom: 5 }}>
        <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
        <XAxis dataKey="browser" className="text-xs" />
        <YAxis className="text-xs" />
        <Tooltip
          contentStyle={{
            backgroundColor: 'hsl(var(--card))',
            border: '1px solid hsl(var(--border))',
            borderRadius: '8px',
          }}
          formatter={(value) => [
            `${Number(value).toLocaleString()} (${data.find(d => d.clicks === Number(value))?.percentage.toFixed(1)}%)`,
            'Clicks',
          ]}
        />
        <Bar dataKey="clicks" radius={[8, 8, 0, 0]}>
          {data.map((_, index) => (
            <Cell key={`cell-${index}`} fill={CHART_COLORS_ARRAY[index % CHART_COLORS_ARRAY.length]} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

function OSChart({ data, isLoading }: { data?: OSData[]; isLoading: boolean }) {
  if (isLoading) {
    return <Skeleton className="h-[250px] w-full" />;
  }

  if (!data || data.length === 0) {
    return (
      <div className="h-[250px] flex items-center justify-center">
        <p className="text-muted-foreground">No OS data available</p>
      </div>
    );
  }

  return (
    <ResponsiveContainer width="100%" height={250}>
      <BarChart data={data} margin={{ top: 5, right: 30, left: 20, bottom: 5 }}>
        <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
        <XAxis dataKey="os" className="text-xs" />
        <YAxis className="text-xs" />
        <Tooltip
          contentStyle={{
            backgroundColor: 'hsl(var(--card))',
            border: '1px solid hsl(var(--border))',
            borderRadius: '8px',
          }}
          formatter={(value) => [
            `${Number(value).toLocaleString()} (${data.find(d => d.clicks === Number(value))?.percentage.toFixed(1)}%)`,
            'Clicks',
          ]}
        />
        <Bar dataKey="clicks" radius={[8, 8, 0, 0]}>
          {data.map((_, index) => (
            <Cell key={`cell-${index}`} fill={CHART_COLORS_ARRAY[index % CHART_COLORS_ARRAY.length]} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

export default function DeviceStatsCharts({ linkId, dateRange }: DeviceStatsChartsProps) {
  const { data, isLoading: deviceLoading, error } = useQuery({
    queryKey: ['analytics-devices', linkId, dateRange],
    queryFn: () => getDeviceAnalytics(linkId, dateRange),
  });

  const deviceStats: DeviceData[] =
    data?.deviceTypeBreakdown.map((d) => ({ ...d, device: d.deviceType || 'Unknown' })) ?? [];
  const browserStats: BrowserData[] =
    data?.browserDistribution.map((d) => ({ ...d, browser: d.browser || 'Unknown' })) ?? [];
  const osStats: OSData[] =
    data?.osDistribution.map((d) => ({ ...d, os: d.os || 'Unknown' })) ?? [];

  if (error) {
    return (
      <Card>
        <CardContent className="p-6">
          <p role="alert" className="text-sm text-red-500">
            {errorWithWait(error, 'Failed to load device statistics')}
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      {/* Device Types */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Monitor className="h-5 w-5 text-muted-foreground" />
            <CardTitle>Device Types</CardTitle>
          </div>
        </CardHeader>
        <CardContent>
          <DeviceChart data={deviceStats} isLoading={deviceLoading} />
        </CardContent>
      </Card>

      {/* Browsers */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Globe className="h-5 w-5 text-muted-foreground" />
            <CardTitle>Browsers</CardTitle>
          </div>
        </CardHeader>
        <CardContent>
          <BrowserChart data={browserStats} isLoading={deviceLoading} />
        </CardContent>
      </Card>

      {/* Operating Systems */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Smartphone className="h-5 w-5 text-muted-foreground" />
            <CardTitle>Operating Systems</CardTitle>
          </div>
        </CardHeader>
        <CardContent>
          <OSChart data={osStats} isLoading={deviceLoading} />
        </CardContent>
      </Card>
    </div>
  );
}
