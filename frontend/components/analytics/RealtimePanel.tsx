'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Activity, MapPin, Monitor, Globe, ExternalLink, Clock, Wifi, WifiOff } from 'lucide-react';
import type { RealtimeClick } from '@/types/analytics';
import { formatDistanceToNow } from 'date-fns';
import { getPerformance, getUserAnalytics } from '@/lib/api/analytics';
import { historyLabel } from '@/lib/analytics-retention';
import { usePlanHistory } from '@/hooks/usePlanHistory';
import { useWebSocket } from '@/hooks/useWebSocket';
import type { RealtimeClickEvent } from '@/lib/websocket';

interface RealtimePanelProps {
  linkId: string;
}

/**
 * Convert WebSocket click event to RealtimeClick format
 */
function convertToRealtimeClick(event: RealtimeClickEvent): RealtimeClick {
  return {
    id: event.id,
    timestamp: event.timestamp,
    country: event.country,
    countryCode: event.countryCode,
    city: event.city,
    device: event.device,
    browser: event.browser,
    os: event.os,
    referrer: event.referrer,
  };
}

function ClickItem({ click, isNew = false }: { click: RealtimeClick; isNew?: boolean }) {
  const getDeviceIcon = (device: string) => {
    switch (device.toLowerCase()) {
      case 'mobile':
        return '📱';
      case 'tablet':
        return '📱';
      case 'desktop':
        return '💻';
      default:
        return '🖥️';
    }
  };

  return (
    <div className={`flex items-start gap-3 rounded-lg border p-3 hover:bg-muted/50 transition-colors ${isNew ? 'animate-pulse bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800' : 'animate-fade-in'}`}>
      {/* Device Icon */}
      <div className="text-2xl">{getDeviceIcon(click.device)}</div>

      {/* Click Info */}
      <div className="flex-1 min-w-0 space-y-1">
        <div className="flex items-center gap-2">
          <MapPin className="h-3 w-3 text-muted-foreground" />
          <span className="text-sm font-medium">
            {click.city}, {click.country}
          </span>
          <span className="text-xs text-muted-foreground">
            {click.countryCode}
          </span>
        </div>

        <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
          <div className="flex items-center gap-1">
            <Monitor className="h-3 w-3" />
            {click.device}
          </div>
          <div className="flex items-center gap-1">
            <Globe className="h-3 w-3" />
            {click.browser}
          </div>
          <span>-</span>
          <span>{click.os}</span>
        </div>

        {click.referrer && click.referrer !== 'Direct' && (
          <div className="flex items-center gap-1 text-xs text-muted-foreground truncate">
            <ExternalLink className="h-3 w-3" />
            <span className="truncate">{click.referrer}</span>
          </div>
        )}
      </div>

      {/* Timestamp */}
      <div className="text-xs text-muted-foreground whitespace-nowrap">
        {formatDistanceToNow(new Date(click.timestamp), { addSuffix: true })}
      </div>
    </div>
  );
}

export default function RealtimePanel({ linkId }: RealtimePanelProps) {
  const isGlobalView = linkId === 'all';
  const history = usePlanHistory();
  const [now, setNow] = useState(() => Date.now());
  const live = useWebSocket({
    linkId: isGlobalView ? undefined : linkId,
    subscribeToUserAnalytics: isGlobalView,
    maxClickHistory: 50,
  });

  // Re-evaluate the "last 5 minutes" window while nothing else changes
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);

  const clicks: RealtimeClick[] = live.recentClicks
    .filter((click) => isGlobalView || click.linkId === linkId)
    .map(convertToRealtimeClick);
  const age = (click: RealtimeClick) => now - new Date(click.timestamp).getTime();
  const lastFiveMinutes = clicks.filter((click) => age(click) < 5 * 60 * 1000).length;

  const { data: totalClicks, isLoading } = useQuery({
    queryKey: ['analytics-realtime-total', linkId],
    // Both of these count over the whole analytics history of the plan
    queryFn: async () =>
      isGlobalView
        ? (await getUserAnalytics()).totalClicks
        : (await getPerformance(linkId, { start: new Date(), end: new Date() })).totalClicks,
    refetchInterval: 60000,
  });

  const stats = [
    {
      title: `Clicks, ${historyLabel(history)}`,
      value: totalClicks ?? (isLoading ? '-' : 'N/A'),
      icon: Activity,
    },
    { title: 'Received Live', value: clicks.length, icon: Monitor },
    { title: 'Last 5 Minutes', value: lastFiveMinutes, icon: Clock },
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {stats.map(({ title, value, icon: Icon }) => (
          <Card key={title}>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">{title}</CardTitle>
              <Icon className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{value}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>Live Click Feed</CardTitle>
          <Badge variant="outline" className="gap-1">
            {live.isConnected ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
            {live.isConnected ? 'Live' : 'Offline'}
          </Badge>
        </CardHeader>
        <CardContent>
          {clicks.length > 0 ? (
            <div className="space-y-2 max-h-[500px] overflow-y-auto">
              {clicks.map((click) => (
                <ClickItem key={click.id} click={click} isNew={age(click) < 3000} />
              ))}
            </div>
          ) : (
            <p className="py-8 text-center text-muted-foreground">
              {live.isConnected
                ? 'Waiting for clicks. New ones appear here as they happen.'
                : 'Live updates are unavailable. The total above still refreshes every minute.'}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
