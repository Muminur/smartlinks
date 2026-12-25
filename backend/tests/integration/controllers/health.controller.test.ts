import request from 'supertest';
import app from '../../../src/app';
import mongoose from 'mongoose';
import * as redis from '../../../src/config/redis';

/**
 * Integration Tests for Health Controller
 * Tests the health check endpoints with actual service dependencies
 * Routes: GET /api/health, GET /api/ready, GET /api/live
 */
describe('Health Controller Integration Tests', () => {
  /**
   * Test Suite: GET /api/health
   * Basic health check endpoint that returns system status
   */
  describe('GET /api/health', () => {
    it('should return 200 status and health information', async () => {
      const response = await request(app).get('/api/health');

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toBeDefined();
    });

    it('should return uptime in health data', async () => {
      const response = await request(app).get('/api/health');

      expect(response.body.data).toHaveProperty('uptime');
      expect(typeof response.body.data.uptime).toBe('number');
      expect(response.body.data.uptime).toBeGreaterThan(0);
    });

    it('should return success message in health data', async () => {
      const response = await request(app).get('/api/health');

      expect(response.body.data).toHaveProperty('message');
      expect(response.body.data.message).toBe('OK');
    });

    it('should return timestamp in health data', async () => {
      const response = await request(app).get('/api/health');

      expect(response.body.data).toHaveProperty('timestamp');
      expect(typeof response.body.data.timestamp).toBe('number');
      expect(response.body.data.timestamp).toBeGreaterThan(0);
    });

    it('should return environment in health data', async () => {
      const response = await request(app).get('/api/health');

      expect(response.body.data).toHaveProperty('environment');
      expect(['development', 'production', 'test']).toContain(response.body.data.environment);
    });

    it('should have valid response structure', async () => {
      const response = await request(app).get('/api/health');

      expect(response.body).toHaveProperty('success');
      expect(response.body).toHaveProperty('data');
      expect(response.body.success).toEqual(true);
    });

    it('should respond with correct Content-Type header', async () => {
      const response = await request(app).get('/api/health');

      expect(response.headers['content-type']).toMatch(/json/);
    });

    it('should not have error property on success', async () => {
      const response = await request(app).get('/api/health');

      expect(response.body.error).toBeUndefined();
    });

    it('should handle multiple sequential requests', async () => {
      const response1 = await request(app).get('/api/health');
      const response2 = await request(app).get('/api/health');

      expect(response1.status).toBe(200);
      expect(response2.status).toBe(200);
      expect(response1.body.data.uptime).toBeLessThanOrEqual(response2.body.data.uptime);
    });
  });

  /**
   * Test Suite: GET /api/ready
   * Readiness probe that checks if all dependencies are healthy
   * Used by Kubernetes for rolling deployments
   */
  describe('GET /api/ready', () => {
    it('should return readiness status', async () => {
      const response = await request(app).get('/api/ready');

      expect(response.status).toBeDefined();
      expect(response.body).toBeDefined();
    });

    it('should return checks property with mongodb and redis status', async () => {
      const response = await request(app).get('/api/ready');

      expect(response.body.data).toHaveProperty('checks');
      expect(response.body.data.checks).toHaveProperty('mongodb');
      expect(response.body.data.checks).toHaveProperty('redis');
      expect(typeof response.body.data.checks.mongodb).toBe('boolean');
      expect(['ok', 'unavailable', 'disabled']).toContain(response.body.data.checks.redis);
    });

    it('should return status property (ready or not ready)', async () => {
      const response = await request(app).get('/api/ready');

      expect(response.body.data).toHaveProperty('status');
      expect(['ready', 'not ready']).toContain(response.body.data.status);
    });

    it('should return timestamp in readiness data', async () => {
      const response = await request(app).get('/api/ready');

      expect(response.body.data).toHaveProperty('timestamp');
      expect(typeof response.body.data.timestamp).toBe('number');
    });

    it('should return 200 when all dependencies are healthy', async () => {
      const response = await request(app).get('/api/ready');

      // Only return 200 if all checks pass
      if (response.body.data.status === 'ready') {
        expect(response.status).toBe(200);
        expect(response.body.success).toBe(true);
      }
    });

    it('should return 503 when dependencies are unhealthy', async () => {
      const response = await request(app).get('/api/ready');

      // If status is not ready, should return 503
      if (response.body.data.status !== 'ready') {
        expect(response.status).toBe(503);
        expect(response.body.success).toBe(false);
      }
    });

    it('should match status with health of dependencies', async () => {
      const response = await request(app).get('/api/ready');

      const { checks, status } = response.body.data;

      if (checks.mongodb) {
        expect(status).toBe('ready');
        expect(response.status).toBe(200);
      } else {
        expect(status).toBe('not ready');
        expect(response.status).toBe(503);
      }
    });

    it('should have valid response structure with success flag', async () => {
      const response = await request(app).get('/api/ready');

      expect(response.body).toHaveProperty('success');
      expect(response.body).toHaveProperty('data');
      expect(typeof response.body.success).toBe('boolean');
    });

    it('should respond with correct Content-Type header', async () => {
      const response = await request(app).get('/api/ready');

      expect(response.headers['content-type']).toMatch(/json/);
    });

    it('should handle multiple sequential readiness checks', async () => {
      const response1 = await request(app).get('/api/ready');
      const response2 = await request(app).get('/api/ready');

      expect(response1.body.data).toBeDefined();
      expect(response2.body.data).toBeDefined();
      // Status should be consistent
      expect(response1.body.data.status).toBe(response2.body.data.status);
    });

    it('should include mongodb connection status', async () => {
      const response = await request(app).get('/api/ready');
      const mongoDbStatus = response.body.data.checks.mongodb;

      // Should be boolean indicating connection state
      expect(typeof mongoDbStatus).toBe('boolean');

      // If connected, readyState should be 1
      if (mongoose.connection.readyState === 1) {
        expect(mongoDbStatus).toBe(true);
      }
    });

    it('should include redis connection status', async () => {
      const response = await request(app).get('/api/ready');
      const redisStatus = response.body.data.checks.redis;

      expect(['ok', 'unavailable', 'disabled']).toContain(redisStatus);
    });
  });

  describe('GET /api/ready - what counts', () => {
    const saved = { enabled: process.env.REDIS_ENABLED, url: process.env.REDIS_URL };

    const mockRedis = (ping?: () => Promise<string>) =>
      (redis.getRedisClient as jest.Mock).mockReturnValue(ping ? { ping } : null);

    const mockMongo = (ping: () => Promise<unknown>) =>
      jest.spyOn(mongoose.connection.db!, 'admin').mockReturnValue({ ping } as never);

    const never = () => new Promise<never>(() => undefined);

    beforeEach(() => {
      process.env.REDIS_ENABLED = 'true';
      process.env.REDIS_URL = 'redis://127.0.0.1:6379';
      mockRedis(async () => 'PONG');
    });

    afterEach(() => {
      for (const [key, value] of [['REDIS_ENABLED', saved.enabled], ['REDIS_URL', saved.url]] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    const expectReady = async (redisStatus: string) => {
      const response = await request(app).get('/api/ready').expect(200);
      expect(response.body).toEqual({
        success: true,
        data: {
          status: 'ready',
          checks: { mongodb: true, redis: redisStatus },
          timestamp: expect.any(Number),
        },
      });
    };

    it('is ready with Redis', () => expectReady('ok'));

    it('is ready with Redis switched off', async () => {
      mockRedis();
      process.env.REDIS_ENABLED = 'false';
      await expectReady('disabled');
      process.env.REDIS_ENABLED = '0';
      await expectReady('disabled');
    });

    it('is ready without a Redis URL, which switches Redis off as well', async () => {
      mockRedis();
      delete process.env.REDIS_URL;
      await expectReady('disabled');
    });

    it('is ready while Redis is down or failing', async () => {
      mockRedis();
      await expectReady('unavailable');
      mockRedis(() => Promise.reject(new Error('connection lost')));
      await expectReady('unavailable');
    });

    it('does not wait for a hung Redis', async () => {
      mockRedis(never);
      const startedAt = Date.now();
      await expectReady('unavailable');
      expect(Date.now() - startedAt).toBeLessThan(3000);
    }, 5000);

    it.each([
      ['fails', () => Promise.reject(new Error('not reachable'))],
      ['hangs', never],
    ])('is not ready when a MongoDB round trip %s, although it seems connected', async (_name, ping) => {
      mockMongo(ping);
      expect(mongoose.connection.readyState).toBe(1);

      const response = await request(app).get('/api/ready').expect(503);

      expect(response.body).toMatchObject({
        success: false,
        data: { status: 'not ready', checks: { mongodb: false, redis: 'ok' } },
      });
    }, 5000);
  });

  /**
   * Test Suite: GET /api/live
   * Liveness probe that checks if the API is responsive
   * Used by Kubernetes to restart unhealthy containers
   */
  describe('GET /api/live', () => {
    it('should return 200 status for liveness probe', async () => {
      const response = await request(app).get('/api/live');

      expect(response.status).toBe(200);
    });

    it('should return success flag as true', async () => {
      const response = await request(app).get('/api/live');

      expect(response.body.success).toBe(true);
    });

    it('should return status property with alive value', async () => {
      const response = await request(app).get('/api/live');

      expect(response.body.data).toHaveProperty('status');
      expect(response.body.data.status).toBe('alive');
    });

    it('should return timestamp in liveness data', async () => {
      const response = await request(app).get('/api/live');

      expect(response.body.data).toHaveProperty('timestamp');
      expect(typeof response.body.data.timestamp).toBe('number');
      expect(response.body.data.timestamp).toBeGreaterThan(0);
    });

    it('should have valid response structure', async () => {
      const response = await request(app).get('/api/live');

      expect(response.body).toHaveProperty('success');
      expect(response.body).toHaveProperty('data');
      expect(response.body.success).toEqual(true);
    });

    it('should not have error property on success', async () => {
      const response = await request(app).get('/api/live');

      expect(response.body.error).toBeUndefined();
    });

    it('should respond with correct Content-Type header', async () => {
      const response = await request(app).get('/api/live');

      expect(response.headers['content-type']).toMatch(/json/);
    });

    it('should be lightweight and fast response', async () => {
      const startTime = Date.now();
      const response = await request(app).get('/api/live');
      const endTime = Date.now();

      expect(response.status).toBe(200);
      // Liveness check should be very fast (< 1 second typically)
      expect(endTime - startTime).toBeLessThan(1000);
    });

    it('should handle multiple rapid sequential requests', async () => {
      const requests = [
        request(app).get('/api/live'),
        request(app).get('/api/live'),
        request(app).get('/api/live'),
      ];

      const responses = await Promise.all(requests);

      responses.forEach((response) => {
        expect(response.status).toBe(200);
        expect(response.body.success).toBe(true);
        expect(response.body.data.status).toBe('alive');
      });
    });

    it('should always return consistent liveness status', async () => {
      const response1 = await request(app).get('/api/live');
      const response2 = await request(app).get('/api/live');
      const response3 = await request(app).get('/api/live');

      expect(response1.body.data.status).toBe('alive');
      expect(response2.body.data.status).toBe('alive');
      expect(response3.body.data.status).toBe('alive');
    });
  });

  /**
   * Test Suite: Cross-endpoint comparisons
   * Tests behavior across all health endpoints
   */
  describe('Health Endpoints - Cross-endpoint tests', () => {
    it('should have consistent success status across all endpoints', async () => {
      const healthRes = await request(app).get('/api/health');
      const liveRes = await request(app).get('/api/live');

      expect(healthRes.body.success).toBe(true);
      expect(liveRes.body.success).toBe(true);
    });

    it('should return timestamps within reasonable timeframe', async () => {
      const beforeTime = Date.now();
      const healthRes = await request(app).get('/api/health');
      const readyRes = await request(app).get('/api/ready');
      const liveRes = await request(app).get('/api/live');
      const afterTime = Date.now();

      expect(healthRes.body.data.timestamp).toBeGreaterThanOrEqual(beforeTime - 100);
      expect(healthRes.body.data.timestamp).toBeLessThanOrEqual(afterTime + 100);

      expect(readyRes.body.data.timestamp).toBeGreaterThanOrEqual(beforeTime - 100);
      expect(readyRes.body.data.timestamp).toBeLessThanOrEqual(afterTime + 100);

      expect(liveRes.body.data.timestamp).toBeGreaterThanOrEqual(beforeTime - 100);
      expect(liveRes.body.data.timestamp).toBeLessThanOrEqual(afterTime + 100);
    });

    it('should support all standard HTTP methods (GET)', async () => {
      const healthRes = await request(app).get('/api/health');
      const readyRes = await request(app).get('/api/ready');
      const liveRes = await request(app).get('/api/live');

      expect([200, 503]).toContain(healthRes.status);
      expect([200, 503]).toContain(readyRes.status);
      expect(liveRes.status).toBe(200);
    });

    it('should reject non-GET methods', async () => {
      const postRes = await request(app).post('/api/health');
      const putRes = await request(app).put('/api/ready');
      const deleteRes = await request(app).delete('/api/live');

      expect(postRes.status).toBe(404);
      expect(putRes.status).toBe(404);
      expect(deleteRes.status).toBe(404);
    });

    it('should handle missing trailing slashes correctly', async () => {
      const response = await request(app).get('/api/health');

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
    });
  });

  /**
   * Test Suite: Error handling and edge cases
   */
  describe('Health Endpoints - Error handling', () => {
    it('should not return 500 errors for health endpoints', async () => {
      const healthRes = await request(app).get('/api/health');
      const readyRes = await request(app).get('/api/ready');
      const liveRes = await request(app).get('/api/live');

      expect(healthRes.status).not.toBe(500);
      expect(readyRes.status).not.toBe(500);
      expect(liveRes.status).not.toBe(500);
    });

    it('should always return valid JSON responses', async () => {
      const healthRes = await request(app).get('/api/health');
      const readyRes = await request(app).get('/api/ready');
      const liveRes = await request(app).get('/api/live');

      expect(() => JSON.stringify(healthRes.body)).not.toThrow();
      expect(() => JSON.stringify(readyRes.body)).not.toThrow();
      expect(() => JSON.stringify(liveRes.body)).not.toThrow();
    });

    it('should have proper response headers', async () => {
      const healthRes = await request(app).get('/api/health');
      const readyRes = await request(app).get('/api/ready');
      const liveRes = await request(app).get('/api/live');

      const validateHeaders = (res: any) => {
        expect(res.headers['content-type']).toBeDefined();
        expect(res.headers['content-type']).toMatch(/json/);
      };

      validateHeaders(healthRes);
      validateHeaders(readyRes);
      validateHeaders(liveRes);
    });

    it('should not expose sensitive information in responses', async () => {
      const healthRes = await request(app).get('/api/health');
      const readyRes = await request(app).get('/api/ready');
      const liveRes = await request(app).get('/api/live');

      const checkNoSensitiveData = (body: any) => {
        const jsonStr = JSON.stringify(body);
        expect(jsonStr).not.toContain('password');
        expect(jsonStr).not.toContain('secret');
        expect(jsonStr).not.toContain('token');
        expect(jsonStr).not.toContain('key');
      };

      checkNoSensitiveData(healthRes.body);
      checkNoSensitiveData(readyRes.body);
      checkNoSensitiveData(liveRes.body);
    });
  });

  /**
   * Test Suite: Response format validation
   */
  describe('Health Endpoints - Response format validation', () => {
    it('GET /api/health should match expected response schema', async () => {
      const response = await request(app).get('/api/health');

      expect(response.body).toEqual({
        success: true,
        data: {
          uptime: expect.any(Number),
          message: 'OK',
          timestamp: expect.any(Number),
          environment: expect.stringMatching(/^(development|production|test)$/),
        },
      });
    });

    it('GET /api/ready should match expected response schema', async () => {
      const response = await request(app).get('/api/ready');

      expect(response.body.success).toEqual(expect.any(Boolean));
      expect(response.body.data).toEqual({
        status: expect.stringMatching(/^(ready|not ready)$/),
        checks: {
          mongodb: expect.any(Boolean),
          redis: expect.stringMatching(/^(ok|unavailable|disabled)$/),
        },
        timestamp: expect.any(Number),
      });
    });

    it('GET /api/live should match expected response schema', async () => {
      const response = await request(app).get('/api/live');

      expect(response.body).toEqual({
        success: true,
        data: {
          status: 'alive',
          timestamp: expect.any(Number),
        },
      });
    });
  });

  /**
   * Test Suite: Integration with services
   */
  describe('Health Endpoints - Service integration', () => {
    it('should reflect actual mongodb connection state', async () => {
      const response = await request(app).get('/api/ready');
      const mongodbStatus = response.body.data.checks.mongodb;
      const mongoConnectionState = mongoose.connection.readyState;

      // MongoDB should be connected (readyState === 1) in test environment
      if (mongoConnectionState === 1) {
        expect(mongodbStatus).toBe(true);
      } else {
        expect(mongodbStatus).toBe(false);
      }
    });

    it('should verify uptime increases on subsequent calls', async () => {
      const response1 = await request(app).get('/api/health');
      const uptime1 = response1.body.data.uptime;

      // Wait a bit to ensure uptime increases
      await new Promise((resolve) => setTimeout(resolve, 100));

      const response2 = await request(app).get('/api/health');
      const uptime2 = response2.body.data.uptime;

      expect(uptime2).toBeGreaterThanOrEqual(uptime1);
    });
  });
});
