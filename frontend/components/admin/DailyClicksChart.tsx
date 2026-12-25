'use client';

import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatNumber, formatUtcDate } from './format';

const axisDay = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

/** Clicks per UTC day. The page also offers the numbers as a table. */
export default function DailyClicksChart({
  days,
}: {
  days: { date: string; count: number }[];
}) {
  return (
    <div aria-hidden="true" className="h-72 text-muted-foreground">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          accessibilityLayer={false}
          data={days}
          margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
        >
          <CartesianGrid
            vertical={false}
            stroke="currentColor"
            strokeOpacity={0.2}
          />
          <XAxis
            dataKey="date"
            tickFormatter={(date: string) => axisDay.format(new Date(date))}
            tick={{ fill: 'currentColor', fontSize: 12 }}
            tickLine={false}
            axisLine={{ stroke: 'currentColor', strokeOpacity: 0.4 }}
            minTickGap={24}
          />
          <YAxis
            allowDecimals={false}
            tickFormatter={(value: number) => formatNumber(value)}
            tick={{ fill: 'currentColor', fontSize: 12 }}
            tickLine={false}
            axisLine={false}
            width={56}
          />
          <Tooltip
            cursor={{ fill: 'currentColor', fillOpacity: 0.08 }}
            content={({ active, payload }) => {
              const day = payload?.[0]?.payload as
                | { date: string; count: number }
                | undefined;
              if (!active || !day) return null;
              return (
                <div className="rounded-md border border-border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md">
                  <p className="text-muted-foreground">
                    {formatUtcDate(day.date)}
                  </p>
                  <p className="font-semibold">
                    {formatNumber(day.count)} clicks
                  </p>
                </div>
              );
            }}
          />
          <Bar
            dataKey="count"
            fill="#EA580C"
            radius={[4, 4, 0, 0]}
            maxBarSize={24}
            isAnimationActive={false}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
