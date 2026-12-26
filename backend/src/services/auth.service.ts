import { randomUUID } from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from '../config/env';
import User, { hashToken, IUserDocument } from '../models/user.model';
import { emailService } from './email.service';
import { CacheService } from './cache.service';
import { assertRegistrationOpen } from './systemSettings.service';
import { logger } from '../utils/logger';
import {
  AccountBannedError,
  UnauthorizedError,
  NotFoundError,
  ValidationError,
  ConflictError,
} from '../utils/errorHandler';

interface RegisterData {
  email: string;
  password: string;
  name: string;
}

interface LoginCredentials {
  email: string;
  password: string;
}

interface TokenPayload {
  id: string;
  email: string;
  role: string;
  /** Session the token belongs to */
  sid?: string;
}

interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

/**
 * Prefix of the user lookups cached by authenticateToken, followed by the user
 * ID. It must start with "auth:": the admin service evicts by that pattern.
 */
export const AUTH_CACHE_PREFIX = 'auth:user:';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const UNIT_SECONDS: Record<string, number> = { s: 1, m: MINUTE, h: HOUR, d: DAY };

/**
 * Seconds in a setting like "15m" (s, m, h or d) or "900" (seconds), kept between
 * one minute and `max`. Warns when the setting is not used as written.
 */
const parseLifetime = (
  name: string,
  setting: string | undefined,
  { fallback, max }: { fallback: number; max: number }
): number => {
  const match = /^(\d+)([smhd]?)$/.exec(setting?.trim() ?? '');
  if (!match) {
    logger.warn(`${name} is not a lifetime like "15m" or "7d"; using ${fallback} seconds`);
    return fallback;
  }
  const seconds = Number(match[1]) * UNIT_SECONDS[match[2] || 's'];
  const allowed = Math.min(Math.max(seconds, MINUTE), max);
  if (allowed !== seconds) {
    logger.warn(`${name} must be between ${MINUTE} and ${max} seconds; using ${allowed} seconds`);
  }
  return allowed;
};

/** Lifetime of access tokens. Short, because a copied one works until it expires or is revoked. */
const ACCESS_TOKEN_SECONDS = parseLifetime('JWT_EXPIRES_IN', config.JWT_EXPIRE, {
  fallback: 15 * MINUTE,
  max: HOUR,
});

/** Lifetime of refresh tokens and of the cookie that holds them */
export const REFRESH_TOKEN_SECONDS = parseLifetime(
  'JWT_REFRESH_EXPIRES_IN',
  config.JWT_REFRESH_EXPIRE,
  { fallback: 7 * DAY, max: 90 * DAY }
);

/** The least recently used session is dropped beyond this number */
const MAX_SESSIONS_PER_USER = 10;

/**
 * How long a refresh token keeps working after it was replaced, for tabs that
 * refresh at the same moment and for retries of a request whose answer was lost
 */
const REFRESH_GRACE_MS = 30 * 1000;

/** Hash of a random value, compared against when the email is unknown */
const UNKNOWN_USER_HASH = '$2b$10$LGhebyNBpA0P2YZ5xbJdCOjQ41JAovq0b5gVZZm9ibUStHYYd6Aiy';

/** An email could not be sent. The email service has already logged why. */
export class EmailNotSentError extends Error {}

class AuthService {
  /**
   * Verify a JWT signed by this service. Whatever is wrong with the token, the
   * caller gets a 401.
   */
  private verifyToken(
    token: string,
    secret: string,
    messages: { expired: string; invalid: string }
  ): TokenPayload {
    let payload: unknown;
    try {
      payload = jwt.verify(token, secret, { algorithms: ['HS256'] });
    } catch (error) {
      // Not only JsonWebTokenError: a payload that is not JSON raises a SyntaxError
      throw new UnauthorizedError(
        error instanceof jwt.TokenExpiredError ? messages.expired : messages.invalid
      );
    }
    if (typeof (payload as Partial<TokenPayload>).id !== 'string') {
      throw new UnauthorizedError(messages.invalid);
    }
    return payload as TokenPayload;
  }

  /**
   * Forget the cached lookup of a user, so the next request reads the database
   */
  async clearAuthCache(userId: string): Promise<void> {
    await CacheService.delete(`${AUTH_CACHE_PREFIX}${userId}`);
  }

  /**
   * Generate JWT access token
   */
  private generateAccessToken(payload: TokenPayload): string {
    return jwt.sign(payload, config.JWT_SECRET, {
      expiresIn: ACCESS_TOKEN_SECONDS,
    });
  }

  /**
   * Generate JWT refresh token. The result depends only on the arguments, so
   * that a replacement can be generated again without having been stored.
   */
  private generateRefreshToken(payload: TokenPayload, jti: string, issuedAt: Date): string {
    const iat = Math.floor(issuedAt.getTime() / 1000);
    return jwt.sign({ ...payload, jti, iat }, config.JWT_REFRESH_SECRET, {
      expiresIn: REFRESH_TOKEN_SECONDS,
    });
  }

  /** The one refresh token that replaces `token` when it is rotated at `rotatedAt` */
  private generateSuccessor(token: string, decoded: TokenPayload, rotatedAt: Date): string {
    const { id, email, role, sid } = decoded;
    return this.generateRefreshToken({ id, email, role, sid }, hashToken(token), rotatedAt);
  }

  /**
   * Start a session for a user who has just proven their identity
   */
  async startSession(user: IUserDocument): Promise<AuthTokens> {
    const now = new Date(Date.now());
    const sid = randomUUID();
    const payload: TokenPayload = {
      id: String(user._id),
      email: user.email,
      role: user.role,
      sid,
    };
    const accessToken = this.generateAccessToken(payload);
    const refreshToken = this.generateRefreshToken(payload, randomUUID(), now);

    await User.updateOne(
      { _id: user._id },
      {
        $push: {
          sessions: {
            $each: [{ sid, tokenHash: hashToken(refreshToken), lastUsedAt: now }],
            $sort: { lastUsedAt: 1 },
            $slice: -MAX_SESSIONS_PER_USER,
          },
        },
      }
    );

    return { accessToken, refreshToken };
  }

  /**
   * Close the live sockets of a session, or of all sessions of a user. The
   * sessions have ended by then, so a failure here is only logged.
   *
   * Imported on use: the WebSocket service imports this module, and loading it
   * from the top of this file would make each depend on the other being ready.
   */
  private async closeSockets(userId: string, sid?: string): Promise<void> {
    try {
      const { disconnectUser } = await import('./websocket.service');
      disconnectUser(userId, { sid });
    } catch (error) {
      logger.error('Failed to close the sockets of an ended session:', error);
    }
  }

  /**
   * End every session of a user. Their refresh tokens stop working at once, and
   * so do their access tokens (within the cache TTL if the cache is unreachable).
   * Their live sockets are closed.
   */
  async revokeAllSessions(userId: string): Promise<void> {
    await User.updateOne({ _id: userId }, { $set: { sessions: [] }, $unset: { refreshToken: 1 } });
    await this.clearAuthCache(userId);
    await this.closeSockets(userId);
  }

  /**
   * Register a new user
   */
  async register(userData: RegisterData): Promise<{ user: IUserDocument; tokens: AuthTokens }> {
    // Refused before the address is looked at: the answer says nothing about it
    await assertRegistrationOpen();

    // Check if user already exists
    const existingUser = await User.findOne({ email: userData.email });
    if (existingUser) {
      throw new ConflictError('User with this email already exists');
    }

    // Create new user
    const user = new User({
      email: userData.email,
      password: userData.password,
      name: userData.name,
    });

    // Generate email verification token
    const verificationToken = user.generateEmailVerificationToken();

    // Save user
    await user.save();

    // Send verification email
    try {
      await emailService.sendVerificationEmail(user, verificationToken);
    } catch {
      // Logged by the email service; registration does not depend on it
    }

    const tokens = await this.startSession(user);

    logger.info(`New user registered: ${user._id}`);

    return { user, tokens };
  }

  /**
   * Login user
   */
  async login(credentials: LoginCredentials): Promise<{ user: IUserDocument; tokens: AuthTokens }> {
    // Find user by email (include password field)
    const user = await User.findOne({ email: credentials.email }).select('+password');

    if (!user) {
      // Take as long as for a known email, so timing does not reveal accounts
      await bcrypt.compare(credentials.password, UNKNOWN_USER_HASH);
      throw new UnauthorizedError('Invalid email or password');
    }

    // Check password
    const isPasswordValid = await user.comparePassword(credentials.password);
    if (!isPasswordValid) {
      throw new UnauthorizedError('Invalid email or password');
    }

    // Only after the password check: strangers must not learn about the ban
    if (user.isBanned) {
      throw new AccountBannedError();
    }

    user.lastLogin = new Date();
    await user.save();

    const tokens = await this.startSession(user);

    logger.info(`User logged in: ${user._id}`);

    return { user, tokens };
  }

  /**
   * Verify email with token
   */
  async verifyEmail(token: string): Promise<IUserDocument> {
    // Find user with valid token
    const user = await User.findOne({
      emailVerificationToken: hashToken(token),
      emailVerificationExpires: { $gt: new Date() },
    }).select('+emailVerificationToken +emailVerificationExpires');

    if (!user) {
      throw new ValidationError('Invalid or expired verification token');
    }

    // Mark email as verified
    user.emailVerified = true;
    user.emailVerificationToken = undefined;
    user.emailVerificationExpires = undefined;
    await user.save();

    // Send welcome email
    try {
      await emailService.sendWelcomeEmail(user);
    } catch {
      // Logged by the email service; verification does not depend on it
    }

    logger.info(`Email verified for user: ${user._id}`);

    return user;
  }

  /**
   * Initiate password reset process
   */
  async forgotPassword(email: string): Promise<void> {
    const user = await User.findOne({ email });

    if (!user) {
      // Don't reveal if user exists or not
      logger.info('Password reset requested for an unknown email');
      return;
    }

    // Generate reset token
    const resetToken = user.generatePasswordResetToken();
    await user.save();

    // Send reset email
    try {
      await emailService.sendPasswordResetEmail(user, resetToken);
      logger.info(`Password reset email sent to user: ${user._id}`);
    } catch (cause) {
      throw new EmailNotSentError('Failed to send password reset email', { cause });
    }
  }

  /**
   * Reset password with token
   */
  async resetPassword(token: string, newPassword: string): Promise<IUserDocument> {
    // Consume the token in the same step that finds it, so it works only once
    const user = await User.findOneAndUpdate(
      {
        resetPasswordToken: hashToken(token),
        resetPasswordExpires: { $gt: new Date() },
      },
      { $unset: { resetPasswordToken: 1, resetPasswordExpires: 1 } },
      { new: true }
    );

    if (!user) {
      throw new ValidationError('Invalid or expired password reset token');
    }

    // Update password
    user.password = newPassword;
    await user.save();
    await this.revokeAllSessions(String(user._id));

    // Send confirmation email
    try {
      await emailService.sendPasswordChangedEmail(user);
    } catch {
      // Logged by the email service; the reset does not depend on it
    }

    logger.info(`Password reset successful for user: ${user._id}`);

    return user;
  }

  /**
   * Refresh access token using refresh token
   *
   * Every refresh token is replaced when it is used. The replaced one is
   * answered with the same replacement for REFRESH_GRACE_MS; after that, using
   * it means that somebody holds a copy, and all of the user's sessions end.
   */
  async refreshToken(refreshToken: string): Promise<AuthTokens> {
    const decoded = this.verifyRefreshToken(refreshToken);
    const { id, sid } = decoded;
    const tokenHash = hashToken(refreshToken);

    // A second pass is only needed when a simultaneous refresh came first
    for (let attempt = 0; attempt < 2; attempt++) {
      const user = await User.findById(id).select('+sessions');
      const session = user?.sessions?.find((candidate) => candidate.sid === sid);
      if (!user || !session) {
        throw new UnauthorizedError('Invalid refresh token');
      }
      if (user.isBanned) {
        throw new AccountBannedError();
      }

      const accessToken = this.generateAccessToken({
        id,
        email: user.email,
        role: user.role,
        sid,
      });
      const now = new Date(Date.now());
      const inGrace =
        !!session.previousHash &&
        now.getTime() - session.lastUsedAt.getTime() <= REFRESH_GRACE_MS;

      if (tokenHash === session.previousHash && inGrace) {
        return {
          accessToken,
          refreshToken: this.generateSuccessor(refreshToken, decoded, session.lastUsedAt),
        };
      }

      if (tokenHash !== session.tokenHash) {
        await this.revokeAllSessions(id);
        const reuse = new UnauthorizedError('Invalid refresh token');
        reuse.logContext = { event: 'refresh_token_reuse', userId: id };
        throw reuse;
      }

      // Not rotated again yet: the previous token would lose its grace period
      if (inGrace) {
        return { accessToken, refreshToken };
      }

      const successor = this.generateSuccessor(refreshToken, decoded, now);
      const rotated = await User.updateOne(
        { _id: id, sessions: { $elemMatch: { sid, tokenHash } } },
        {
          $set: {
            'sessions.$.tokenHash': hashToken(successor),
            'sessions.$.previousHash': tokenHash,
            'sessions.$.lastUsedAt': now,
          },
        }
      );
      if (rotated.modifiedCount === 1) {
        logger.info(`Token refreshed for user: ${id}`);
        return { accessToken, refreshToken: successor };
      }
    }

    throw new UnauthorizedError('Invalid refresh token');
  }

  /**
   * Logout user: end one session, or all of them when none is given
   */
  async logout(userId: string, sessionId?: string): Promise<void> {
    if (!(await User.exists({ _id: userId }))) {
      throw new NotFoundError('User not found');
    }

    if (sessionId) {
      await User.updateOne({ _id: userId }, { $pull: { sessions: { sid: sessionId } } });
      await this.clearAuthCache(userId);
      await this.closeSockets(userId, sessionId);
    } else {
      await this.revokeAllSessions(userId);
    }

    logger.info(`User logged out: ${userId}`);
  }

  /**
   * Verify the signature and expiry of a refresh token, not whether its session
   * still exists. Tokens from before sessions were introduced are refused.
   */
  verifyRefreshToken(token: string): TokenPayload & { sid: string } {
    const { sid, ...payload } = this.verifyToken(token, config.JWT_REFRESH_SECRET, {
      expired: 'Refresh token expired',
      invalid: 'Invalid refresh token',
    });
    if (typeof sid !== 'string') {
      throw new UnauthorizedError('Invalid refresh token');
    }
    return { ...payload, sid };
  }

  /**
   * Verify JWT access token
   */
  verifyAccessToken(token: string): TokenPayload {
    return this.verifyToken(token, config.JWT_SECRET, {
      expired: 'Token expired',
      invalid: 'Invalid token',
    });
  }

  /**
   * Get user by ID, including their sessions (never part of the JSON form)
   */
  async getUserById(userId: string): Promise<IUserDocument> {
    const user = await User.findById(userId).select('+sessions');

    if (!user) {
      throw new NotFoundError('User not found');
    }

    return user;
  }

  /**
   * Resend verification email
   */
  async resendVerificationEmail(email: string): Promise<void> {
    const user = await User.findOne({ email });

    if (!user) {
      throw new NotFoundError('User not found');
    }

    if (user.emailVerified) {
      throw new ValidationError('Email is already verified');
    }

    // Generate new verification token
    const verificationToken = user.generateEmailVerificationToken();
    await user.save();

    // Send verification email
    try {
      await emailService.sendVerificationEmail(user, verificationToken);
      logger.info(`Verification email resent to user: ${user._id}`);
    } catch (cause) {
      throw new EmailNotSentError('Failed to send verification email', { cause });
    }
  }
}

export const authService = new AuthService();
