import type { Metric } from 'web-vitals';

/** The standard metrics. Next.js also reports its own, and the retired FID */
const REPORTED = new Set(['CLS', 'LCP', 'INP', 'FCP', 'TTFB']);

/** Metrics already sent for this page load */
const sent = new Set<string>();

// A page loaded in a background tab is painted late: its timings mean nothing
let hiddenDuringLoad = false;
if (typeof document !== 'undefined') {
  const check = () => {
    if (document.visibilityState === 'hidden') hiddenDuringLoad = true;
  };
  check();
  if (document.readyState !== 'complete') {
    document.addEventListener('visibilitychange', check);
    window.addEventListener(
      'load',
      () => document.removeEventListener('visibilitychange', check),
      { once: true }
    );
  }
}

/** Sends one report, once. Losing it does not matter, so failures are ignored */
function send(url: string, body: string): void {
  try {
    // A string is sent as text/plain, which needs no preflight
    if (typeof navigator.sendBeacon === 'function') {
      navigator.sendBeacon(url, body);
      return;
    }
    fetch(url, {
      method: 'POST',
      body,
      keepalive: true,
      headers: { 'Content-Type': 'text/plain' },
      credentials: 'omit',
    }).catch(() => {});
  } catch {
    // Reporting must never disturb the page
  }
}

/** Reports each standard Web Vital to the backend, once per page load */
export function reportWebVitals(metric: Metric) {
  // Log to console in development
  if (process.env.NODE_ENV === 'development') {
    console.log(`[Web Vitals] ${metric.name}:`, {
      value: metric.value,
      rating: metric.rating,
    });
  }

  const apiUrl = process.env.NEXT_PUBLIC_API_URL;
  if (!apiUrl || !REPORTED.has(metric.name) || sent.has(metric.name)) return;
  if (hiddenDuringLoad || navigator.doNotTrack === '1') return;
  sent.add(metric.name);

  send(
    `${apiUrl}/vitals`,
    JSON.stringify({
      name: metric.name,
      value: metric.value,
      rating: metric.rating, // 'good', 'needs-improvement', or 'poor'
      delta: metric.delta,
      id: metric.id,
      navigationType: metric.navigationType,
      page: window.location.pathname,
      userAgent: navigator.userAgent,
      timestamp: new Date().toISOString(),
    })
  );
}

// Web Vitals thresholds for reporting
export const VITALS_THRESHOLDS = {
  LCP: { good: 2500, needsImprovement: 4000 }, // Largest Contentful Paint
  FID: { good: 100, needsImprovement: 300 },   // First Input Delay
  CLS: { good: 0.1, needsImprovement: 0.25 },  // Cumulative Layout Shift
  INP: { good: 200, needsImprovement: 500 },   // Interaction to Next Paint
  TTFB: { good: 800, needsImprovement: 1800 }, // Time to First Byte
  FCP: { good: 1800, needsImprovement: 3000 }, // First Contentful Paint
};

// Get rating for a metric
export function getVitalsRating(name: string, value: number): 'good' | 'needs-improvement' | 'poor' {
  const threshold = VITALS_THRESHOLDS[name as keyof typeof VITALS_THRESHOLDS];
  if (!threshold) return 'needs-improvement';

  if (value <= threshold.good) return 'good';
  if (value <= threshold.needsImprovement) return 'needs-improvement';
  return 'poor';
}
