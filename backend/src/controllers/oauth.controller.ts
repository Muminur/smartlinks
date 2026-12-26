import { randomBytes, timingSafeEqual } from 'crypto';
import { CookieOptions, Request, Response, NextFunction } from 'express';
import { oauthService } from '../services/oauth.service';
import { ApiResponse } from '../types';
import { setRefreshCookie } from './auth.controller';
import { logFailure } from '../middleware/errorMiddleware';
import { AppError, UnauthorizedError } from '../utils/errorHandler';
import { config } from '../config/env';

const STATE_COOKIE = 'oauth_state';
const STATE_MAX_AGE = 10 * 60 * 1000; // 10 minutes to complete the login

// "lax" still sends the cookie on the top-level redirect back from the provider
const getStateCookieOptions = (): CookieOptions => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/api/auth',
});

/** Create an OAuth state and bind it to this browser */
const issueState = (res: Response): string => {
  const state = randomBytes(32).toString('base64url');
  res.cookie(STATE_COOKIE, state, { ...getStateCookieOptions(), maxAge: STATE_MAX_AGE });
  return state;
};

/** Whether this browser started the login the provider is answering. Single use. */
const consumeState = (req: Request, res: Response): boolean => {
  const expected: unknown = req.cookies?.[STATE_COOKIE];
  const actual = req.query.state;
  res.clearCookie(STATE_COOKIE, getStateCookieOptions());

  if (typeof expected !== 'string' || typeof actual !== 'string' || !expected) {
    return false;
  }
  const expectedBytes = Buffer.from(expected);
  const actualBytes = Buffer.from(actual);
  return expectedBytes.length === actualBytes.length && timingSafeEqual(expectedBytes, actualBytes);
};

/**
 * Finish on the frontend's callback page. No token goes into the URL: the page
 * gets its access token from POST /api/auth/refresh-token, using the cookie.
 */
const redirectToFrontend = (res: Response, query: string): void => {
  res.redirect(`${config.FRONTEND_URL}/auth/callback?${query}`);
};

/** Error codes that are passed on to the frontend, in lower case */
const SIGN_IN_ERROR_CODES = [
  'OAUTH_DENIED',
  'NO_CODE',
  'INVALID_STATE',
  'EMAIL_NOT_VERIFIED',
  'ACCOUNT_BANNED',
  'REGISTRATION_CLOSED',
];

const signInError = (code: string, message: string): UnauthorizedError => {
  const error = new UnauthorizedError(message);
  error.code = code;
  return error;
};

const getErrorCode = (error: unknown): string => {
  const code = error instanceof AppError ? error.code : undefined;
  return code && SIGN_IN_ERROR_CODES.includes(code) ? code.toLowerCase() : 'oauth_failed';
};

/**
 * Redirect to Google OAuth
 * GET /api/auth/google
 */
export const googleAuthController = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authUrl = oauthService.getGoogleAuthUrl(issueState(res));
    res.redirect(authUrl);
  } catch (error) {
    next(error);
  }
};

/**
 * Handle Google OAuth callback
 * GET /api/auth/google/callback
 */
export const googleCallbackController = async (
  req: Request,
  res: Response,
  _next: NextFunction
): Promise<void> => {
  try {
    const { code, error: oauthError } = req.query;

    if (oauthError) {
      throw signInError('OAUTH_DENIED', `Google reported: ${String(oauthError)}`);
    }

    if (!code || typeof code !== 'string') {
      throw signInError('NO_CODE', 'Callback without an authorization code');
    }

    if (!consumeState(req, res)) {
      const forged = signInError('INVALID_STATE', 'Google callback with a missing or wrong state');
      forged.logContext = { event: 'oauth_state_mismatch' };
      throw forged;
    }

    const { tokens } = await oauthService.handleGoogleCallback(code);

    setRefreshCookie(res, tokens.refreshToken);
    redirectToFrontend(res, 'status=success');
  } catch (error) {
    logFailure(error, req);
    redirectToFrontend(res, `error=${getErrorCode(error)}`);
  }
};

/**
 * Redirect to GitHub OAuth
 * GET /api/auth/github
 */
export const githubAuthController = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authUrl = oauthService.getGitHubAuthUrl(issueState(res));
    res.redirect(authUrl);
  } catch (error) {
    next(error);
  }
};

/**
 * Handle GitHub OAuth callback
 * GET /api/auth/github/callback
 */
export const githubCallbackController = async (
  req: Request,
  res: Response,
  _next: NextFunction
): Promise<void> => {
  try {
    const { code, error: oauthError } = req.query;

    if (oauthError) {
      throw signInError('OAUTH_DENIED', `GitHub reported: ${String(oauthError)}`);
    }

    if (!code || typeof code !== 'string') {
      throw signInError('NO_CODE', 'Callback without an authorization code');
    }

    if (!consumeState(req, res)) {
      const forged = signInError('INVALID_STATE', 'GitHub callback with a missing or wrong state');
      forged.logContext = { event: 'oauth_state_mismatch' };
      throw forged;
    }

    const { tokens } = await oauthService.handleGitHubCallback(code);

    setRefreshCookie(res, tokens.refreshToken);
    redirectToFrontend(res, 'status=success');
  } catch (error) {
    logFailure(error, req);
    redirectToFrontend(res, `error=${getErrorCode(error)}`);
  }
};

/**
 * Get OAuth URLs for frontend
 * GET /api/auth/oauth/urls
 */
export const getOAuthUrlsController = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const state = issueState(res);
    const response: ApiResponse = {
      success: true,
      data: {
        google: oauthService.getGoogleAuthUrl(state),
        github: oauthService.getGitHubAuthUrl(state),
      },
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};
