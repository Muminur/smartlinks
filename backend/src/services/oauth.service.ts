import { randomInt } from 'crypto';
import axios from 'axios';
import User, { IUserDocument } from '../models/user.model';
import { config } from '../config/env';
import { authService } from './auth.service';
import { assertRegistrationOpen } from './systemSettings.service';
import { logger } from '../utils/logger';
import { AccountBannedError, UnauthorizedError } from '../utils/errorHandler';

interface OAuthProfile {
  id: string;
  email: string;
  name: string;
  avatar?: string;
  provider: 'google' | 'github';
}

interface GoogleTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  id_token?: string;
}

interface GoogleUserInfo {
  id: string;
  email: string;
  name: string;
  picture?: string;
  verified_email: boolean;
}

interface GitHubTokenResponse {
  access_token: string;
  token_type: string;
  scope: string;
}

interface GitHubUserInfo {
  id: number;
  login: string;
  name: string | null;
  email: string | null;
  avatar_url: string;
}

interface GitHubEmail {
  email: string;
  primary: boolean;
  verified: boolean;
}

interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

/**
 * An Axios error carries the whole request, including the client secret and the
 * authorization code. Keep only the message, so that they cannot end up in a log.
 */
const withoutRequestDetails = (error: unknown): unknown =>
  axios.isAxiosError(error) ? new Error(`OAuth provider request failed: ${error.message}`) : error;

const emailNotVerified = (message: string): UnauthorizedError => {
  const error = new UnauthorizedError(message);
  error.code = 'EMAIL_NOT_VERIFIED';
  return error;
};

class OAuthService {
  /**
   * OAuth credentials are read lazily via getters to ensure environment variables
   * are loaded (via dotenv) before they are accessed. This prevents issues where
   * the singleton is instantiated at module load time before dotenv.config() runs.
   */

  private get googleClientId(): string {
    return process.env.GOOGLE_CLIENT_ID || '';
  }

  private get googleClientSecret(): string {
    return process.env.GOOGLE_CLIENT_SECRET || '';
  }

  private get googleCallbackUrl(): string {
    return process.env.GOOGLE_CALLBACK_URL || `${config.FRONTEND_URL}/api/auth/google/callback`;
  }

  private get githubClientId(): string {
    return process.env.GITHUB_CLIENT_ID || '';
  }

  private get githubClientSecret(): string {
    return process.env.GITHUB_CLIENT_SECRET || '';
  }

  private get githubCallbackUrl(): string {
    return process.env.GITHUB_CALLBACK_URL || `${config.FRONTEND_URL}/api/auth/github/callback`;
  }

  /**
   * Get Google OAuth URL for authorization
   */
  getGoogleAuthUrl(state?: string): string {
    const params = new URLSearchParams({
      client_id: this.googleClientId,
      redirect_uri: this.googleCallbackUrl,
      response_type: 'code',
      scope: 'openid email profile',
      access_type: 'offline',
      prompt: 'consent',
      ...(state && { state }),
    });

    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  /**
   * Get GitHub OAuth URL for authorization
   */
  getGitHubAuthUrl(state?: string): string {
    const params = new URLSearchParams({
      client_id: this.githubClientId,
      redirect_uri: this.githubCallbackUrl,
      scope: 'user:email read:user',
      ...(state && { state }),
    });

    return `https://github.com/login/oauth/authorize?${params.toString()}`;
  }

  /**
   * Exchange Google authorization code for tokens and user info
   */
  async handleGoogleCallback(code: string): Promise<{ user: IUserDocument; tokens: AuthTokens }> {
    try {
      // Exchange code for tokens
      const tokenResponse = await axios.post<GoogleTokenResponse>(
        'https://oauth2.googleapis.com/token',
        {
          client_id: this.googleClientId,
          client_secret: this.googleClientSecret,
          code,
          grant_type: 'authorization_code',
          redirect_uri: this.googleCallbackUrl,
        },
        {
          headers: { 'Content-Type': 'application/json' },
        }
      );

      const { access_token } = tokenResponse.data;

      // Get user info
      const userResponse = await axios.get<GoogleUserInfo>(
        'https://www.googleapis.com/oauth2/v2/userinfo',
        {
          headers: { Authorization: `Bearer ${access_token}` },
        }
      );

      const googleUser = userResponse.data;

      if (!googleUser.email || !googleUser.verified_email) {
        throw emailNotVerified('Google account email is not verified');
      }

      const profile: OAuthProfile = {
        id: googleUser.id,
        email: googleUser.email,
        name: googleUser.name || googleUser.email.split('@')[0],
        avatar: googleUser.picture,
        provider: 'google',
      };

      return this.findOrCreateUser(profile);
    } catch (error) {
      throw withoutRequestDetails(error);
    }
  }

  /**
   * Exchange GitHub authorization code for tokens and user info
   */
  async handleGitHubCallback(code: string): Promise<{ user: IUserDocument; tokens: AuthTokens }> {
    try {
      // Exchange code for token
      const tokenResponse = await axios.post<GitHubTokenResponse>(
        'https://github.com/login/oauth/access_token',
        {
          client_id: this.githubClientId,
          client_secret: this.githubClientSecret,
          code,
          redirect_uri: this.githubCallbackUrl,
        },
        {
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
        }
      );

      const { access_token } = tokenResponse.data;

      // Get user info
      const userResponse = await axios.get<GitHubUserInfo>(
        'https://api.github.com/user',
        {
          headers: { Authorization: `Bearer ${access_token}` },
        }
      );

      const githubUser = userResponse.data;

      // The address on the profile says nothing about being verified
      const emailResponse = await axios.get<GitHubEmail[]>('https://api.github.com/user/emails', {
        headers: { Authorization: `Bearer ${access_token}` },
      });
      const email = emailResponse.data.find((e) => e.primary && e.verified)?.email;

      if (!email) {
        throw emailNotVerified('GitHub account does not have a verified email');
      }

      const profile: OAuthProfile = {
        id: String(githubUser.id),
        email,
        name: githubUser.name || githubUser.login,
        avatar: githubUser.avatar_url,
        provider: 'github',
      };

      return this.findOrCreateUser(profile);
    } catch (error) {
      throw withoutRequestDetails(error);
    }
  }

  /**
   * Find existing user or create new one from OAuth profile
   */
  private async findOrCreateUser(profile: OAuthProfile): Promise<{ user: IUserDocument; tokens: AuthTokens }> {
    // Check if user already exists by email
    let user = await User.findOne({ email: profile.email });

    if (user) {
      if (user.isBanned) {
        throw new AccountBannedError();
      }

      // Update avatar if not set
      if (!user.avatar && profile.avatar) {
        user.avatar = profile.avatar;
      }

      // Whoever registered this address never proved it was theirs, and may have
      // done so to keep a password for the real owner's account. Shut them out.
      const wasUnverified = !user.emailVerified;
      if (wasUnverified) {
        user.password = this.generateRandomPassword();
        user.emailVerified = true;
        user.sessions = [];
      }

      user.lastLogin = new Date();
      await user.save();
      if (wasUnverified) {
        // Already saved; this also covers cached lookups and live sockets
        await authService.revokeAllSessions(String(user._id));
      }
    } else {
      // Signing in through a provider creates accounts too
      await assertRegistrationOpen();

      // Create new user
      user = new User({
        email: profile.email,
        name: profile.name,
        avatar: profile.avatar,
        password: this.generateRandomPassword(),
        emailVerified: true, // OAuth users are automatically verified
        lastLogin: new Date(),
      });

      await user.save();
      logger.info(`New OAuth user registered: ${user._id} via ${profile.provider}`);
    }

    const tokens = await authService.startSession(user);

    logger.info(`User logged in via ${profile.provider}: ${user._id}`);

    return { user, tokens };
  }

  /**
   * Generate a random password for OAuth users
   */
  private generateRandomPassword(): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*';
    let password = '';
    for (let i = 0; i < 32; i++) {
      password += chars.charAt(randomInt(chars.length));
    }
    return password;
  }
}

export const oauthService = new OAuthService();
