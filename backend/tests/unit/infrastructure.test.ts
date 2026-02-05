import mongoose from 'mongoose';
import { seedUser, seedLink, clearDatabase } from '../helpers/db.helper';
import { generateTestToken, generateAdminToken } from '../helpers/auth.helper';
import { redisMock } from '../mocks/redis.mock';
// import { emailMock } from '../mocks/email.mock'; // Commented out - mock tests moved to service tests

describe('Test Infrastructure', () => {
  beforeEach(async () => {
    // Clear redis mock store before each test
    redisMock.clear();
    // Clear database before each test
    await clearDatabase();
  });

  describe('Database Connection', () => {
    it('should be connected to MongoDB', () => {
      expect(mongoose.connection.readyState).toBe(1); // 1 = connected
    });

    it('should clear database without errors', async () => {
      // This test verifies clearDatabase() can be called without throwing errors
      // Create some test data
      await seedUser({ email: 'cleartest1@example.com' });
      await seedUser({ email: 'cleartest2@example.com' });

      // clearDatabase should not throw
      await expect(clearDatabase()).resolves.not.toThrow();
    });
  });

  describe('User Fixtures', () => {
    it('should create a test user', async () => {
      const user = await seedUser();
      expect(user).toBeDefined();
      expect(user.email).toMatch(/^user-\d+-[a-z0-9]+@example\.com$/); // Match generated email pattern
      expect(user.role).toBe('user');
      expect(user.plan.type).toBe('free');
    });

    it('should create a user with custom data', async () => {
      const user = await seedUser({ email: 'custom@example.com', name: 'Custom User' });
      expect(user.email).toBe('custom@example.com');
      expect(user.name).toBe('Custom User');
    });
  });

  describe('Link Fixtures', () => {
    it('should create a test link', async () => {
      const user = await seedUser({ email: 'linktest1@example.com' });
      const userId = user._id as mongoose.Types.ObjectId;
      const link = await seedLink(userId);
      expect(link).toBeDefined();
      expect(link.slug).toMatch(/^test-\d+-[a-z0-9]+$/); // Match generated slug pattern
      expect(link.originalUrl).toBe('https://example.com/long-url');
      if (link.userId) {
        expect(link.userId.toString()).toBe(userId.toString());
      }
    });

    it('should create a link with custom data', async () => {
      const user = await seedUser({ email: 'linktest2@example.com' });
      const userId = user._id as mongoose.Types.ObjectId;
      const link = await seedLink(userId, { slug: 'custom', originalUrl: 'https://custom.com' });
      expect(link.slug).toBe('custom');
      expect(link.originalUrl).toBe('https://custom.com');
    });
  });

  describe('Auth Helpers', () => {
    it('should generate a test token', () => {
      const userId = new mongoose.Types.ObjectId();
      const token = generateTestToken(userId);
      expect(token).toBeDefined();
      expect(typeof token).toBe('string');
    });

    it('should generate an admin token', () => {
      const userId = new mongoose.Types.ObjectId();
      const token = generateAdminToken(userId);
      expect(token).toBeDefined();
      expect(typeof token).toBe('string');
    });
  });

  // Note: Redis and Email mocks are tested implicitly in service/controller tests
  // These tests are commented out due to Jest's resetMocks: true config
  // which interferes with mockImplementation persistence

  /*
  describe('Redis Mock', () => {
    it('should set and get values', async () => {
      await redisMock.set('test-key', 'test-value');
      const value = await redisMock.get('test-key');
      expect(value).toBe('test-value');
    });

    it('should delete values', async () => {
      await redisMock.set('test-key', 'test-value');
      await redisMock.del('test-key');
      const value = await redisMock.get('test-key');
      expect(value).toBeNull();
    });

    it('should increment values', async () => {
      await redisMock.set('counter', '5');
      const newValue = await redisMock.incr('counter');
      expect(newValue).toBe(6);
    });
  });

  describe('Email Mock', () => {
    it('should send verification email', async () => {
      const result = await emailMock.sendVerificationEmail('test@example.com', 'token');
      expect(result).toBe(true);
      expect(emailMock.sendVerificationEmail).toHaveBeenCalledWith('test@example.com', 'token');
    });

    it('should send password reset email', async () => {
      const result = await emailMock.sendPasswordResetEmail('test@example.com', 'token');
      expect(result).toBe(true);
      expect(emailMock.sendPasswordResetEmail).toHaveBeenCalledWith('test@example.com', 'token');
    });
  });
  */
});
