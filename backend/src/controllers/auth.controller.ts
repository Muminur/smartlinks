import { CookieOptions, Request, Response, NextFunction } from 'express';
import { authService, EmailNotSentError, REFRESH_TOKEN_SECONDS } from '../services/auth.service';
import { ApiResponse } from '../types';
import { AuthRequest } from '../middleware/auth.middleware';
import { logFailure } from '../middleware/errorMiddleware';
import { getRequiredParam } from '../utils/requestParams';
import { NotFoundError, UnauthorizedError } from '../utils/errorHandler';

const REFRESH_COOKIE = 'refreshToken';

/**
 * The one policy for the refresh cookie, used to set and to clear it.
 *
 * COOKIE_SAME_SITE (strict, lax or none; default strict) and COOKIE_DOMAIN are
 * only needed when frontend and API do not share a registrable domain.
 */
const getRefreshCookieOptions = (): CookieOptions => {
  const requested = process.env.COOKIE_SAME_SITE?.trim().toLowerCase();
  const sameSite = requested === 'lax' || requested === 'none' ? requested : 'strict';
  return {
    httpOnly: true,
    // Browsers ignore SameSite=None without Secure
    secure: process.env.NODE_ENV === 'production' || sameSite === 'none',
    sameSite,
    domain: process.env.COOKIE_DOMAIN?.trim() || undefined,
    path: '/api/auth',
  };
};

export const setRefreshCookie = (res: Response, refreshToken: string): void => {
  const options = getRefreshCookieOptions();
  if (options.sameSite === 'none' && process.env.NODE_ENV === 'production' && !res.req.secure) {
    throw new Error('COOKIE_SAME_SITE=none requires HTTPS; refusing to send the refresh cookie');
  }
  res.cookie(REFRESH_COOKIE, refreshToken, { ...options, maxAge: REFRESH_TOKEN_SECONDS * 1000 });
};

const clearRefreshCookie = (res: Response): void => {
  res.clearCookie(REFRESH_COOKIE, getRefreshCookieOptions());
};

/**
 * Register a new user
 * POST /api/auth/register
 */
export const registerController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { email, password, name } = req.body;

    const { user, tokens } = await authService.register({
      email,
      password,
      name,
    });

    // Set refresh token in httpOnly cookie
    setRefreshCookie(res, tokens.refreshToken);

    const response: ApiResponse = {
      success: true,
      data: {
        user,
        accessToken: tokens.accessToken,
      },
      message: 'Registration successful. Please check your email to verify your account.',
    };

    res.status(201).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Login user
 * POST /api/auth/login
 */
export const loginController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { email, password } = req.body;

    const { user, tokens } = await authService.login({ email, password });

    // Set refresh token in httpOnly cookie
    setRefreshCookie(res, tokens.refreshToken);

    const response: ApiResponse = {
      success: true,
      data: {
        user,
        accessToken: tokens.accessToken,
      },
      message: 'Login successful',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Verify email address
 * GET /api/auth/verify-email/:token
 */
export const verifyEmailController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const token = getRequiredParam(req, 'token');

    const user = await authService.verifyEmail(token);

    const response: ApiResponse = {
      success: true,
      data: { user },
      message: 'Email verified successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Resend verification email
 * POST /api/auth/resend-verification
 */
export const resendVerificationController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { email } = req.body;

    // Like forgot-password: the answer must not depend on the account
    authService.resendVerificationEmail(email).catch((error: unknown) => {
      if (!(error instanceof EmailNotSentError)) logFailure(error, req);
    });

    const response: ApiResponse = {
      success: true,
      message:
        'If an unverified account exists with this email, a verification link has been sent',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Request password reset
 * POST /api/auth/forgot-password
 */
export const forgotPasswordController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { email } = req.body;

    // Not awaited: neither the time taken nor a failed email may reveal whether
    // the account exists
    authService.forgotPassword(email).catch((error: unknown) => {
      if (!(error instanceof EmailNotSentError)) logFailure(error, req);
    });

    const response: ApiResponse = {
      success: true,
      message: 'If an account exists with this email, a password reset link has been sent',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Reset password with token
 * POST /api/auth/reset-password
 */
export const resetPasswordController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { token, password } = req.body;

    const user = await authService.resetPassword(token, password);

    const response: ApiResponse = {
      success: true,
      data: { user },
      message: 'Password reset successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Refresh access token
 * POST /api/auth/refresh-token
 */
export const refreshTokenController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    // Get refresh token from cookie or body
    const refreshToken = req.cookies?.refreshToken || req.body?.refreshToken;

    if (!refreshToken) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'NO_REFRESH_TOKEN',
          message: 'Refresh token not provided',
        },
      };
      res.status(401).json(response);
      return;
    }

    const tokens = await authService.refreshToken(refreshToken);

    // Set new refresh token in httpOnly cookie
    setRefreshCookie(res, tokens.refreshToken);

    const response: ApiResponse = {
      success: true,
      data: {
        accessToken: tokens.accessToken,
      },
      message: 'Token refreshed successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

const verifyOrNull = <T>(verify: () => T): T | null => {
  try {
    return verify();
  } catch {
    return null;
  }
};

/**
 * Logout user: end the session of the refresh cookie and of the access token,
 * whichever is present. The cookie is enough, so an expired access token does not
 * keep anybody logged in. Other sites cannot send it (SameSite, see above).
 * POST /api/auth/logout
 */
export const logoutController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const cookie: unknown = req.cookies?.[REFRESH_COOKIE];
    const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
    const sessions = [
      typeof cookie === 'string' && verifyOrNull(() => authService.verifyRefreshToken(cookie)),
      bearer && verifyOrNull(() => authService.verifyAccessToken(bearer)),
    ].filter((session) => !!session);

    if (!cookie && sessions.length === 0) {
      throw new UnauthorizedError('No valid token provided');
    }

    clearRefreshCookie(res);
    for (const { id, sid } of sessions) {
      try {
        await authService.logout(id, sid);
      } catch (error) {
        // The account was deleted: nothing left to end
        if (!(error instanceof NotFoundError)) {
          throw error;
        }
      }
    }

    const response: ApiResponse = {
      success: true,
      message: 'Logout successful',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get current authenticated user
 * GET /api/auth/me
 */
export const currentUserController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'User not authenticated',
        },
      };
      res.status(401).json(response);
      return;
    }

    const user = await authService.getUserById(userId);

    const response: ApiResponse = {
      success: true,
      data: { user },
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Change password for authenticated user
 * PUT /api/auth/change-password
 */
export const changePasswordController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const { currentPassword, newPassword } = req.body;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'User not authenticated',
        },
      };
      res.status(401).json(response);
      return;
    }

    // Import User model to get password
    const User = (await import('../models/user.model')).default;
    const userWithPassword = await User.findById(userId).select('+password');

    if (!userWithPassword) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'USER_NOT_FOUND',
          message: 'User not found',
        },
      };
      res.status(404).json(response);
      return;
    }

    // Verify current password
    const isPasswordValid = await userWithPassword.comparePassword(currentPassword);
    if (!isPasswordValid) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'INVALID_PASSWORD',
          message: 'Current password is incorrect',
        },
      };
      res.status(401).json(response);
      return;
    }

    // Update password
    userWithPassword.password = newPassword;
    await userWithPassword.save();
    // Every device has to log in again, this one included
    await authService.revokeAllSessions(userId);
    clearRefreshCookie(res);

    const response: ApiResponse = {
      success: true,
      message: 'Password changed successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};
