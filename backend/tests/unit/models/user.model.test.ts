import mongoose from 'mongoose';
import User from '../../../src/models/user.model';

// Generate unique email for each test to avoid conflicts
const uniqueEmail = () => `test-${Date.now()}-${Math.random().toString(36).substring(7)}@example.com`;

describe('User Model Validation', () => {
  beforeAll(async () => {
    // Ensure indexes are created once before all tests
    await User.createIndexes();
  });

  beforeEach(async () => {
    // Clear all users before each test
    await User.deleteMany({});
  });

  describe('required fields', () => {
    it('should require email', async () => {
      const user = new User({
        password: 'password123',
        name: 'Test User',
      });
      await expect(user.validate()).rejects.toThrow(/email/i);
    });

    it('should require password', async () => {
      const user = new User({
        email: uniqueEmail(),
        name: 'Test User',
      });
      await expect(user.validate()).rejects.toThrow(/password/i);
    });

    it('should require name', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
      });
      await expect(user.validate()).rejects.toThrow(/name/i);
    });

    it('should create user with all required fields', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
      });
      await expect(user.validate()).resolves.not.toThrow();
    });
  });

  describe('email validation', () => {
    it('should accept valid email', async () => {
      const user = new User({
        email: 'valid@example.com',
        password: 'password123',
        name: 'Test User',
      });
      await expect(user.validate()).resolves.not.toThrow();
    });

    it('should reject invalid email without @', async () => {
      const user = new User({
        email: 'invalidemail.com',
        password: 'password123',
        name: 'Test User',
      });
      await expect(user.validate()).rejects.toThrow(/valid email/i);
    });

    it('should reject invalid email without domain', async () => {
      const user = new User({
        email: 'invalid@',
        password: 'password123',
        name: 'Test User',
      });
      await expect(user.validate()).rejects.toThrow(/valid email/i);
    });

    it('should reject invalid email without local part', async () => {
      const user = new User({
        email: '@example.com',
        password: 'password123',
        name: 'Test User',
      });
      await expect(user.validate()).rejects.toThrow(/valid email/i);
    });

    it('should convert email to lowercase', async () => {
      const user = new User({
        email: 'TEST@EXAMPLE.COM',
        password: 'password123',
        name: 'Test User',
      });
      await user.save();
      expect(user.email).toBe('test@example.com');
    });

    it('should trim email whitespace', async () => {
      const user = new User({
        email: '  test@example.com  ',
        password: 'password123',
        name: 'Test User',
      });
      await user.save();
      expect(user.email).toBe('test@example.com');
    });

    it('should enforce unique email constraint', async () => {
      const sharedEmail = uniqueEmail();
      const user1 = new User({
        email: sharedEmail,
        password: 'password123',
        name: 'Test User 1',
      });
      await user1.save();

      // Verify user1 was saved
      const savedUser = await User.findOne({ email: sharedEmail });
      expect(savedUser).not.toBeNull();

      const user2 = new User({
        email: sharedEmail,
        password: 'password456',
        name: 'Test User 2',
      });
      await expect(user2.save()).rejects.toThrow(/duplicate key/i);
    });
  });

  describe('password validation and hashing', () => {
    it('should require password to be at least 8 characters', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'short',
        name: 'Test User',
      });
      await expect(user.validate()).rejects.toThrow(/at least 8 characters/i);
    });

    it('should hash password on save', async () => {
      const plainPassword = 'password123';
      const user = new User({
        email: uniqueEmail(),
        password: plainPassword,
        name: 'Test User',
      });
      const savedDoc = await user.save();

      // Retrieve with password field
      const savedUser = await User.findById(savedDoc._id).select('+password').exec();
      expect(savedUser).not.toBeNull();
      expect(savedUser?.password).toBeDefined();
      expect(savedUser?.password).not.toBe(plainPassword);
      if (savedUser?.password) {
        expect(savedUser.password).toMatch(/^\$2[ayb]\$.{56}$/); // bcrypt hash format
      }
    });

    it('should not rehash password if not modified', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
      });
      const savedDoc = await user.save();

      const savedUser = await User.findById(savedDoc._id).select('+password').exec();
      expect(savedUser).not.toBeNull();
      const originalHash = savedUser?.password;

      if (savedUser) {
        savedUser.name = 'Updated Name';
        await savedUser.save();
      }

      const updatedUser = await User.findById(savedDoc._id).select('+password').exec();
      expect(updatedUser?.password).toBe(originalHash);
    });

    it('should comparePassword correctly', async () => {
      const plainPassword = 'password123';
      const user = new User({
        email: uniqueEmail(),
        password: plainPassword,
        name: 'Test User',
      });
      const savedDoc = await user.save();

      const savedUser = await User.findById(savedDoc._id).select('+password');
      expect(savedUser).not.toBeNull();
      if (savedUser) {
        const isMatch = await savedUser.comparePassword(plainPassword);
        expect(isMatch).toBe(true);
      }
    });

    it('should comparePassword return false for wrong password', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
      });
      const savedDoc = await user.save();

      const savedUser = await User.findById(savedDoc._id).select('+password').exec();
      expect(savedUser).not.toBeNull();
      if (savedUser) {
        const isMatch = await savedUser.comparePassword('wrongpassword');
        expect(isMatch).toBe(false);
      }
    });
  });

  describe('plan defaults', () => {
    it('should default to free plan', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
      });
      await user.save();

      expect(user.plan.type).toBe('free');
      expect(user.plan.autoRenew).toBe(false);
      expect(user.plan.startDate).toBeInstanceOf(Date);
    });

    it('should accept pro plan', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
        plan: { type: 'pro', startDate: new Date(), autoRenew: true },
      });
      await user.save();

      expect(user.plan.type).toBe('pro');
      expect(user.plan.autoRenew).toBe(true);
    });

    it('should reject invalid plan type', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
        plan: { type: 'invalid' as never, startDate: new Date(), autoRenew: false },
      });
      await expect(user.validate()).rejects.toThrow(/plan type must be/i);
    });
  });

  describe('quota defaults', () => {
    it('should set default quota limits for free plan', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
      });
      await user.save();

      expect(user.quota.linksCreated).toBe(0);
      expect(user.quota.linksLimit).toBe(50); // Free tier limit
      expect(user.quota.clicksTracked).toBe(0);
      expect(user.quota.clicksLimit).toBe(1000); // Free tier limit
      expect(user.quota.domainsUsed).toBe(0);
      expect(user.quota.domainsLimit).toBe(0); // Free tier has no custom domains
    });

    it('should not allow negative quota values', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
        quota: {
          linksCreated: -5,
          linksLimit: 50,
          clicksTracked: 0,
          clicksLimit: 1000,
          domainsUsed: 0,
          domainsLimit: 0,
        },
      });
      await expect(user.validate()).rejects.toThrow(/cannot be negative/i);
    });
  });

  describe('role validation', () => {
    it('should default to user role', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
      });
      await user.save();

      expect(user.role).toBe('user');
    });

    it('should accept admin role', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Admin User',
        role: 'admin',
      });
      await user.save();

      expect(user.role).toBe('admin');
    });

    it('should reject invalid role', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
        role: 'superuser' as never,
      });
      await expect(user.validate()).rejects.toThrow(/role must be/i);
    });
  });

  describe('email verification', () => {
    it('should default emailVerified to false', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
      });
      await user.save();

      expect(user.emailVerified).toBe(false);
    });

    it('should generate email verification token', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
      });
      await user.save();

      const token = user.generateEmailVerificationToken();
      expect(token).toBeTruthy();
      expect(token.length).toBeGreaterThan(10);
      expect(user.emailVerificationToken).toBe(token);
      expect(user.emailVerificationExpires).toBeInstanceOf(Date);
    });
  });

  describe('JWT token generation', () => {
    it('should generate auth token', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
      });
      await user.save();

      const token = user.generateAuthToken();
      expect(token).toBeTruthy();
      expect(token.split('.')).toHaveLength(3); // JWT has 3 parts
    });

    it('should generate refresh token', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
      });
      await user.save();

      const token = user.generateRefreshToken();
      expect(token).toBeTruthy();
      expect(token.split('.')).toHaveLength(3); // JWT has 3 parts
    });
  });

  describe('name validation', () => {
    it('should trim name whitespace', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: '  Test User  ',
      });
      await user.save();

      expect(user.name).toBe('Test User');
    });

    it('should reject name longer than 100 characters', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'A'.repeat(101),
      });
      await expect(user.validate()).rejects.toThrow(/cannot exceed 100 characters/i);
    });
  });

  describe('admin moderation fields', () => {
    it('should default isBanned to false', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
      });
      await user.save();

      expect(user.isBanned).toBe(false);
    });

    it('should accept ban details', async () => {
      const admin = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Admin',
        role: 'admin',
      });
      await admin.save();

      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
        isBanned: true,
        banReason: 'Spam violation',
        bannedAt: new Date(),
        bannedBy: admin._id,
      });
      await user.save();

      expect(user.isBanned).toBe(true);
      expect(user.banReason).toBe('Spam violation');
      expect(user.bannedAt).toBeInstanceOf(Date);
      expect(user.bannedBy?.toString()).toBe((admin._id as mongoose.Types.ObjectId).toString());
    });

    it('should reject ban reason longer than 500 characters', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
        banReason: 'A'.repeat(501),
      });
      await expect(user.validate()).rejects.toThrow(/cannot exceed 500 characters/i);
    });
  });

  describe('timestamps', () => {
    it('should automatically add createdAt and updatedAt', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
      });
      await user.save();

      expect(user.createdAt).toBeInstanceOf(Date);
      expect(user.updatedAt).toBeInstanceOf(Date);
    });

    it('should update updatedAt on modification', async () => {
      const user = new User({
        email: uniqueEmail(),
        password: 'password123',
        name: 'Test User',
      });
      await user.save();

      const originalUpdatedAt = user.updatedAt;

      // Wait a bit to ensure timestamp difference
      await new Promise((resolve) => setTimeout(resolve, 10));

      user.name = 'Updated Name';
      await user.save();

      expect(user.updatedAt?.getTime()).toBeGreaterThan(originalUpdatedAt!.getTime());
    });
  });
});
