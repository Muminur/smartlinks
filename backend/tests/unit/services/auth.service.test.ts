import mongoose from 'mongoose';
import * as jwt from 'jsonwebtoken';
import { authService } from '../../../src/services/auth.service';
import { emailService } from '../../../src/services/email.service';
import User, { IUserDocument } from '../../../src/models/user.model';
import {
  UnauthorizedError,
  NotFoundError,
  ValidationError,
  ConflictError,
} from '../../../src/utils/errorHandler';
import { config } from '../../../src/config/env';

// Mock email service
jest.mock('../../../src/services/email.service', () => ({
  emailService: {
    sendVerificationEmail: jest.fn().mockResolvedValue(undefined),
    sendPasswordResetEmail: jest.fn().mockResolvedValue(undefined),
    sendWelcomeEmail: jest.fn().mockResolvedValue(undefined),
    sendPasswordChangedEmail: jest.fn().mockResolvedValue(undefined),
  },
}));

// Mock logger to avoid console noise
jest.mock('../../../src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

describe('AuthService', () => {
  // Clear database once at start, not before each test (avoids race conditions with nested beforeEach)
  beforeAll(async () => {
    const collections = mongoose.connection.collections;
    for (const key in collections) {
      await collections[key].deleteMany({});
    }
  });

  // Clear mocks before each test but NOT the database
  beforeEach(async () => {
    jest.clearAllMocks();
  });

  afterAll(async () => {
    // Clean up after all tests
    const collections = mongoose.connection.collections;
    for (const key in collections) {
      await collections[key].deleteMany({});
    }
  });

  describe('register', () => {
    let validRegisterData: { email: string; password: string; name: string };

    beforeEach(() => {
      // Use unique email for each test to avoid conflicts
      validRegisterData = {
        email: `user-${Date.now()}-${Math.random()}@example.com`,
        password: 'SecurePassword123!',
        name: 'New User',
      };
    });

    it('should create user with hashed password', async () => {
      const { user, tokens } = await authService.register(validRegisterData);

      expect(user).toBeDefined();
      expect(user.email).toBe(validRegisterData.email);
      expect(user.name).toBe(validRegisterData.name);
      expect(user.password).not.toBe(validRegisterData.password); // Password should be hashed
      expect(tokens.accessToken).toBeDefined();
      expect(tokens.refreshToken).toBeDefined();
    });

    it('should generate email verification token', async () => {
      const { user } = await authService.register(validRegisterData);

      // Query by email to avoid timing issues
      const savedUser = await User.findOne({ email: user.email }).select(
        '+emailVerificationToken +emailVerificationExpires'
      );
      expect(savedUser).toBeDefined();
      expect(savedUser?.emailVerificationToken).toBeDefined();
      expect(savedUser?.emailVerificationExpires).toBeDefined();
      expect(savedUser?.emailVerificationExpires).toBeInstanceOf(Date);
    });

    it('should throw ConflictError for duplicate email', async () => {
      const duplicateData = {
        email: `duplicate-${Date.now()}@example.com`,
        password: 'SecurePassword123!',
        name: 'Duplicate User',
      };

      await authService.register(duplicateData);

      await expect(authService.register(duplicateData)).rejects.toThrow(ConflictError);
      await expect(authService.register(duplicateData)).rejects.toThrow(
        'User with this email already exists'
      );
    });

    it('should send verification email', async () => {
      const { user } = await authService.register(validRegisterData);

      expect(emailService.sendVerificationEmail).toHaveBeenCalledTimes(1);
      expect(emailService.sendVerificationEmail).toHaveBeenCalledWith(
        expect.objectContaining({ email: user.email }),
        expect.any(String)
      );
    });

    it('should generate access and refresh tokens', async () => {
      const { tokens } = await authService.register(validRegisterData);

      expect(tokens.accessToken).toBeDefined();
      expect(tokens.refreshToken).toBeDefined();

      // Verify access token is valid
      const accessPayload = jwt.verify(tokens.accessToken, config.JWT_SECRET) as any;
      expect(accessPayload.email).toBe(validRegisterData.email);

      // Verify refresh token is valid
      const refreshPayload = jwt.verify(tokens.refreshToken, config.JWT_REFRESH_SECRET) as any;
      expect(refreshPayload.email).toBe(validRegisterData.email);
    });

    it('should set default quota based on free plan', async () => {
      const { user } = await authService.register(validRegisterData);

      expect(user.plan.type).toBe('free');
      expect(user.quota.linksCreated).toBe(0);
      expect(user.quota.clicksTracked).toBe(0);
    });

    it('should continue registration if email sending fails', async () => {
      const failData = {
        email: `fail-${Date.now()}-${Math.random()}@example.com`,
        password: 'SecurePassword123!',
        name: 'Fail User',
      };

      (emailService.sendVerificationEmail as jest.Mock).mockRejectedValueOnce(
        new Error('Email service down')
      );

      const { user, tokens } = await authService.register(failData);

      expect(user).toBeDefined();
      expect(user.email).toBe(failData.email);
      expect(tokens.accessToken).toBeDefined();
      // Registration should succeed even if email fails
    });

    it('should store refresh token in user document', async () => {
      const { user, tokens } = await authService.register(validRegisterData);

      const savedUser = await User.findOne({ email: user.email }).select('+refreshToken');
      expect(savedUser).toBeDefined();
      expect(savedUser?.refreshToken).toBe(tokens.refreshToken);
    });
  });

  describe('login', () => {
    let testUser: { email: string; password: string; name: string };

    beforeEach(async () => {
      testUser = {
        email: `test-${Date.now()}-${Math.random()}@example.com`,
        password: 'TestPassword123!',
        name: 'Test User',
      };
      await authService.register(testUser);
    });

    it('should authenticate with valid credentials', async () => {
      const loginResult = await authService.login({
        email: testUser.email,
        password: testUser.password,
      });

      expect(loginResult).toBeDefined();
      expect(loginResult.user).toBeDefined();
      expect(loginResult.user.email).toBe(testUser.email);
      expect(loginResult.tokens).toBeDefined();
      expect(loginResult.tokens.accessToken).toBeDefined();
      expect(loginResult.tokens.refreshToken).toBeDefined();
    });

    it('should throw UnauthorizedError for invalid password', async () => {
      await expect(
        authService.login({
          email: testUser.email,
          password: 'WrongPassword123!',
        })
      ).rejects.toThrow(UnauthorizedError);

      await expect(
        authService.login({
          email: testUser.email,
          password: 'WrongPassword123!',
        })
      ).rejects.toThrow('Invalid email or password');
    });

    it('should throw UnauthorizedError for non-existent user', async () => {
      await expect(
        authService.login({
          email: 'nonexistent@example.com',
          password: 'SomePassword123!',
        })
      ).rejects.toThrow(UnauthorizedError);

      await expect(
        authService.login({
          email: 'nonexistent@example.com',
          password: 'SomePassword123!',
        })
      ).rejects.toThrow('Invalid email or password');
    });

    it('should update lastLogin timestamp', async () => {
      const beforeLogin = new Date();

      const { user } = await authService.login({
        email: testUser.email,
        password: testUser.password,
      });

      expect(user.lastLogin).toBeDefined();
      expect(user.lastLogin!.getTime()).toBeGreaterThanOrEqual(beforeLogin.getTime());
    });

    it('should store new refresh token', async () => {
      const { user, tokens } = await authService.login({
        email: testUser.email,
        password: testUser.password,
      });

      const savedUser = await User.findOne({ email: user.email }).select('+refreshToken');
      expect(savedUser).toBeDefined();
      expect(savedUser?.refreshToken).toBe(tokens.refreshToken);
    });

    it('should generate new tokens on each login', async () => {
      const login1 = await authService.login({
        email: testUser.email,
        password: testUser.password,
      });

      // Longer delay to ensure different timestamps in JWT (JWT uses seconds, not ms)
      await new Promise(resolve => setTimeout(resolve, 1100));

      const login2 = await authService.login({
        email: testUser.email,
        password: testUser.password,
      });

      expect(login1.tokens.accessToken).not.toBe(login2.tokens.accessToken);
      expect(login1.tokens.refreshToken).not.toBe(login2.tokens.refreshToken);
    });
  });

  describe('verifyEmail', () => {
    let verificationToken: string;
    let testEmail: string;

    beforeEach(async () => {
      testEmail = `verify-${Date.now()}-${Math.random()}@example.com`;
      await authService.register({
        email: testEmail,
        password: 'Password123!',
        name: 'Verify User',
      });

      const savedUser = await User.findOne({ email: testEmail }).select('+emailVerificationToken');
      verificationToken = savedUser!.emailVerificationToken!;
    });

    it('should verify email with valid token', async () => {
      const verifiedUser = await authService.verifyEmail(verificationToken);

      expect(verifiedUser.emailVerified).toBe(true);
      expect(verifiedUser.emailVerificationToken).toBeUndefined();
      expect(verifiedUser.emailVerificationExpires).toBeUndefined();
    });

    it('should throw error for expired verification token', async () => {
      // Manually expire the token
      const updateResult = await User.findOneAndUpdate(
        { email: testEmail },
        { emailVerificationExpires: new Date(Date.now() - 1000) },
        { new: true }
      );
      expect(updateResult).toBeDefined();

      await expect(authService.verifyEmail(verificationToken)).rejects.toThrow(ValidationError);
      await expect(authService.verifyEmail(verificationToken)).rejects.toThrow(
        'Invalid or expired verification token'
      );
    });

    it('should throw error for invalid token', async () => {
      await expect(authService.verifyEmail('invalid-token-12345')).rejects.toThrow(
        ValidationError
      );
    });

    it('should send welcome email after verification', async () => {
      await authService.verifyEmail(verificationToken);

      expect(emailService.sendWelcomeEmail).toHaveBeenCalledTimes(1);
      expect(emailService.sendWelcomeEmail).toHaveBeenCalledWith(
        expect.objectContaining({ email: testEmail })
      );
    });

    it('should continue verification if welcome email fails', async () => {
      (emailService.sendWelcomeEmail as jest.Mock).mockRejectedValueOnce(
        new Error('Email service down')
      );

      const verifiedUser = await authService.verifyEmail(verificationToken);

      expect(verifiedUser.emailVerified).toBe(true);
      // Verification should succeed even if welcome email fails
    });
  });

  describe('refreshToken', () => {
    let refreshToken: string;
    let testEmail: string;

    beforeEach(async () => {
      testEmail = `refresh-${Date.now()}-${Math.random()}@example.com`;
      const result = await authService.register({
        email: testEmail,
        password: 'Password123!',
        name: 'Refresh User',
      });
      refreshToken = result.tokens.refreshToken;
    });

    it('should generate new access token with valid refresh token', async () => {
      const tokens = await authService.refreshToken(refreshToken);

      expect(tokens.accessToken).toBeDefined();
      expect(tokens.refreshToken).toBeDefined();
      expect(tokens.accessToken).not.toBe(refreshToken);
    });

    it('should throw UnauthorizedError for invalid refresh token', async () => {
      await expect(authService.refreshToken('invalid.refresh.token')).rejects.toThrow(
        UnauthorizedError
      );
    });

    it('should throw UnauthorizedError for expired refresh token', async () => {
      const tempUser = await User.findOne({ email: testEmail });
      const expiredToken = jwt.sign(
        { id: String(tempUser!._id), email: testEmail, role: tempUser!.role },
        config.JWT_REFRESH_SECRET,
        { expiresIn: '-1d' } // Expired 1 day ago
      );

      await expect(authService.refreshToken(expiredToken)).rejects.toThrow(UnauthorizedError);
      await expect(authService.refreshToken(expiredToken)).rejects.toThrow(
        'Refresh token expired'
      );
    });

    it('should throw UnauthorizedError if user not found', async () => {
      const fakeUserId = new mongoose.Types.ObjectId();
      // Create a valid token but for a user that doesn't exist
      const fakeToken = jwt.sign(
        { id: fakeUserId.toString(), email: 'fake@example.com', role: 'user' },
        config.JWT_REFRESH_SECRET,
        { expiresIn: '7d' }
      );

      await expect(authService.refreshToken(fakeToken)).rejects.toThrow(UnauthorizedError);
      await expect(authService.refreshToken(fakeToken)).rejects.toThrow('Invalid refresh token');
    });

    it('should update stored refresh token', async () => {
      // Delay to ensure JWT timestamp is different (JWT uses seconds, not ms)
      await new Promise(resolve => setTimeout(resolve, 1100));

      const tokens = await authService.refreshToken(refreshToken);

      const updatedUser = await User.findOne({ email: testEmail }).select('+refreshToken');
      expect(updatedUser?.refreshToken).toBe(tokens.refreshToken);
      expect(updatedUser?.refreshToken).not.toBe(refreshToken);
    });
  });

  describe('forgotPassword', () => {
    let testEmail: string;

    beforeEach(async () => {
      testEmail = `forgot-${Date.now()}-${Math.random()}@example.com`;
      await authService.register({
        email: testEmail,
        password: 'Password123!',
        name: 'Forgot User',
      });
    });

    it('should generate password reset token', async () => {
      await authService.forgotPassword(testEmail);

      const updatedUser = await User.findOne({ email: testEmail }).select(
        '+resetPasswordToken +resetPasswordExpires'
      );
      expect(updatedUser?.resetPasswordToken).toBeDefined();
      expect(updatedUser?.resetPasswordExpires).toBeDefined();
      expect(updatedUser?.resetPasswordExpires).toBeInstanceOf(Date);
    });

    it('should send password reset email', async () => {
      await authService.forgotPassword(testEmail);

      expect(emailService.sendPasswordResetEmail).toHaveBeenCalledTimes(1);
      expect(emailService.sendPasswordResetEmail).toHaveBeenCalledWith(
        expect.objectContaining({ email: testEmail }),
        expect.any(String)
      );
    });

    it('should not reveal if user exists or not', async () => {
      // Should not throw for non-existent email
      await expect(
        authService.forgotPassword('nonexistent@example.com')
      ).resolves.toBeUndefined();
    });

    it('should throw error if email service fails', async () => {
      (emailService.sendPasswordResetEmail as jest.Mock).mockRejectedValueOnce(
        new Error('Email service down')
      );

      await expect(authService.forgotPassword(testEmail)).rejects.toThrow(
        'Failed to send password reset email'
      );
    });
  });

  describe('resetPassword', () => {
    let resetToken: string;
    let testEmail: string;

    beforeEach(async () => {
      testEmail = `reset-${Date.now()}-${Math.random()}@example.com`;
      await authService.register({
        email: testEmail,
        password: 'OldPassword123!',
        name: 'Reset User',
      });

      await authService.forgotPassword(testEmail);

      const updatedUser = await User.findOne({ email: testEmail }).select('+resetPasswordToken');
      resetToken = updatedUser!.resetPasswordToken!;
    });

    it('should reset password with valid token', async () => {
      const newPassword = 'NewPassword456!';
      const resetUser = await authService.resetPassword(resetToken, newPassword);

      expect(resetUser).toBeDefined();
      expect(resetUser.email).toBe(testEmail);

      // Verify password was changed
      const updatedUser = await User.findOne({ email: testEmail }).select('+password');
      const isValidPassword = await updatedUser!.comparePassword(newPassword);
      expect(isValidPassword).toBe(true);
    });

    it('should throw error for expired token', async () => {
      // Manually expire the token
      await User.findOneAndUpdate(
        { email: testEmail },
        { resetPasswordExpires: new Date(Date.now() - 1000) }
      );

      await expect(authService.resetPassword(resetToken, 'NewPassword123!')).rejects.toThrow(
        ValidationError
      );
      await expect(authService.resetPassword(resetToken, 'NewPassword123!')).rejects.toThrow(
        'Invalid or expired password reset token'
      );
    });

    it('should throw error for invalid token', async () => {
      await expect(
        authService.resetPassword('invalid-token', 'NewPassword123!')
      ).rejects.toThrow(ValidationError);
    });

    it('should clear reset token after successful reset', async () => {
      await authService.resetPassword(resetToken, 'NewPassword456!');

      const updatedUser = await User.findOne({ email: testEmail }).select(
        '+resetPasswordToken +resetPasswordExpires'
      );
      // Mongoose returns null for cleared optional fields
      expect(updatedUser?.resetPasswordToken).toBeFalsy();
      expect(updatedUser?.resetPasswordExpires).toBeFalsy();
    });

    it('should invalidate all refresh tokens', async () => {
      const oldRefreshToken = (await User.findOne({ email: testEmail }).select('+refreshToken'))
        ?.refreshToken;
      expect(oldRefreshToken).toBeDefined();

      await authService.resetPassword(resetToken, 'NewPassword456!');

      const updatedUser = await User.findOne({ email: testEmail }).select('+refreshToken');
      // Mongoose returns null for cleared optional fields
      expect(updatedUser?.refreshToken).toBeFalsy();
    });

    it('should send password changed email', async () => {
      await authService.resetPassword(resetToken, 'NewPassword456!');

      expect(emailService.sendPasswordChangedEmail).toHaveBeenCalledTimes(1);
    });
  });

  describe('logout', () => {
    let user: IUserDocument;
    let testEmail: string;

    beforeEach(async () => {
      testEmail = `logout-${Date.now()}-${Math.random()}@example.com`;
      const result = await authService.register({
        email: testEmail,
        password: 'Password123!',
        name: 'Logout User',
      });
      user = result.user;
    });

    it('should clear refresh token', async () => {
      const beforeUser = await User.findOne({ email: testEmail }).select('+refreshToken');
      expect(beforeUser?.refreshToken).toBeDefined();

      await authService.logout(String(user._id));

      const afterUser = await User.findOne({ email: testEmail }).select('+refreshToken');
      // Mongoose returns null for cleared optional fields
      expect(afterUser?.refreshToken).toBeFalsy();
    });

    it('should throw NotFoundError for non-existent user', async () => {
      const fakeId = new mongoose.Types.ObjectId().toString();

      await expect(authService.logout(fakeId)).rejects.toThrow(NotFoundError);
      await expect(authService.logout(fakeId)).rejects.toThrow('User not found');
    });
  });

  describe('verifyAccessToken', () => {
    it('should verify valid access token', () => {
      const userId = new mongoose.Types.ObjectId().toString();
      const token = jwt.sign(
        { id: userId, email: 'test@example.com', role: 'user' },
        config.JWT_SECRET,
        { expiresIn: '15m' }
      );

      const payload = authService.verifyAccessToken(token);

      expect(payload).toBeDefined();
      expect(payload.id).toBe(userId);
      expect(payload.email).toBe('test@example.com');
      expect(payload.role).toBe('user');
    });

    it('should throw UnauthorizedError for invalid token', () => {
      expect(() => authService.verifyAccessToken('invalid.token.here')).toThrow(
        UnauthorizedError
      );
    });

    it('should throw UnauthorizedError for expired token', () => {
      const expiredToken = jwt.sign(
        { id: 'some-id', email: 'test@example.com', role: 'user' },
        config.JWT_SECRET,
        { expiresIn: '-1h' }
      );

      // The service actually throws "Token expired" message for jwt.TokenExpiredError
      expect(() => authService.verifyAccessToken(expiredToken)).toThrow(UnauthorizedError);
      expect(() => authService.verifyAccessToken(expiredToken)).toThrow('Token expired');
    });
  });

  describe('getUserById', () => {
    let user: IUserDocument;
    let testEmail: string;

    beforeEach(async () => {
      testEmail = `getuser-${Date.now()}-${Math.random()}@example.com`;
      const result = await authService.register({
        email: testEmail,
        password: 'Password123!',
        name: 'Get User',
      });
      user = result.user;
    });

    it('should return user by ID', async () => {
      const foundUser = await authService.getUserById(String(user._id));

      expect(foundUser).toBeDefined();
      expect(foundUser.email).toBe(testEmail);
      expect(foundUser.email).toBe(user.email);
    });

    it('should throw NotFoundError for non-existent user', async () => {
      const fakeId = new mongoose.Types.ObjectId().toString();

      await expect(authService.getUserById(fakeId)).rejects.toThrow(NotFoundError);
      await expect(authService.getUserById(fakeId)).rejects.toThrow('User not found');
    });
  });

  describe('resendVerificationEmail', () => {
    let testEmail: string;

    beforeEach(async () => {
      testEmail = `resend-${Date.now()}-${Math.random()}@example.com`;
      await authService.register({
        email: testEmail,
        password: 'Password123!',
        name: 'Resend User',
      });
      jest.clearAllMocks(); // Clear previous email sends
    });

    it('should generate new verification token', async () => {
      const oldUser = await User.findOne({ email: testEmail }).select('+emailVerificationToken');
      const oldToken = oldUser?.emailVerificationToken;

      await authService.resendVerificationEmail(testEmail);

      const newUser = await User.findOne({ email: testEmail }).select('+emailVerificationToken');
      const newToken = newUser?.emailVerificationToken;

      expect(newToken).toBeDefined();
      expect(newToken).not.toBe(oldToken);
    });

    it('should send verification email', async () => {
      await authService.resendVerificationEmail(testEmail);

      expect(emailService.sendVerificationEmail).toHaveBeenCalledTimes(1);
      expect(emailService.sendVerificationEmail).toHaveBeenCalledWith(
        expect.objectContaining({ email: testEmail }),
        expect.any(String)
      );
    });

    it('should throw NotFoundError for non-existent user', async () => {
      await expect(
        authService.resendVerificationEmail('nonexistent@example.com')
      ).rejects.toThrow(NotFoundError);
    });

    it('should throw ValidationError for already verified email', async () => {
      // Verify the email first
      const savedUser = await User.findOne({ email: testEmail }).select('+emailVerificationToken');
      await authService.verifyEmail(savedUser!.emailVerificationToken!);

      await expect(authService.resendVerificationEmail(testEmail)).rejects.toThrow(
        ValidationError
      );
      await expect(authService.resendVerificationEmail(testEmail)).rejects.toThrow(
        'Email is already verified'
      );
    });

    it('should throw error if email service fails', async () => {
      (emailService.sendVerificationEmail as jest.Mock).mockRejectedValueOnce(
        new Error('Email service down')
      );

      await expect(authService.resendVerificationEmail(testEmail)).rejects.toThrow(
        'Failed to send verification email'
      );
    });
  });
});
