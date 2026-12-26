import dns from 'dns/promises';
import request from 'supertest';
import app from '../../../src/app';
import User from '../../../src/models/user.model';
import Domain from '../../../src/models/domain.model';
import { Types } from 'mongoose';

/**
 * Integration tests for Domain Controller
 * Tests all domain management endpoints with authorization
 */
describe('Domain Controller Integration Tests', () => {
  // Letters and digits only: host names do not allow underscores
  const uniqueId = () => new Types.ObjectId().toString();

  // Helper function to create a test user and get auth token
  const createTestUser = async (planType: 'free' | 'pro' | 'business' | 'enterprise' = 'business') => {
    const email = `domain_test_${uniqueId()}@example.com`;
    const user = await User.create({
      email,
      password: 'Test@123Password',
      name: 'Domain Test User',
      isEmailVerified: true,
      plan: {
        type: planType,
        startDate: new Date(),
        endDate: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000), // 1 year from now
      },
    });

    const jwt = require('jsonwebtoken');
    const { config } = require('../../../src/config/env');

    const token = jwt.sign(
      {
        id: String(user._id),
        email: user.email,
        role: user.role,
      },
      config.JWT_SECRET,
      { expiresIn: '15m' }
    );

    return { user, token };
  };

  // No test domain exists; answer like a DNS server would, without the network
  beforeEach(() => {
    const notFound = Object.assign(new Error('queryTxt ENOTFOUND'), { code: 'ENOTFOUND' });
    jest.spyOn(dns, 'resolveTxt').mockRejectedValue(notFound);
    jest.spyOn(dns, 'resolve4').mockRejectedValue(notFound);
    jest.spyOn(dns, 'resolveCname').mockRejectedValue(notFound);
  });

  // Clean up after each test
  afterEach(async () => {
    // Clean up all test users and domains
    await User.deleteMany({ email: /^domain_test/ });
    await Domain.deleteMany({});
  });

  describe('POST /api/domains', () => {
    it('should add a new custom domain successfully', async () => {
      const { token } = await createTestUser('business');
      const domain = `test-${uniqueId()}.example.com`;

      const response = await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .send({ domain, verificationMethod: 'dns' })
        .expect(201);

      expect(response.body.success).toBe(true);
      expect(response.body.data).toBeDefined();
      expect(response.body.data.domain).toBeDefined();
      expect(response.body.data.domain.domain).toBe(domain);
      expect(response.body.data.domain.isVerified).toBe(false);
      expect(response.body.data.domain.verificationToken).toBeDefined();
      expect(response.body.data.domain.dnsRecords).toBeInstanceOf(Array);
      expect(response.body.data.domain.dnsRecords.length).toBeGreaterThan(0);
      expect(response.body.message).toContain('Domain added successfully');
    });

    it('should fail when domain is not provided', async () => {
      const { token } = await createTestUser('business');

      const response = await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .send({ verificationMethod: 'dns' })
        .expect(400);

      expect(response.body.success).toBe(false);
      expect(response.body.error).toBeDefined();
    });

    it('should fail when domain already exists', async () => {
      const { token } = await createTestUser('business');
      const domain = `duplicate-${uniqueId()}.example.com`;

      // Create first domain
      await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .send({ domain })
        .expect(201);

      // Try to create duplicate
      const response = await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .send({ domain })
        .expect(409);

      expect(response.body.success).toBe(false);
      expect(response.body.error.message).toContain('already been added');
    });

    it('should fail without authentication', async () => {
      const domain = `test-${uniqueId()}.example.com`;

      const response = await request(app)
        .post('/api/domains')
        .send({ domain })
        .expect(401);

      expect(response.body.success).toBe(false);
    });

    it('should normalize domain to lowercase', async () => {
      const { token } = await createTestUser('business');
      const domain = `Test-${uniqueId()}.Example.COM`;

      const response = await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .send({ domain })
        .expect(201);

      expect(response.body.data.domain.domain).toBe(domain.toLowerCase());
    });

    it('should reject invalid domain format', async () => {
      const { token } = await createTestUser('business');
      const invalidDomains = [
        'invalid domain',
        'example..com',
        '.example.com',
        'example.com.',
        '-example.com',
        'example*.com',
      ];

      for (const domain of invalidDomains) {
        const response = await request(app)
          .post('/api/domains')
          .set('Authorization', `Bearer ${token}`)
          .send({ domain })
          .expect(400);

        expect(response.body.success).toBe(false);
      }
    });

    it('should fail for free plan users', async () => {
      const { token } = await createTestUser('free');
      const domain = `test-${uniqueId()}.example.com`;

      const response = await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .send({ domain })
        .expect(403);

      expect(response.body.success).toBe(false);
      expect(response.body.error.code).toBe('CUSTOM_DOMAINS_NOT_IN_PLAN');
      expect(response.body.error.message).toContain('does not include custom domains');
    });
  });

  describe('GET /api/domains', () => {
    it('should get all domains for authenticated user', async () => {
      const { token } = await createTestUser('business');

      // Create test domains
      const domain1 = `test1-${uniqueId()}.example.com`;
      const domain2 = `test2-${uniqueId()}.example.com`;

      await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .send({ domain: domain1 })
        .expect(201);

      await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .send({ domain: domain2 })
        .expect(201);

      // Get domains
      const response = await request(app)
        .get('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data).toBeDefined();
      expect(response.body.data.data).toBeInstanceOf(Array);
      expect(response.body.data.data.length).toBeGreaterThanOrEqual(2);
      expect(response.body.data.pagination).toBeDefined();
      expect(response.body.data.pagination.total).toBeGreaterThanOrEqual(2);
    });

    it('should support pagination', async () => {
      const { token } = await createTestUser('business');

      // Create 3 test domains
      for (let i = 0; i < 3; i++) {
        await request(app)
          .post('/api/domains')
          .set('Authorization', `Bearer ${token}`)
          .send({ domain: `test${i}-${uniqueId()}.example.com` })
          .expect(201);
      }

      // Get first page with limit 2
      const response = await request(app)
        .get('/api/domains?page=1&limit=2')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data.data.length).toBeLessThanOrEqual(2);
      expect(response.body.data.pagination.page).toBe(1);
      expect(response.body.data.pagination.limit).toBe(2);
      expect(response.body.data.pagination.pages).toBeGreaterThanOrEqual(2);
    });

    it('should support filtering by isVerified', async () => {
      const { token } = await createTestUser('business');
      const domain = `verified-${uniqueId()}.example.com`;
      await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .send({ domain })
        .expect(201);

      // Get unverified domains
      const response = await request(app)
        .get('/api/domains?isVerified=false')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.data).toBeInstanceOf(Array);
      // All returned domains should be unverified
      response.body.data.data.forEach((d: any) => {
        expect(d.isVerified).toBe(false);
      });
    });

    it('should support sorting', async () => {
      const { token } = await createTestUser('business');

      // Create domains with delay to ensure different timestamps
      const domain1 = `older-${uniqueId()}.example.com`;
      await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .send({ domain: domain1 })
        .expect(201);

      await new Promise(resolve => setTimeout(resolve, 100));

      const domain2 = `newer-${uniqueId()}.example.com`;
      await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .send({ domain: domain2 })
        .expect(201);

      // Get domains sorted by createdAt ascending
      const response = await request(app)
        .get('/api/domains?sortBy=createdAt&order=asc')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data.data.length).toBeGreaterThanOrEqual(2);
      const domains = response.body.data.data;
      // First domain should be older
      expect(new Date(domains[0].createdAt).getTime()).toBeLessThanOrEqual(
        new Date(domains[1].createdAt).getTime()
      );
    });

    it('should return empty array when user has no domains', async () => {
      const { token } = await createTestUser('business');

      const response = await request(app)
        .get('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.data).toBeInstanceOf(Array);
      expect(response.body.data.pagination.total).toBe(0);
    });

    it('should fail without authentication', async () => {
      await request(app)
        .get('/api/domains')
        .expect(401);
    });
  });

  describe('GET /api/domains/:id', () => {
    it('should get a single domain by ID', async () => {
      const { token } = await createTestUser('business');
      const domain = `single-${uniqueId()}.example.com`;
      const createResponse = await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .send({ domain })
        .expect(201);

      const domainId = createResponse.body.data.domain._id;

      const response = await request(app)
        .get(`/api/domains/${domainId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.domain).toBeDefined();
      expect(response.body.data.domain._id).toBe(domainId);
      expect(response.body.data.domain.domain).toBe(domain);
    });

    it('should fail for non-existent domain', async () => {
      const { token } = await createTestUser('business');
      const fakeId = new Types.ObjectId();
      const response = await request(app)
        .get(`/api/domains/${fakeId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(404);

      expect(response.body.success).toBe(false);
      expect(response.body.error.message).toContain('not found');
    });

    it('should fail when user tries to access another user\'s domain', async () => {
      const { token: token1 } = await createTestUser('business');
      const { token: token2 } = await createTestUser('business');

      // Create domain with first user
      const domain = `ownership-${uniqueId()}.example.com`;
      const createResponse = await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token1}`)
        .send({ domain })
        .expect(201);

      const domainId = createResponse.body.data.domain._id;

      // Try to access with second user
      const response = await request(app)
        .get(`/api/domains/${domainId}`)
        .set('Authorization', `Bearer ${token2}`)
        .expect(403);

      expect(response.body.success).toBe(false);
    });

    it('should fail with invalid domain ID format', async () => {
      const { token } = await createTestUser('business');
      const response = await request(app)
        .get('/api/domains/invalid-id')
        .set('Authorization', `Bearer ${token}`)
        .expect(400);

      expect(response.body.success).toBe(false);
    });
  });

  describe('PUT /api/domains/:id', () => {
    it('should update domain settings', async () => {
      const { token } = await createTestUser('business');
      const domain = `update-${uniqueId()}.example.com`;
      const createResponse = await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .send({ domain })
        .expect(201);

      const domainId = createResponse.body.data.domain._id;

      const response = await request(app)
        .put(`/api/domains/${domainId}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ isActive: false })
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.domain.isActive).toBe(false);
      expect(response.body.message).toContain('updated successfully');
    });

    it('should not allow updating domain name', async () => {
      const { token } = await createTestUser('business');
      const domain = `original-${uniqueId()}.example.com`;
      const createResponse = await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .send({ domain })
        .expect(201);

      const domainId = createResponse.body.data.domain._id;

      const response = await request(app)
        .put(`/api/domains/${domainId}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ domain: 'new-domain.com' })
        .expect(400);

      expect(response.body.success).toBe(false);

      // Domain name should remain unchanged
      const unchanged = await request(app)
        .get(`/api/domains/${domainId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(unchanged.body.data.domain.domain).toBe(domain);
    });

    it('should fail when user tries to update another user\'s domain', async () => {
      const { token: token1 } = await createTestUser('business');
      const { token: token2 } = await createTestUser('business');

      const domain = `update-ownership-${uniqueId()}.example.com`;
      const createResponse = await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token1}`)
        .send({ domain })
        .expect(201);

      const domainId = createResponse.body.data.domain._id;

      const response = await request(app)
        .put(`/api/domains/${domainId}`)
        .set('Authorization', `Bearer ${token2}`)
        .send({ isActive: false })
        .expect(403);

      expect(response.body.success).toBe(false);
    });
  });

  describe('DELETE /api/domains/:id', () => {
    it('should delete a domain', async () => {
      const { token } = await createTestUser('business');
      const domain = `delete-${uniqueId()}.example.com`;
      const createResponse = await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .send({ domain })
        .expect(201);

      const domainId = createResponse.body.data.domain._id;

      const response = await request(app)
        .delete(`/api/domains/${domainId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.message).toContain('deleted successfully');

      // Verify domain is deleted
      const getResponse = await request(app)
        .get(`/api/domains/${domainId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(404);

      expect(getResponse.body.success).toBe(false);
    });

    it('should fail when user tries to delete another user\'s domain', async () => {
      const { token: token1 } = await createTestUser('business');
      const { token: token2 } = await createTestUser('business');

      const domain = `delete-ownership-${uniqueId()}.example.com`;
      const createResponse = await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token1}`)
        .send({ domain })
        .expect(201);

      const domainId = createResponse.body.data.domain._id;

      const response = await request(app)
        .delete(`/api/domains/${domainId}`)
        .set('Authorization', `Bearer ${token2}`)
        .expect(403);

      expect(response.body.success).toBe(false);

      // Verify domain still exists
      const getResponse = await request(app)
        .get(`/api/domains/${domainId}`)
        .set('Authorization', `Bearer ${token1}`)
        .expect(200);

      expect(getResponse.body.success).toBe(true);
    });

    it('should fail for non-existent domain', async () => {
      const { token } = await createTestUser('business');
      const fakeId = new Types.ObjectId();
      const response = await request(app)
        .delete(`/api/domains/${fakeId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(404);

      expect(response.body.success).toBe(false);
    });
  });

  describe('POST /api/domains/:id/verify', () => {
    it('should attempt to verify domain (will fail due to DNS not configured)', async () => {
      const { token } = await createTestUser('business');
      const domain = `verify-${uniqueId()}.example.com`;
      const createResponse = await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .send({ domain })
        .expect(201);

      const domainId = createResponse.body.data.domain._id;

      // This will fail since DNS is not actually configured
      const response = await request(app)
        .post(`/api/domains/${domainId}/verify`)
        .set('Authorization', `Bearer ${token}`)
        .expect(400); // Expect verification failure

      expect(response.body.success).toBe(false);
    });

    it('should fail when user tries to verify another user\'s domain', async () => {
      const { token: token1 } = await createTestUser('business');
      const { token: token2 } = await createTestUser('business');

      const domain = `verify-ownership-${uniqueId()}.example.com`;
      const createResponse = await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token1}`)
        .send({ domain })
        .expect(201);

      const domainId = createResponse.body.data.domain._id;

      const response = await request(app)
        .post(`/api/domains/${domainId}/verify`)
        .set('Authorization', `Bearer ${token2}`)
        .expect(403);

      expect(response.body.success).toBe(false);
    });
  });

  describe('GET /api/domains/:id/status', () => {
    it('should get domain verification status', async () => {
      const { token } = await createTestUser('business');
      const domain = `status-${uniqueId()}.example.com`;
      const createResponse = await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token}`)
        .send({ domain })
        .expect(201);

      const domainId = createResponse.body.data.domain._id;

      const response = await request(app)
        .get(`/api/domains/${domainId}/status`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data).toBeDefined();
    });

    it('should fail when user tries to check another user\'s domain status', async () => {
      const { token: token1 } = await createTestUser('business');
      const { token: token2 } = await createTestUser('business');

      const domain = `status-ownership-${uniqueId()}.example.com`;
      const createResponse = await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token1}`)
        .send({ domain })
        .expect(201);

      const domainId = createResponse.body.data.domain._id;

      const response = await request(app)
        .get(`/api/domains/${domainId}/status`)
        .set('Authorization', `Bearer ${token2}`)
        .expect(403);

      expect(response.body.success).toBe(false);
    });
  });

  describe('Authorization', () => {
    it('should only allow users to manage their own domains', async () => {
      const { token: token1 } = await createTestUser('business');
      const { token: token2 } = await createTestUser('business');

      // User 1 creates a domain
      const domain = `auth-test-${uniqueId()}.example.com`;
      const createResponse = await request(app)
        .post('/api/domains')
        .set('Authorization', `Bearer ${token1}`)
        .send({ domain })
        .expect(201);

      const domainId = createResponse.body.data.domain._id;

      // User 2 should not see User 1's domain in their list
      const listResponse = await request(app)
        .get('/api/domains')
        .set('Authorization', `Bearer ${token2}`)
        .expect(200);

      const user2Domains = listResponse.body.data.data;
      const foundDomain = user2Domains.find((d: any) => d._id === domainId);
      expect(foundDomain).toBeUndefined();

      // User 2 should not be able to access User 1's domain
      await request(app)
        .get(`/api/domains/${domainId}`)
        .set('Authorization', `Bearer ${token2}`)
        .expect(403);

      // User 2 should not be able to update User 1's domain
      await request(app)
        .put(`/api/domains/${domainId}`)
        .set('Authorization', `Bearer ${token2}`)
        .send({ isActive: false })
        .expect(403);

      // User 2 should not be able to delete User 1's domain
      await request(app)
        .delete(`/api/domains/${domainId}`)
        .set('Authorization', `Bearer ${token2}`)
        .expect(403);
    });
  });
});
