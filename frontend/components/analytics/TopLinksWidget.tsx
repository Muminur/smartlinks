'use client';

import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { TrendingUp, TrendingDown, Link2, ExternalLink } from 'lucide-react';
import { getTrending } from '@/lib/api/analytics';
import { usePlanHistory } from '@/hooks/usePlanHistory';
import type { DateRange } from '@/types/analytics';
import { cn } from '@/lib/utils';

interface TopLinksWidgetProps {
  dateRange: DateRange;
}

export default function TopLinksWidget({ dateRange }: TopLinksWidgetProps) {
  // The trending endpoint takes a period, not a date range
  const days = (dateRange.end.getTime() - dateRange.start.getTime()) / (24 * 60 * 60 * 1000);
  const period = days <= 1 ? 'day' : days <= 7 ? 'week' : 'month';

  const history = usePlanHistory();
  const {
    data: trending,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['analytics-top-links', period],
    queryFn: () => getTrending(period, 10),
    refetchInterval: 60000,
  });
  const data = trending?.links;

  if (error) {
    return (
      <Card>
        <CardContent className="p-6">
          <p className="text-sm text-red-500">Failed to load top links</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Link2 className="h-5 w-5 text-muted-foreground" />
          <CardTitle>Trending Links (last {period})</CardTitle>
        </div>
      </CardHeader>
      <CardContent>
        {trending?.isComparisonCut && (
          <p className="mb-3 text-sm text-muted-foreground">
            Growth is compared with the period before, which{' '}
            {history
              ? `the ${history.days} days of analytics history in your plan cover`
              : 'the analytics history in your plan covers'}{' '}
            only in part.
          </p>
        )}
        {isLoading ? (
          <div className="space-y-3">
            {[...Array(5)].map((_, i) => (
              <Skeleton key={i} className="h-16 w-full" />
            ))}
          </div>
        ) : data && data.length > 0 ? (
          <div className="space-y-3">
            {data.map((link, index) => (
              <div
                key={link.linkId}
                className="flex items-center gap-3 rounded-lg border p-3 hover:bg-muted/50 transition-colors"
              >
                {/* Rank */}
                <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/10 text-sm font-bold text-primary">
                  {index + 1}
                </div>

                {/* Link Info */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium truncate">{link.slug}</span>
                    <a
                      href={link.shortUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                  <p className="text-xs text-muted-foreground truncate">
                    {link.title || link.shortUrl}
                  </p>
                </div>

                {/* Stats */}
                <div className="text-right">
                  <div className="font-semibold">{link.currentClicks.toLocaleString()}</div>
                  <div
                    className={cn(
                      'flex items-center gap-1 text-xs',
                      link.growthPercentage >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-red-600 dark:text-red-400'
                    )}
                  >
                    {link.growthPercentage >= 0 ? (
                      <TrendingUp className="h-3 w-3" />
                    ) : (
                      <TrendingDown className="h-3 w-3" />
                    )}
                    {Math.abs(link.growthPercentage).toFixed(1)}%
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="py-8 text-center">
            <p className="text-muted-foreground">No data available</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
