import { CacheService } from './cache.service';

/**
 * Metrics Service - in-process performance metrics
 *
 * All state is bounded: latencies live in fixed-size ring buffers and the number
 * of distinct labels is capped, so nothing a client sends can grow memory.
 * Figures cover this process only and are lost on restart.
 */

const SAMPLES_PER_SERIES = 1000;
const MAX_LABELS = 200;
const OVERFLOW_LABEL = '(other)';

/** Route label under which short link redirects are recorded */
export const REDIRECT_ROUTE = '/:slug';

export const WEB_VITAL_NAMES = ['CLS', 'FCP', 'FID', 'INP', 'LCP', 'TTFB'] as const;
export const WEB_VITAL_RATINGS = ['good', 'needs-improvement', 'poor'] as const;

export type WebVitalName = (typeof WEB_VITAL_NAMES)[number];
export type WebVitalRating = (typeof WEB_VITAL_RATINGS)[number];

/** Aggregate, non-identifying figures only: this is what GET /api/metrics returns */
export interface PerformanceMetrics {
  redirect_latency_p50: number;
  redirect_latency_p95: number;
  redirect_latency_p99: number;
  request_latency_p50: number;
  request_latency_p95: number;
  request_latency_p99: number;
  db_query_latency_p50: number;
  db_query_latency_p95: number;
  db_query_latency_p99: number;
  cache_hit_ratio: number;
  memory_usage_mb: number;
  active_connections: number;
  requests_total: number;
  client_errors_total: number;
  server_errors_total: number;
}

export interface SeriesSummary {
  count: number;
  p50: number;
  p95: number;
  p99: number;
}

export interface WebVitalSummary {
  count: number;
  p75: number;
  ratings: Record<WebVitalRating, number>;
}

export interface DetailedMetrics {
  routes: Record<string, SeriesSummary>;
  db_operations: Record<string, SeriesSummary>;
}

/**
 * Ring buffer holding the most recent samples
 */
class SampleSeries {
  private readonly samples: number[] = [];
  private next = 0;
  count = 0;

  add(value: number): void {
    this.samples[this.next] = value;
    this.next = (this.next + 1) % SAMPLES_PER_SERIES;
    this.count += 1;
  }

  /** Nearest-rank percentiles; 0 when there are no samples */
  percentiles(...ranks: number[]): number[] {
    const sorted = [...this.samples].sort((a, b) => a - b);
    return ranks.map((rank) =>
      sorted.length === 0 ? 0 : round(sorted[Math.max(0, Math.ceil(rank * sorted.length) - 1)])
    );
  }

  summary(): SeriesSummary {
    const [p50, p95, p99] = this.percentiles(0.5, 0.95, 0.99);
    return { count: this.count, p50, p95, p99 };
  }
}

/**
 * Sample series by label, with a cap on the number of labels
 */
class LabelledSeries {
  private readonly series = new Map<string, SampleSeries>();

  add(label: string, value: number): void {
    const key = this.series.has(label) || this.series.size < MAX_LABELS ? label : OVERFLOW_LABEL;
    let series = this.series.get(key);
    if (!series) {
      series = new SampleSeries();
      this.series.set(key, series);
    }
    series.add(value);
  }

  summary(): Record<string, SeriesSummary> {
    return Object.fromEntries([...this.series].map(([label, series]) => [label, series.summary()]));
  }
}

const round = (value: number): number => Math.round(value * 1000) / 1000;

const isValidSample = (value: number): boolean => Number.isFinite(value) && value >= 0;

class MetricsService {
  private redirects = new SampleSeries();
  private requests = new SampleSeries();
  private dbQueries = new SampleSeries();
  private routes = new LabelledSeries();
  private dbOperations = new LabelledSeries();
  private vitals = new Map<
    WebVitalName,
    { series: SampleSeries; ratings: Record<WebVitalRating, number> }
  >();
  private cacheHits = 0;
  private cacheMisses = 0;
  // CacheService keeps its own counters; reset() remembers where they stood
  private cacheBaseline = { hits: 0, misses: 0 };
  private activeConnections = 0;
  private clientErrors = 0;
  private serverErrors = 0;

  /**
   * Record how long a request took
   * @param route - Route pattern (never a raw URL)
   * @param durationMs - Duration in milliseconds
   */
  recordRequestLatency(route: string, durationMs: number): void {
    if (!isValidSample(durationMs)) return;

    this.requests.add(durationMs);
    this.routes.add(route, durationMs);
    if (route === REDIRECT_ROUTE) {
      this.redirects.add(durationMs);
    }
  }

  /**
   * Count error responses (4xx and 5xx)
   */
  recordResponseStatus(statusCode: number): void {
    if (statusCode >= 500) {
      this.serverErrors += 1;
    } else if (statusCode >= 400) {
      this.clientErrors += 1;
    }
  }

  recordDatabaseQuery(operation: string, durationMs: number): void {
    if (!isValidSample(durationMs)) return;

    this.dbQueries.add(durationMs);
    this.dbOperations.add(operation, durationMs);
  }

  recordCacheHit(): void {
    this.cacheHits += 1;
  }

  recordCacheMiss(): void {
    this.cacheMisses += 1;
  }

  incrementActiveConnections(): void {
    this.activeConnections += 1;
  }

  decrementActiveConnections(): void {
    this.activeConnections = Math.max(0, this.activeConnections - 1);
  }

  recordWebVital(name: WebVitalName, value: number, rating: WebVitalRating): void {
    if (!isValidSample(value)) return;

    let vital = this.vitals.get(name);
    if (!vital) {
      vital = {
        series: new SampleSeries(),
        ratings: { good: 0, 'needs-improvement': 0, poor: 0 },
      };
      this.vitals.set(name, vital);
    }
    vital.series.add(value);
    vital.ratings[rating] += 1;
  }

  /**
   * Aggregate figures, safe to expose to monitoring
   */
  async getMetrics(): Promise<PerformanceMetrics> {
    const redirect = this.redirects.summary();
    const request = this.requests.summary();
    const db = this.dbQueries.summary();

    return {
      redirect_latency_p50: redirect.p50,
      redirect_latency_p95: redirect.p95,
      redirect_latency_p99: redirect.p99,
      request_latency_p50: request.p50,
      request_latency_p95: request.p95,
      request_latency_p99: request.p99,
      db_query_latency_p50: db.p50,
      db_query_latency_p95: db.p95,
      db_query_latency_p99: db.p99,
      cache_hit_ratio: this.getCacheHitRatio(),
      memory_usage_mb: round(process.memoryUsage().rss / (1024 * 1024)),
      active_connections: this.activeConnections,
      requests_total: request.count,
      client_errors_total: this.clientErrors,
      server_errors_total: this.serverErrors,
    };
  }

  /**
   * Per-route and per-operation breakdown (administrators only)
   */
  getDetailedMetrics(): DetailedMetrics {
    return { routes: this.routes.summary(), db_operations: this.dbOperations.summary() };
  }

  /**
   * Web Vitals by metric name. p75 is the percentile Google rates pages by.
   */
  getWebVitals(): Partial<Record<WebVitalName, WebVitalSummary>> {
    return Object.fromEntries(
      [...this.vitals].map(([name, { series, ratings }]) => [
        name,
        { count: series.count, p75: series.percentiles(0.75)[0], ratings: { ...ratings } },
      ])
    );
  }

  /**
   * Clear everything recorded so far
   */
  reset(): void {
    this.redirects = new SampleSeries();
    this.requests = new SampleSeries();
    this.dbQueries = new SampleSeries();
    this.routes = new LabelledSeries();
    this.dbOperations = new LabelledSeries();
    this.vitals.clear();
    this.cacheHits = 0;
    this.cacheMisses = 0;
    const { hits, misses } = CacheService.getMetrics();
    this.cacheBaseline = { hits, misses };
    this.activeConnections = 0;
    this.clientErrors = 0;
    this.serverErrors = 0;
  }

  private getCacheHitRatio(): number {
    const cache = CacheService.getMetrics();
    const hits = this.cacheHits + Math.max(0, cache.hits - this.cacheBaseline.hits);
    const misses = this.cacheMisses + Math.max(0, cache.misses - this.cacheBaseline.misses);
    const total = hits + misses;
    return total === 0 ? 0 : round(hits / total);
  }
}

export const metricsService = new MetricsService();
