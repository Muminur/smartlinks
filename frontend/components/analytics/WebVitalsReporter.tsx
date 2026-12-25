'use client';

import { useReportWebVitals } from 'next/web-vitals';
import { reportWebVitals } from '@/lib/vitals';

/** Forwards Core Web Vitals to `reportWebVitals`. Renders nothing. */
export function WebVitalsReporter() {
  // reportWebVitals is module-level, so observers are registered with a stable callback.
  useReportWebVitals(reportWebVitals);
  return null;
}
