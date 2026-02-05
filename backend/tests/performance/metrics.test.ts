import request from 'supertest';
import app from '../../src/app';
import { metricsService } from '../../src/services/metrics.service';

describe('Performance Metrics API', () => {
  describe('GET /api/metrics', () => {
    it('should return 200 and metrics data', async () => {
      const response = await request(app).get('/api/metrics');

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toBeDefined();
    });

    it('should contain redirect_latency_p50 metric', async () => {
      const response = await request(app).get('/api/metrics');

      expect(response.status).toBe(200);
      expect(response.body.data).toHaveProperty('redirect_latency_p50');
      expect(typeof response.body.data.redirect_latency_p50).toBe('number');
      expect(response.body.data.redirect_latency_p50).toBeGreaterThanOrEqual(0);
    });

    it('should contain redirect_latency_p95 metric', async () => {
      const response = await request(app).get('/api/metrics');

      expect(response.status).toBe(200);
      expect(response.body.data).toHaveProperty('redirect_latency_p95');
      expect(typeof response.body.data.redirect_latency_p95).toBe('number');
      expect(response.body.data.redirect_latency_p95).toBeGreaterThanOrEqual(0);
    });

    it('should contain redirect_latency_p99 metric', async () => {
      const response = await request(app).get('/api/metrics');

      expect(response.status).toBe(200);
      expect(response.body.data).toHaveProperty('redirect_latency_p99');
      expect(typeof response.body.data.redirect_latency_p99).toBe('number');
      expect(response.body.data.redirect_latency_p99).toBeGreaterThanOrEqual(0);
    });

    it('should contain cache_hit_ratio metric between 0 and 1', async () => {
      const response = await request(app).get('/api/metrics');

      expect(response.status).toBe(200);
      expect(response.body.data).toHaveProperty('cache_hit_ratio');
      expect(typeof response.body.data.cache_hit_ratio).toBe('number');
      expect(response.body.data.cache_hit_ratio).toBeGreaterThanOrEqual(0);
      expect(response.body.data.cache_hit_ratio).toBeLessThanOrEqual(1);
    });

    it('should contain memory_usage_mb metric', async () => {
      const response = await request(app).get('/api/metrics');

      expect(response.status).toBe(200);
      expect(response.body.data).toHaveProperty('memory_usage_mb');
      expect(typeof response.body.data.memory_usage_mb).toBe('number');
      expect(response.body.data.memory_usage_mb).toBeGreaterThan(0);
    });

    it('should contain active_connections metric', async () => {
      const response = await request(app).get('/api/metrics');

      expect(response.status).toBe(200);
      expect(response.body.data).toHaveProperty('active_connections');
      expect(typeof response.body.data.active_connections).toBe('number');
      expect(response.body.data.active_connections).toBeGreaterThanOrEqual(0);
    });

    it('should contain all required metrics fields', async () => {
      const response = await request(app).get('/api/metrics');

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual(
        expect.objectContaining({
          redirect_latency_p50: expect.any(Number),
          redirect_latency_p95: expect.any(Number),
          redirect_latency_p99: expect.any(Number),
          cache_hit_ratio: expect.any(Number),
          memory_usage_mb: expect.any(Number),
          active_connections: expect.any(Number),
        })
      );
    });
  });

  describe('MetricsService', () => {
    beforeEach(() => {
      metricsService.reset();
    });

    it('should record request latencies', async () => {
      metricsService.recordRequestLatency('/api/test', 150);
      metricsService.recordRequestLatency('/api/test', 200);

      const metrics = await metricsService.getMetrics();
      expect(metrics.redirect_latency_p50).toBeGreaterThanOrEqual(0);
    });

    it('should track cache hits and misses', async () => {
      metricsService.recordCacheHit();
      metricsService.recordCacheHit();
      metricsService.recordCacheMiss();

      const metrics = await metricsService.getMetrics();
      expect(metrics.cache_hit_ratio).toBeCloseTo(0.667, 2);
    });

    it('should calculate correct percentiles for redirect latency', async () => {
      // Record 100 requests with known latencies
      for (let i = 0; i < 100; i++) {
        metricsService.recordRequestLatency('/:slug', i + 1);
      }

      const metrics = await metricsService.getMetrics();

      // P50 should be around 50
      expect(metrics.redirect_latency_p50).toBeGreaterThanOrEqual(45);
      expect(metrics.redirect_latency_p50).toBeLessThanOrEqual(55);

      // P95 should be around 95
      expect(metrics.redirect_latency_p95).toBeGreaterThanOrEqual(90);
      expect(metrics.redirect_latency_p95).toBeLessThanOrEqual(100);

      // P99 should be around 99
      expect(metrics.redirect_latency_p99).toBeGreaterThanOrEqual(95);
      expect(metrics.redirect_latency_p99).toBeLessThanOrEqual(100);
    });

    it('should track database query times', async () => {
      metricsService.recordDatabaseQuery('find', 25);
      metricsService.recordDatabaseQuery('insert', 50);

      const metrics = await metricsService.getMetrics();
      expect(metrics).toHaveProperty('db_query_latency_p50');
      expect(metrics.db_query_latency_p50).toBeGreaterThanOrEqual(0);
    });

    it('should return 0 for percentiles when no data', async () => {
      const metrics = await metricsService.getMetrics();

      expect(metrics.redirect_latency_p50).toBe(0);
      expect(metrics.redirect_latency_p95).toBe(0);
      expect(metrics.redirect_latency_p99).toBe(0);
    });

    it('should return 0 for cache hit ratio when no cache operations', async () => {
      const metrics = await metricsService.getMetrics();
      expect(metrics.cache_hit_ratio).toBe(0);
    });

    it('should track active connections', async () => {
      metricsService.incrementActiveConnections();
      metricsService.incrementActiveConnections();

      let metrics = await metricsService.getMetrics();
      expect(metrics.active_connections).toBe(2);

      metricsService.decrementActiveConnections();

      metrics = await metricsService.getMetrics();
      expect(metrics.active_connections).toBe(1);
    });

    it('should not allow negative active connections', async () => {
      metricsService.decrementActiveConnections();
      metricsService.decrementActiveConnections();

      const metrics = await metricsService.getMetrics();
      expect(metrics.active_connections).toBe(0);
    });

    it('should report memory usage in MB', async () => {
      const metrics = await metricsService.getMetrics();

      expect(metrics.memory_usage_mb).toBeGreaterThan(0);
      expect(metrics.memory_usage_mb).toBeLessThan(10000); // Reasonable upper bound
    });
  });
});
