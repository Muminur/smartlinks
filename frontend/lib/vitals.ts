import type { Metric } from 'web-vitals';

// Report Web Vitals to backend analytics
export function reportWebVitals(metric: Metric) {
  // Log to console in development
  if (process.env.NODE_ENV === 'development') {
    console.log(`[Web Vitals] ${metric.name}:`, {
      value: metric.value,
      rating: metric.rating,
    });
  }

  // Skip sending to backend if no API URL configured
  if (!process.env.NEXT_PUBLIC_API_URL) {
    return;
  }

  // Prepare vitals data
  const body = {
    name: metric.name,
    value: metric.value,
    rating: metric.rating, // 'good', 'needs-improvement', or 'poor'
    delta: metric.delta,
    id: metric.id,
    navigationType: metric.navigationType,
    page: typeof window !== 'undefined' ? window.location.pathname : '',
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
    timestamp: new Date().toISOString(),
  };

  const vitalsUrl = `${process.env.NEXT_PUBLIC_API_URL}/vitals`;

  // Send to backend - completely silent, ignore all errors
  try {
    // Use fetch instead of sendBeacon to properly handle CORS
    if (typeof fetch !== 'undefined') {
      fetch(vitalsUrl, {
        method: 'POST',
        body: JSON.stringify(body),
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        mode: 'cors', // Explicit CORS mode
      }).catch(() => {
        // Silently ignore - vitals reporting is non-critical
      });
    }
  } catch {
    // Silently ignore - vitals reporting is non-critical
  }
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
