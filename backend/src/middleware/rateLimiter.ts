import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { Request, Response } from 'express';
import { authService } from '../services/auth.service';
import { logger } from '../utils/logger';
import type { AuthRequest } from './auth.middleware';

/**
 * Response headers of the limiters, which a browser hides from another origin
 * unless CORS exposes them. Retry-After comes with every 429. Limiters with
 * `standardHeaders` send the RateLimit-* set, the others the X-RateLimit-* one.
 */
export const RATE_LIMIT_HEADERS = [
  'Retry-After',
  'RateLimit-Policy',
  'RateLimit-Limit',
  'RateLimit-Remaining',
  'RateLimit-Reset',
  'X-RateLimit-Limit',
  'X-RateLimit-Remaining',
  'X-RateLimit-Reset',
];

/** Requests per window and IP address, for everyone without a valid access token */
const ANONYMOUS_API_LIMIT = 1000;
/** Requests per window and user: the dashboard makes many calls */
const USER_API_LIMIT = 10000;

/** ID from a valid access token. Any other Authorization header proves nothing. */
const getVerifiedUserId = (req: Request): string | null => {
  const [scheme, token] = (req.headers.authorization ?? '').split(' ');
  if (scheme !== 'Bearer' || !token) {
    return null;
  }
  try {
    return authService.verifyAccessToken(token).id;
  } catch {
    return null;
  }
};

// General API rate limiter - a large bucket per authenticated user, one per IP for the rest
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: (req: Request) => (getVerifiedUserId(req) ? USER_API_LIMIT : ANONYMOUS_API_LIMIT),
  keyGenerator: (req: Request) => {
    const userId = getVerifiedUserId(req);
    return userId ? `user:${userId}` : ipKeyGenerator(req.ip ?? '');
  },
  message: {
    success: false,
    error: {
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many requests from this IP, please try again later.',
    },
  },
  standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'RATE_LIMIT_EXCEEDED',
        message: 'Too many requests from this IP, please try again later.',
      },
    });
  },
});

// Strict rate limiter for authentication endpoints
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20, // Limit each IP to 20 failed login/register requests per windowMs
  skipSuccessfulRequests: true, // Only count failed attempts - successful logins don't count
  message: {
    success: false,
    error: {
      code: 'AUTH_RATE_LIMIT_EXCEEDED',
      message: 'Too many authentication attempts, please try again later.',
    },
  },
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'AUTH_RATE_LIMIT_EXCEEDED',
        message: 'Too many authentication attempts, please try again later.',
      },
    });
  },
});

// Link creation rate limiter (general for all users)
// Note: This is a basic IP-based rate limiter
// For more advanced plan-based rate limiting, implement custom middleware
// that checks user's plan from the database and applies different limits
export const createLinkLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 100, // Limit each IP to 100 link creations per hour (generous for authenticated users)
  skipSuccessfulRequests: false,
  message: {
    success: false,
    error: {
      code: 'LINK_CREATION_LIMIT_EXCEEDED',
      message: 'Link creation limit exceeded. Please try again later.',
    },
  },
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'LINK_CREATION_LIMIT_EXCEEDED',
        message: 'Link creation limit exceeded. Please try again later.',
      },
    });
  },
});

/**
 * Rate limiter specifically for guest/non-authenticated users
 * More restrictive than authenticated users
 */
export const createLinkLimiterForGuests = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10, // Limit guest users to 10 link creations per hour
  skipSuccessfulRequests: false,
  message: {
    success: false,
    error: {
      code: 'GUEST_LINK_LIMIT_EXCEEDED',
      message: 'Guest users can only create 10 links per hour. Sign up for unlimited access.',
    },
  },
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'GUEST_LINK_LIMIT_EXCEEDED',
        message: 'Guest users can only create 10 links per hour. Sign up for unlimited access.',
      },
    });
  },
});

/**
 * Rate limiter specifically for authenticated users
 * Very high limits to avoid blocking legitimate users
 */
export const createLinkLimiterForAuthUsers = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 1000, // Limit authenticated users to 1000 link creations per hour (virtually unlimited)
  skipSuccessfulRequests: false,
  message: {
    success: false,
    error: {
      code: 'AUTH_USER_LINK_LIMIT_EXCEEDED',
      message: 'You have reached the maximum link creation limit. Please contact support if you need higher limits.',
    },
  },
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'AUTH_USER_LINK_LIMIT_EXCEEDED',
        message: 'You have reached the maximum link creation limit. Please contact support if you need higher limits.',
      },
    });
  },
});

/**
 * Plan-based rate limiters
 * These can be applied based on user's subscription plan
 *
 * Usage example:
 * router.post('/shorten', authenticateToken, getPlanBasedLimiter, shortenUrlController);
 */

// Free plan: 10 links per hour
export const freePlanLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: {
    success: false,
    error: {
      code: 'FREE_PLAN_LIMIT_EXCEEDED',
      message: 'Free plan limit: 10 links per hour. Upgrade to Pro for more.',
    },
  },
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'FREE_PLAN_LIMIT_EXCEEDED',
        message: 'Free plan limit: 10 links per hour. Upgrade to Pro for more.',
      },
    });
  },
});

// Pro plan: 100 links per hour
export const proPlanLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 100,
  message: {
    success: false,
    error: {
      code: 'PRO_PLAN_LIMIT_EXCEEDED',
      message: 'Pro plan limit: 100 links per hour. Upgrade to Business for more.',
    },
  },
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'PRO_PLAN_LIMIT_EXCEEDED',
        message: 'Pro plan limit: 100 links per hour. Upgrade to Business for more.',
      },
    });
  },
});

// Business plan: 500 links per hour
export const businessPlanLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 500,
  message: {
    success: false,
    error: {
      code: 'BUSINESS_PLAN_LIMIT_EXCEEDED',
      message: 'Business plan limit: 500 links per hour.',
    },
  },
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'BUSINESS_PLAN_LIMIT_EXCEEDED',
        message: 'Business plan limit: 500 links per hour.',
      },
    });
  },
});

// Enterprise plan: No rate limit (very high limit)
export const enterprisePlanLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10000, // Effectively unlimited
  skipSuccessfulRequests: false,
});

// No-op limiter for authenticated users (effectively no limit)
export const noOpLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 100000, // Extremely high limit that will never be reached
  skip: () => true, // Skip all requests
});

const tooManyRequests = (code: string, message: string) => (_req: Request, res: Response): void => {
  res.status(429).json({ success: false, error: { code, message } });
};

/**
 * Limits for the endpoints that send an email to an address given by anyone:
 * one per IP, and one per target so that many IPs cannot flood one mailbox.
 * They count every request, since these endpoints always report success.
 */
export const emailRequestIpLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10,
  handler: tooManyRequests('EMAIL_LIMIT_EXCEEDED', 'Too many email requests, please try again later.'),
});

/** Must be used after the request body has been validated */
export const emailRequestTargetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 3,
  keyGenerator: (req: Request) => `email:${String(req.body?.email).trim().toLowerCase()}`,
  handler: tooManyRequests('EMAIL_LIMIT_EXCEEDED', 'Too many email requests, please try again later.'),
});

/** Stops guessing of the current password. Must be used after authenticateToken. */
export const changePasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5,
  keyGenerator: (req: Request) => `user:${(req as AuthRequest).user?.id}`,
  handler: tooManyRequests(
    'PASSWORD_CHANGE_LIMIT_EXCEEDED',
    'Too many password change attempts, please try again later.'
  ),
});

/**
 * Value of Express's "trust proxy" setting from TRUST_PROXY: a number of hops,
 * true/false, or a comma-separated list of proxy addresses and subnets. It must
 * match the deployment, because the IP-based limits rely on the resulting address.
 */
export const parseTrustProxy = (value?: string): number | boolean | string[] => {
  const setting = value?.trim() ?? '';
  if (setting === '') return 1;
  if (/^\d+$/.test(setting)) return Number(setting);
  if (/^(true|false)$/i.test(setting)) return setting.toLowerCase() === 'true';
  return setting.split(',').map((entry) => entry.trim()).filter(Boolean);
};

/**
 * Allowed origins from a comma-separated list. A wildcard is dropped: it cannot
 * be combined with credentials, which this API needs for its refresh cookie.
 */
export const parseCorsOrigins = (value: string): string[] => {
  const origins = value
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (origins.includes('*')) {
    logger.warn('Ignoring "*" in the CORS origins: list the allowed origins in CORS_ORIGIN');
  }
  return origins.filter((origin) => origin !== '*');
};
