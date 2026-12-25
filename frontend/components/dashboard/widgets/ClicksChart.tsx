'use client';

import { useState } from 'react';
import { subDays } from 'date-fns';
import AnalyticsClicksChart from '@/components/analytics/ClicksChart';

/** Clicks across all links over the last 30 days */
export function ClicksChart() {
  const [dateRange] = useState(() => ({ start: subDays(new Date(), 30), end: new Date() }));
  return <AnalyticsClicksChart linkId="all" dateRange={dateRange} />;
}
