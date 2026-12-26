'use client';

import { useEffect } from 'react';
import dynamic from 'next/dynamic';
import { Link as LinkIcon, MousePointerClick, TrendingUp, Globe } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { StatsCard } from '@/components/dashboard/widgets/StatsCard';
import { ChartSkeleton } from '@/components/ui/ChartSkeleton';
import { useAuthStore } from '@/stores/auth-store';
import { getUserAnalytics } from '@/lib/api/analytics';
import { historyLabel } from '@/lib/analytics-retention';
import { usePlanHistory } from '@/hooks/usePlanHistory';
import { clicksPerVisitor } from '@/lib/utils/clicks-per-visitor';
import { errorWithWait } from '@/lib/utils/format-wait';
import { announceToScreenReader } from '@/lib/accessibility';

// Dynamically import chart widgets with loading states
const RecentLinks = dynamic(
  () => import('@/components/dashboard/widgets/RecentLinks').then((mod) => ({ default: mod.RecentLinks })),
  {
    loading: () => <ChartSkeleton height="h-64" />,
  }
);

const ClicksChart = dynamic(
  () => import('@/components/dashboard/widgets/ClicksChart').then((mod) => ({ default: mod.ClicksChart })),
  {
    loading: () => <ChartSkeleton height="h-96" />,
    ssr: false,
  }
);

const TopPerformingLinks = dynamic(
  () => import('@/components/dashboard/widgets/TopPerformingLinks').then((mod) => ({ default: mod.TopPerformingLinks })),
  {
    loading: () => <ChartSkeleton height="h-96" />,
  }
);

/**
 * Format large numbers for display (e.g., 24500 -> "24.5K")
 */
function formatNumber(num: number): string | number {
  if (num >= 1000000) {
    return `${(num / 1000000).toFixed(1)}M`;
  }
  if (num >= 1000) {
    return `${(num / 1000).toFixed(1)}K`;
  }
  return num;
}

export default function DashboardPage() {
  const { user } = useAuthStore();
  // Clicks and visitors are counted over the analytics history of the plan
  const clicksPeriod = historyLabel(usePlanHistory());

  // Fetch user analytics summary
  const {
    data: analytics,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['user-analytics'],
    queryFn: getUserAnalytics,
    staleTime: 60000, // 1 minute
  });

  // Announce dashboard loaded to screen readers
  useEffect(() => {
    if (!isLoading && analytics) {
      announceToScreenReader('Dashboard loaded');
    }
  }, [isLoading, analytics]);

  return (
    <div className="space-y-8">
      {/* Welcome Section */}
      <div>
        <h1 className="text-3xl font-bold">
          Welcome back, {user?.name?.split(' ')[0] || 'there'}!
        </h1>
        <p className="text-muted-foreground mt-1">
          Here&apos;s what&apos;s happening with your links today.
        </p>
      </div>

      {/* Error State */}
      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 dark:border-red-800 dark:bg-red-950">
          <p className="text-sm text-red-600 dark:text-red-400">
            {errorWithWait(error, 'Failed to load analytics data. Please try refreshing the page.')}
          </p>
        </div>
      )}

      {/* Stats Grid */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
        <StatsCard
          title="Total Links"
          value={isLoading ? '-' : (analytics?.totalLinks ?? 0)}
          changeLabel="in your account"
          icon={LinkIcon}
          iconColor="text-orange-600 dark:text-orange-400"
          iconBgColor="bg-orange-100 dark:bg-orange-950"
          delay={0}
        />
        <StatsCard
          title="Total Clicks"
          value={isLoading ? '-' : formatNumber(analytics?.totalClicks ?? 0)}
          changeLabel={clicksPeriod}
          icon={MousePointerClick}
          iconColor="text-orange-600 dark:text-orange-400"
          iconBgColor="bg-orange-100 dark:bg-orange-950"
          delay={0.1}
        />
        <StatsCard
          title="Unique Visitors"
          value={isLoading ? '-' : formatNumber(analytics?.uniqueVisitors ?? 0)}
          changeLabel={clicksPeriod}
          icon={TrendingUp}
          iconColor="text-orange-600 dark:text-orange-400"
          iconBgColor="bg-orange-100 dark:bg-orange-950"
          delay={0.2}
        />
        {/* Only clicks are counted, so there is no rate of clicks to show */}
        <StatsCard
          title="Clicks per Visitor"
          value={
            isLoading
              ? '-'
              : clicksPerVisitor(analytics?.totalClicks ?? 0, analytics?.uniqueVisitors ?? 0)
          }
          changeLabel={clicksPeriod}
          icon={Globe}
          iconColor="text-orange-600 dark:text-orange-400"
          iconBgColor="bg-orange-100 dark:bg-orange-950"
          delay={0.3}
        />
      </div>

      {/* Charts and Analytics */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <ClicksChart />
        <TopPerformingLinks />
      </div>

      {/* Recent Activity */}
      <RecentLinks />
    </div>
  );
}
