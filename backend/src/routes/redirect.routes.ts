import express, { NextFunction, Request, Response } from 'express';
import {
  redirectController,
  linkPreviewController,
  getRedirectStats,
  serveBotPage,
  prefersHtml,
  sendLinkError,
  sendStatusPage,
} from '../controllers/redirect.controller';
import { detectBot, handleBot, isTrustedBot } from '../middleware/botDetection.middleware';
import { authenticateToken, authorizeRoles } from '../middleware/auth.middleware';
import { logFailure } from '../middleware/errorMiddleware';
import { createRateLimitStore } from '../middleware/rateLimiter';
import { UserRole } from '../types';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { hashIp } from '../utils/analytics.utils';
import { getStringParam } from '../utils/requestParams';

const router = express.Router();

/**
 * Rate limiter for redirect endpoints
 * More lenient than auth endpoints since redirects are the core feature
 * Prevents abuse while allowing legitimate high-traffic links
 */
const redirectLimiter = rateLimit({
  store: createRateLimitStore('redirect'),
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 100, // Max 100 requests per minute per IP
  standardHeaders: true,
  legacyHeaders: false,
  // Skip rate limiting for trusted bots
  skip: (req) => {
    const userAgent = req.headers['user-agent'] || '';
    return isTrustedBot(userAgent);
  },
  // Retry-After and the RateLimit-* headers are set by the time this runs
  handler: (req, res) => {
    sendLinkError(req, res, 429, {
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many requests. Please try again later.',
    });
  },
});

const PASSWORD_ATTEMPT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

/**
 * Limits wrong passwords per link and visitor, sent by form or as ?pwd=.
 * It only marks the request: the controller answers, because a link that is
 * expired or disabled must say so first.
 */
const passwordAttemptLimiter = rateLimit({
  store: createRateLimitStore('link-password'),
  windowMs: PASSWORD_ATTEMPT_WINDOW_MS,
  max: 10,
  standardHeaders: false,
  legacyHeaders: false,
  skip: (req) => req.method !== 'POST' && !req.query.pwd,
  // Slugs are looked up trimmed and in lower case: spelling must not give more attempts
  keyGenerator: (req: Request) =>
    `${(getStringParam(req, 'slug') ?? '').trim().toLowerCase()}:${hashIp(ipKeyGenerator(req.ip ?? ''))}`,
  // Only a wrong password is answered with 401
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.statusCode !== 401,
  handler: (_req, res, next) => {
    res.locals.passwordRetryAfter = PASSWORD_ATTEMPT_WINDOW_MS / 1000;
    next();
  },
});

/**
 * Rate limiter for preview endpoint (less strict)
 */
const previewLimiter = rateLimit({
  store: createRateLimitStore('link-preview'),
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 50, // Max 50 requests per minute per IP
  message: {
    success: false,
    error: {
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many preview requests. Please try again later.',
    },
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Link preview endpoint - Get link metadata without redirecting
 * GET /api/links/preview/:slug
 *
 * Use cases:
 * - QR code generation
 * - Link preview cards
 * - Analytics dashboard
 * - Link validation
 */
router.get('/api/links/preview/:slug', previewLimiter, linkPreviewController);

/**
 * Redirect statistics endpoint (admin/monitoring)
 * GET /api/redirect/stats
 *
 * Returns cache statistics and hot links
 * @access Admin
 */
router.get(
  '/api/redirect/stats',
  authenticateToken,
  authorizeRoles(UserRole.ADMIN),
  getRedirectStats
);

/**
 * Main redirect endpoint - The core feature
 * GET /:slug
 *
 * This is the primary redirect handler that:
 * 1. Checks Redis cache for sub-millisecond response
 * 2. Validates link accessibility
 * 3. Tracks analytics asynchronously
 * 4. Performs HTTP redirect
 *
 * Performance target: < 100ms latency (cache hit: 1-5ms)
 */
router.get(
  '/:slug',
  redirectLimiter,
  passwordAttemptLimiter,
  detectBot, // Detect if request is from a bot
  handleBot, // Handle bot-specific logic
  async (req, res) => {
    // Special handling for trusted bots (search engines, social media)
    const isBot = (req as unknown as Record<string, unknown>).isBot;
    const userAgent = req.headers['user-agent'] || '';

    if (isBot && isTrustedBot(userAgent)) {
      // Serve HTML page with Open Graph meta tags for crawlers
      return serveBotPage(req, res);
    }

    // Normal redirect for users and untrusted bots
    return redirectController(req, res);
  }
);

/**
 * Password form of a protected link
 * POST /:slug
 */
router.post(
  '/:slug',
  redirectLimiter,
  passwordAttemptLimiter,
  detectBot,
  handleBot,
  redirectController
);

/** The status of an error that the request caused, as far as there is a page for it */
const toPageStatus = (error: unknown): number => {
  const { statusCode, status } = (error ?? {}) as { statusCode?: unknown; status?: unknown };
  const code = typeof statusCode === 'number' ? statusCode : status;
  if (typeof code !== 'number' || code < 400 || code > 499) {
    return 500;
  }
  return code === 404 || code === 410 || code === 429 ? code : 400;
};

/**
 * Failures on the way to a link that the controller never saw, such as an address that
 * cannot be decoded or a middleware that threw. A browser gets a page. API clients, and
 * the API routes of this router, are left to the error middleware and its JSON.
 */
router.use((error: unknown, req: Request, res: Response, next: NextFunction): void => {
  const isLinkAddress = /^\/[^/]+\/?$/.test(req.path);
  if (res.headersSent || !isLinkAddress || !prefersHtml(req)) {
    next(error);
    return;
  }
  logFailure(error, req);
  sendStatusPage(res, toPageStatus(error));
});

export default router;
