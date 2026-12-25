import axios from 'axios';
import request from 'supertest';
import mongoose from 'mongoose';
import app from '../../../src/app';
import User from '../../../src/models/user.model';
import Link from '../../../src/models/link.model';

describe('Link Controller Integration Tests', () => {
  // Letters and digits only: custom slugs do not allow underscores
  const uniqueId = () => new mongoose.Types.ObjectId().toString();
  let authToken: string;
  let testUser: any;
  let secondUser: any;
  let secondAuthToken: string;

  beforeAll(async () => {
    // Create first test user via registration (to get a proper password hash)
    const email1 = `link_test_${uniqueId()}@example.com`;
    const password = 'Test123456'; // Must meet password requirements

    const regRes1 = await request(app)
      .post('/api/auth/register')
      .send({
        email: email1,
        password: password,
        name: 'Test User',
      });

    if (!regRes1.body.success) {
      throw new Error(`Registration failed for user 1: ${JSON.stringify(regRes1.body)}`);
    }

    authToken = regRes1.body.data.accessToken;
    testUser = regRes1.body.data.user;

    // Create second test user for authorization tests
    const email2 = `link_test2_${uniqueId()}@example.com`;
    const regRes2 = await request(app)
      .post('/api/auth/register')
      .send({
        email: email2,
        password: password,
        name: 'Second User',
      });

    if (!regRes2.body.success) {
      throw new Error(`Registration failed for user 2: ${JSON.stringify(regRes2.body)}`);
    }

    secondAuthToken = regRes2.body.data.accessToken;
    secondUser = regRes2.body.data.user;
  });

  afterAll(async () => {
    // Clean up test users and their links
    if (testUser?._id) {
      await Link.deleteMany({ userId: testUser._id });
      await User.findByIdAndDelete(testUser._id);
    }
    if (secondUser?._id) {
      await Link.deleteMany({ userId: secondUser._id });
      await User.findByIdAndDelete(secondUser._id);
    }
  });

  beforeEach(async () => {
    // Creating a link fetches its page for a preview; tests must not depend on the network
    jest.spyOn(axios, 'get').mockRejectedValue(new Error('No network in tests'));

    // Clean up links before each test
    if (testUser?._id) {
      await Link.deleteMany({ userId: testUser._id });
    }
    if (secondUser?._id) {
      await Link.deleteMany({ userId: secondUser._id });
    }
  });

  describe('POST /api/links/shorten', () => {
    it('should create a new short link with valid data', async () => {
      const linkData = {
        originalUrl: 'https://www.example.com',
        title: 'Example Website',
        description: 'A test link',
        tags: ['test', 'example'],
      };

      const res = await request(app)
        .post('/api/links/shorten')
        .set('Authorization', `Bearer ${authToken}`)
        .send(linkData)
        .expect(201);

      expect(res.body.success).toBe(true);
      expect(res.body.data.link).toHaveProperty('slug');
      expect(res.body.data.link).toHaveProperty('shortUrl');
      expect(res.body.data.link.originalUrl).toBe(linkData.originalUrl);
      expect(res.body.data.link.title).toBe(linkData.title);
      expect(res.body.data.link.description).toBe(linkData.description);
      expect(res.body.data.link.tags).toEqual(linkData.tags);
    });

    it('should create a link with custom slug', async () => {
      const customSlug = `custom-${uniqueId()}`;
      const linkData = {
        originalUrl: 'https://www.example.com/custom',
        customSlug: customSlug,
      };

      const res = await request(app)
        .post('/api/links/shorten')
        .set('Authorization', `Bearer ${authToken}`)
        .send(linkData)
        .expect(201);

      expect(res.body.success).toBe(true);
      expect(res.body.data.link.slug).toBe(customSlug.toLowerCase());
    });

    it('should reject duplicate custom slug', async () => {
      const customSlug = `duplicate-${uniqueId()}`;
      const linkData = {
        originalUrl: 'https://www.example.com/first',
        customSlug: customSlug,
      };

      // Create first link
      await request(app)
        .post('/api/links/shorten')
        .set('Authorization', `Bearer ${authToken}`)
        .send(linkData)
        .expect(201);

      // Try to create second link with same slug
      const res = await request(app)
        .post('/api/links/shorten')
        .set('Authorization', `Bearer ${authToken}`)
        .send({ ...linkData, originalUrl: 'https://www.example.com/second' })
        .expect(409);

      expect(res.body.success).toBe(false);
    });

    it('should reject invalid URL', async () => {
      const linkData = {
        originalUrl: 'not-a-valid-url',
      };

      const res = await request(app)
        .post('/api/links/shorten')
        .set('Authorization', `Bearer ${authToken}`)
        .send(linkData)
        .expect(400);

      expect(res.body.success).toBe(false);
    });

    it('should reject request without authentication', async () => {
      const linkData = {
        originalUrl: 'https://www.example.com',
      };

      const res = await request(app)
        .post('/api/links/shorten')
        .send(linkData)
        .expect(401);

      expect(res.body.success).toBe(false);
    });
  });

  describe('GET /api/links', () => {
    beforeEach(async () => {
      // Create test links
      const links = [
        {
          slug: `test1_${uniqueId()}`,
          originalUrl: 'https://www.example1.com',
          shortUrl: 'https://short.link/test1',
          userId: testUser._id,
          title: 'Test Link 1',
          tags: ['tag1', 'tag2'],
          isActive: true,
        },
        {
          slug: `test2_${uniqueId()}`,
          originalUrl: 'https://www.example2.com',
          shortUrl: 'https://short.link/test2',
          userId: testUser._id,
          title: 'Test Link 2',
          tags: ['tag2', 'tag3'],
          isActive: true,
        },
        {
          slug: `test3_${uniqueId()}`,
          originalUrl: 'https://www.example3.com',
          shortUrl: 'https://short.link/test3',
          userId: testUser._id,
          title: 'Test Link 3',
          tags: ['tag1'],
          isActive: false,
        },
      ];

      await Link.insertMany(links);
    });

    it('should get all user links with pagination', async () => {
      const res = await request(app)
        .get('/api/links')
        .set('Authorization', `Bearer ${authToken}`)
        .query({ page: 1, limit: 10 })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data).toHaveProperty('data');
      expect(res.body.data).toHaveProperty('pagination');
      expect(res.body.data.data).toBeInstanceOf(Array);
      expect(res.body.data.data.length).toBe(3);
    });

    it('should filter links by search term', async () => {
      const res = await request(app)
        .get('/api/links')
        .set('Authorization', `Bearer ${authToken}`)
        .query({ search: 'Link 1' })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.data.length).toBeGreaterThanOrEqual(1);
    });

    it('should filter links by tags', async () => {
      const res = await request(app)
        .get('/api/links')
        .set('Authorization', `Bearer ${authToken}`)
        .query({ tags: 'tag1' })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.data.length).toBeGreaterThanOrEqual(2);
    });

    it('should filter links by active status', async () => {
      const res = await request(app)
        .get('/api/links')
        .set('Authorization', `Bearer ${authToken}`)
        .query({ isActive: 'true' })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.data.length).toBe(2);
      expect(res.body.data.data.every((link: any) => link.isActive)).toBe(true);
    });

    it('should sort links by creation date', async () => {
      const res = await request(app)
        .get('/api/links')
        .set('Authorization', `Bearer ${authToken}`)
        .query({ sortBy: 'createdAt', order: 'desc' })
        .expect(200);

      expect(res.body.success).toBe(true);
      const links = res.body.data.data;
      expect(links.length).toBeGreaterThan(0);
    });

    it('should return empty array for user with no links', async () => {
      const res = await request(app)
        .get('/api/links')
        .set('Authorization', `Bearer ${secondAuthToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.data).toBeInstanceOf(Array);
      expect(res.body.data.data.length).toBe(0);
    });

    it('should reject request without auth token', async () => {
      await request(app)
        .get('/api/links')
        .expect(401);
    });
  });

  describe('GET /api/links/:id', () => {
    let testLink: any;

    beforeEach(async () => {
      testLink = await Link.create({
        slug: `test_${uniqueId()}`,
        originalUrl: 'https://www.example.com',
        shortUrl: 'https://short.link/test',
        userId: testUser._id,
        title: 'Test Link',
      });
    });

    it('should get single link by ID', async () => {
      const res = await request(app)
        .get(`/api/links/${testLink._id}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.link).toHaveProperty('_id');
      expect(String(res.body.data.link._id)).toBe(String(testLink._id));
      expect(res.body.data.link.slug).toBe(testLink.slug);
    });

    it('should return 404 for non-existent link', async () => {
      const fakeId = new mongoose.Types.ObjectId();
      const res = await request(app)
        .get(`/api/links/${fakeId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(404);

      expect(res.body.success).toBe(false);
    });

    it('should reject unauthorized access to another user link', async () => {
      const res = await request(app)
        .get(`/api/links/${testLink._id}`)
        .set('Authorization', `Bearer ${secondAuthToken}`)
        .expect(403);

      expect(res.body.success).toBe(false);
    });

    it('should reject invalid link ID format', async () => {
      const res = await request(app)
        .get('/api/links/invalid-id')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(400);

      expect(res.body.success).toBe(false);
    });
  });

  describe('PUT /api/links/:id', () => {
    let testLink: any;

    beforeEach(async () => {
      testLink = await Link.create({
        slug: `test_${uniqueId()}`,
        originalUrl: 'https://www.example.com',
        shortUrl: 'https://short.link/test',
        userId: testUser._id,
        title: 'Original Title',
        description: 'Original Description',
      });
    });

    it('should update link with valid data', async () => {
      const updateData = {
        title: 'Updated Title',
        description: 'Updated Description',
        tags: ['updated', 'tags'],
      };

      const res = await request(app)
        .put(`/api/links/${testLink._id}`)
        .set('Authorization', `Bearer ${authToken}`)
        .send(updateData)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.link.title).toBe(updateData.title);
      expect(res.body.data.link.description).toBe(updateData.description);
      expect(res.body.data.link.tags).toEqual(updateData.tags);
    });

    it('should reject updating immutable fields', async () => {
      const updateData = {
        slug: 'new-slug',
        originalUrl: 'https://www.newurl.com',
      };

      const res = await request(app)
        .put(`/api/links/${testLink._id}`)
        .set('Authorization', `Bearer ${authToken}`)
        .send(updateData)
        .expect(400);

      expect(res.body.success).toBe(false);
    });

    it('should reject unauthorized update', async () => {
      const updateData = {
        title: 'Unauthorized Update',
      };

      const res = await request(app)
        .put(`/api/links/${testLink._id}`)
        .set('Authorization', `Bearer ${secondAuthToken}`)
        .send(updateData)
        .expect(403);

      expect(res.body.success).toBe(false);
    });

    it('should update link active status', async () => {
      const updateData = {
        isActive: false,
      };

      const res = await request(app)
        .put(`/api/links/${testLink._id}`)
        .set('Authorization', `Bearer ${authToken}`)
        .send(updateData)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.link.isActive).toBe(false);
    });

    it('should return 404 for non-existent link', async () => {
      const fakeId = new mongoose.Types.ObjectId();
      await request(app)
        .put(`/api/links/${fakeId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({ title: 'New Title' })
        .expect(404);
    });
  });

  describe('DELETE /api/links/:id', () => {
    let testLink: any;

    beforeEach(async () => {
      testLink = await Link.create({
        slug: `test_${uniqueId()}`,
        originalUrl: 'https://www.example.com',
        shortUrl: 'https://short.link/test',
        userId: testUser._id,
        title: 'Test Link',
      });
    });

    it('should soft delete link (default)', async () => {
      const res = await request(app)
        .delete(`/api/links/${testLink._id}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);

      // Verify link is deactivated but not removed
      const link = await Link.findById(testLink._id);
      expect(link).toBeTruthy();
      expect(link?.isActive).toBe(false);
    });

    it('should hard delete link when hard=true', async () => {
      const res = await request(app)
        .delete(`/api/links/${testLink._id}`)
        .set('Authorization', `Bearer ${authToken}`)
        .query({ hard: 'true' })
        .expect(200);

      expect(res.body.success).toBe(true);

      // Verify link is removed from database
      const link = await Link.findById(testLink._id);
      expect(link).toBeNull();
    });

    it('should reject unauthorized delete', async () => {
      const res = await request(app)
        .delete(`/api/links/${testLink._id}`)
        .set('Authorization', `Bearer ${secondAuthToken}`)
        .expect(403);

      expect(res.body.success).toBe(false);
    });

    it('should return 404 for non-existent link', async () => {
      const fakeId = new mongoose.Types.ObjectId();
      const res = await request(app)
        .delete(`/api/links/${fakeId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(404);

      expect(res.body.success).toBe(false);
    });
  });

  describe('GET /api/links/:id/analytics', () => {
    let testLink: any;

    beforeEach(async () => {
      testLink = await Link.create({
        slug: `test_${uniqueId()}`,
        originalUrl: 'https://www.example.com',
        shortUrl: 'https://short.link/test',
        userId: testUser._id,
        title: 'Test Link',
        clicks: 100,
      });
    });

    it('should get link analytics', async () => {
      const res = await request(app)
        .get(`/api/links/${testLink._id}/analytics`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.analytics).toHaveProperty('totalClicks');
      expect(res.body.data.analytics).toHaveProperty('uniqueVisitors');
      expect(res.body.data.analytics).toHaveProperty('topCountries');
      expect(res.body.data.analytics).toHaveProperty('topDevices');
      expect(res.body.data.analytics).toHaveProperty('topBrowsers');
      expect(res.body.data.analytics).toHaveProperty('clicksByDate');
    });

    it('should filter analytics by date range', async () => {
      const startDate = new Date('2024-01-01').toISOString();
      const endDate = new Date('2024-12-31').toISOString();

      const res = await request(app)
        .get(`/api/links/${testLink._id}/analytics`)
        .set('Authorization', `Bearer ${authToken}`)
        .query({ startDate, endDate })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.analytics).toHaveProperty('totalClicks');
    });

    it('should reject unauthorized analytics access', async () => {
      const res = await request(app)
        .get(`/api/links/${testLink._id}/analytics`)
        .set('Authorization', `Bearer ${secondAuthToken}`)
        .expect(403);

      expect(res.body.success).toBe(false);
    });

    it('should return 404 for non-existent link analytics', async () => {
      const fakeId = new mongoose.Types.ObjectId();
      const res = await request(app)
        .get(`/api/links/${fakeId}/analytics`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(404);

      expect(res.body.success).toBe(false);
    });
  });

  describe('PATCH /api/links/:id/toggle', () => {
    let testLink: any;

    beforeEach(async () => {
      testLink = await Link.create({
        slug: `test_${uniqueId()}`,
        originalUrl: 'https://www.example.com',
        shortUrl: 'https://short.link/test',
        userId: testUser._id,
        title: 'Test Link',
        isActive: true,
      });
    });

    it('should toggle link status from active to inactive', async () => {
      const res = await request(app)
        .patch(`/api/links/${testLink._id}/toggle`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.link.isActive).toBe(false);
    });

    it('should toggle link status from inactive to active', async () => {
      // First deactivate
      await request(app)
        .patch(`/api/links/${testLink._id}/toggle`)
        .set('Authorization', `Bearer ${authToken}`);

      // Then reactivate
      const res = await request(app)
        .patch(`/api/links/${testLink._id}/toggle`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.link.isActive).toBe(true);
    });

    it('should reject unauthorized toggle', async () => {
      const res = await request(app)
        .patch(`/api/links/${testLink._id}/toggle`)
        .set('Authorization', `Bearer ${secondAuthToken}`)
        .expect(403);

      expect(res.body.success).toBe(false);
    });
  });

  describe('POST /api/links/bulk-delete', () => {
    let testLinks: any[];

    beforeEach(async () => {
      testLinks = await Link.insertMany([
        {
          slug: `bulk1_${uniqueId()}`,
          originalUrl: 'https://www.example1.com',
          shortUrl: 'https://short.link/bulk1',
          userId: testUser._id,
        },
        {
          slug: `bulk2_${uniqueId()}`,
          originalUrl: 'https://www.example2.com',
          shortUrl: 'https://short.link/bulk2',
          userId: testUser._id,
        },
        {
          slug: `bulk3_${uniqueId()}`,
          originalUrl: 'https://www.example3.com',
          shortUrl: 'https://short.link/bulk3',
          userId: testUser._id,
        },
      ]);
    });

    it('should bulk soft delete multiple links', async () => {
      const linkIds = testLinks.map((link) => link._id.toString());

      const res = await request(app)
        .post('/api/links/bulk-delete')
        .set('Authorization', `Bearer ${authToken}`)
        .send({ linkIds, hard: false })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.deletedCount).toBe(3);

      // Verify links are deactivated
      const links = await Link.find({ _id: { $in: linkIds } });
      expect(links.every((link) => !link.isActive)).toBe(true);
    });

    it('should bulk hard delete multiple links', async () => {
      const linkIds = testLinks.map((link) => link._id.toString());

      const res = await request(app)
        .post('/api/links/bulk-delete')
        .set('Authorization', `Bearer ${authToken}`)
        .send({ linkIds, hard: true })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.deletedCount).toBe(3);

      // Verify links are removed
      const links = await Link.find({ _id: { $in: linkIds } });
      expect(links.length).toBe(0);
    });

    it('should reject empty linkIds array', async () => {
      const res = await request(app)
        .post('/api/links/bulk-delete')
        .set('Authorization', `Bearer ${authToken}`)
        .send({ linkIds: [], hard: false })
        .expect(400);

      expect(res.body.success).toBe(false);
    });
  });

  describe('GET /api/links/check-slug/:slug', () => {
    it('should return available for unused slug', async () => {
      const uniqueSlug = `unused_${uniqueId()}`;
      const res = await request(app)
        .get(`/api/links/check-slug/${uniqueSlug}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.available).toBe(true);
    });

    it('should return unavailable for used slug', async () => {
      const usedSlug = `used_${uniqueId()}`;
      await Link.create({
        slug: usedSlug,
        originalUrl: 'https://www.example.com',
        shortUrl: `https://short.link/${usedSlug}`,
        userId: testUser._id,
      });

      const res = await request(app)
        .get(`/api/links/check-slug/${usedSlug}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.available).toBe(false);
    });

    it('should return unavailable for reserved slug', async () => {
      const res = await request(app)
        .get('/api/links/check-slug/api')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.available).toBe(false);
      expect(res.body.data.reason).toBe('This slug is reserved');
    });

    it('should return unavailable for invalid slug format', async () => {
      const res = await request(app)
        .get('/api/links/check-slug/ab') // Too short
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.available).toBe(false);
      expect(res.body.data.reason).toBe('Invalid slug format');
    });
  });

  describe('GET /api/links/tags', () => {
    beforeEach(async () => {
      await Link.insertMany([
        {
          slug: `tag1_${uniqueId()}`,
          originalUrl: 'https://www.example1.com',
          shortUrl: 'https://short.link/tag1',
          userId: testUser._id,
          tags: ['javascript', 'nodejs'],
        },
        {
          slug: `tag2_${uniqueId()}`,
          originalUrl: 'https://www.example2.com',
          shortUrl: 'https://short.link/tag2',
          userId: testUser._id,
          tags: ['nodejs', 'express'],
        },
        {
          slug: `tag3_${uniqueId()}`,
          originalUrl: 'https://www.example3.com',
          shortUrl: 'https://short.link/tag3',
          userId: testUser._id,
          tags: ['react', 'frontend'],
        },
      ]);
    });

    it('should get all unique tags for user', async () => {
      const res = await request(app)
        .get('/api/links/tags')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data).toBeInstanceOf(Array);
      expect(res.body.data.length).toBeGreaterThan(0);
    });

    it('should return empty array for user with no tags', async () => {
      const res = await request(app)
        .get('/api/links/tags')
        .set('Authorization', `Bearer ${secondAuthToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data).toBeInstanceOf(Array);
      expect(res.body.data.length).toBe(0);
    });
  });
});
