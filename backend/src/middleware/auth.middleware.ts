import { Request, Response, NextFunction } from 'express';
import { authService, AUTH_CACHE_PREFIX } from '../services/auth.service';
import {
  UnauthorizedError,
  ForbiddenError,
  AccountBannedError,
  NotFoundError,
} from '../utils/errorHandler';
import { UserRole } from '../types';
import { logger } from '../utils/logger';
import { CacheService } from '../services/cache.service';

/**
 * Extended Request interface with user property
 */
export interface AuthRequest extends Request {
  user?: {
    id: string;
    email: string;
    role: string;
  };
}

/**
 * How long a user lookup may be reused. This is the longest a ban, deletion, role
 * change or ended session can go unnoticed when nobody evicts the entry.
 */
const AUTH_CACHE_TTL_SECONDS = 60;

interface CachedUser {
  id: string;
  email: string;
  role: string;
  /** IDs of the user's sessions at the time of the lookup */
  sessions?: string[];
}

/**
 * Look up the user of a verified token, from the cache if possible. Refuses
 * banned and deleted users, and tokens whose session has ended.
 *
 * Every token this server hands out names its session (`sid`).
 */
const loadUser = async (decoded: {
  id: string;
  sid?: string;
}): Promise<NonNullable<AuthRequest['user']>> => {
  const { id, sid } = decoded;
  const cacheKey = `${AUTH_CACHE_PREFIX}${id}`;
  const cached = await CacheService.get<CachedUser>(cacheKey);

  // A session missing from the cached list may be newer than the list
  if (cached && cached.id === id && (!sid || cached.sessions?.includes(sid))) {
    return { id: cached.id, email: cached.email, role: cached.role };
  }

  const fullUser = await authService.getUserById(id).catch((error: unknown) => {
    // A deleted account: clients only sign out on 401, and 404 would tell it existed
    throw error instanceof NotFoundError ? new UnauthorizedError('Invalid token') : error;
  });
  if (fullUser.isBanned) {
    throw new AccountBannedError();
  }

  const sessions = (fullUser.sessions ?? []).map((session) => session.sid);
  if (sid && !sessions.includes(sid)) {
    throw new UnauthorizedError('Session has ended');
  }

  const user = { id: fullUser.id, email: fullUser.email, role: fullUser.role };
  await CacheService.set(cacheKey, { ...user, sessions }, AUTH_CACHE_TTL_SECONDS);
  return user;
};

/**
 * Middleware to authenticate user via JWT token
 * Expects token in Authorization header as "Bearer <token>"
 *
 * The token is verified on every request. Only the user lookup is cached, under
 * the ID from the verified token, for AUTH_CACHE_TTL_SECONDS.
 */
export const authenticateToken = async (
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    // Get token from header
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedError('No token provided');
    }

    // Extract token
    const token = authHeader.split(' ')[1];

    if (!token) {
      throw new UnauthorizedError('Invalid token format');
    }

    // Signature and expiry come first: nothing is trusted before this line
    const decoded = authService.verifyAccessToken(token);
    (req as AuthRequest).user = await loadUser(decoded);

    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Middleware to authorize user based on roles
 * Must be used after authenticateToken middleware
 *
 * @param roles - Array of allowed roles
 * @returns Middleware function
 *
 * @example
 * router.get('/admin', authenticateToken, authorizeRoles(UserRole.ADMIN), handler);
 */
export const authorizeRoles = (...roles: UserRole[]) => {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      const user = (req as AuthRequest).user;

      if (!user) {
        throw new UnauthorizedError('User not authenticated');
      }

      if (!roles.includes(user.role as UserRole)) {
        throw new ForbiddenError(
          `Access denied. Required roles: ${roles.join(', ')}`
        );
      }

      next();
    } catch (error) {
      next(error);
    }
  };
};

/**
 * Middleware to check if user's email is verified
 * Must be used after authenticateToken middleware
 * Optional - only enforces if configured
 */
export const requireEmailVerification = async (
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const user = authReq.user;

    if (!user) {
      throw new UnauthorizedError('User not authenticated');
    }

    // Get full user details to check email verification
    const fullUser = await authService.getUserById(user.id);

    if (!fullUser.emailVerified) {
      throw new ForbiddenError(
        'Email verification required. Please verify your email to access this resource.'
      );
    }

    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Optional authentication middleware
 * Attaches user to request if token is valid, but doesn't fail if no token
 * Useful for routes that work differently for authenticated vs. non-authenticated users
 */
export const optionalAuth = async (
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authHeader = req.headers.authorization;

    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.split(' ')[1];

      if (token) {
        try {
          const decoded = authService.verifyAccessToken(token);
          (req as AuthRequest).user = decoded.sid
            ? await loadUser(decoded)
            : { id: decoded.id, email: decoded.email, role: decoded.role };
        } catch {
          // Invalid token, but continue without authentication
          logger.debug('Optional auth failed, continuing without user');
        }
      }
    }

    next();
  } catch {
    // If anything goes wrong, just continue without authentication
    next();
  }
};

/**
 * Middleware to check if user is the owner of a resource or an admin
 * Must be used after authenticateToken middleware
 *
 * @param getUserIdFromRequest - Function to extract the resource owner's ID from request
 * @returns Middleware function
 */
export const requireOwnershipOrAdmin = (
  getUserIdFromRequest: (req: Request) => string
) => {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const authReq = req as AuthRequest;
      const user = authReq.user;

      if (!user) {
        throw new UnauthorizedError('User not authenticated');
      }

      const resourceOwnerId = getUserIdFromRequest(req);

      // Allow if user is the owner or an admin
      if (user.id !== resourceOwnerId && user.role !== UserRole.ADMIN) {
        throw new ForbiddenError('You do not have permission to access this resource');
      }

      next();
    } catch (error) {
      next(error);
    }
  };
};

/**
 * Middleware to attach user ID from token to request
 * Similar to authenticateToken, but a token without a session ID is accepted
 * without looking up the user: the next handler has to do that
 */
export const extractUserId = async (
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedError('No token provided');
    }

    const token = authHeader.split(' ')[1];

    if (!token) {
      throw new UnauthorizedError('Invalid token format');
    }

    const decoded = authService.verifyAccessToken(token);

    // A token that names its session is only good while that session lasts
    (req as AuthRequest).user = decoded.sid
      ? await loadUser(decoded)
      : { id: decoded.id, email: decoded.email, role: decoded.role };

    next();
  } catch (error) {
    next(error);
  }
};
