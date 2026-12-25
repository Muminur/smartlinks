import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

// Fixed heights keep server and client markup identical
const BAR_HEIGHTS = ['45%', '70%', '55%', '90%', '65%', '80%', '50%'];

interface ChartSkeletonProps {
  /** Tailwind height class for the whole placeholder, e.g. "h-96" */
  height?: string;
  className?: string;
}

/** Loading placeholder for chart cards and chart-sized widgets. */
export function ChartSkeleton({ height = 'h-64', className }: ChartSkeletonProps) {
  return (
    <div
      role="status"
      aria-label="Loading chart"
      className={cn(
        'flex w-full flex-col gap-4 rounded-lg border bg-card p-4 shadow-sm',
        height,
        className
      )}
    >
      <Skeleton className="h-4 w-32 shrink-0" />
      <div className="flex min-h-0 flex-1 items-end gap-2">
        {BAR_HEIGHTS.map((barHeight, index) => (
          <Skeleton key={index} className="flex-1" height={barHeight} />
        ))}
      </div>
    </div>
  );
}
