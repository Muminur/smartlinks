import crypto from 'crypto';
import { Router, Request, Response, NextFunction } from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  getMetricsController,
  getDetailedMetricsController,
} from '../controllers/metrics.controller';
import { authenticateToken, authorizeRoles } from '../middleware/auth.middleware';
import { UserRole } from '../types';
import { createRateLimitStore } from '../middleware/rateLimiter';

const router = Router();

// The general API limiter skips every request that carries a Bearer header, so
// guessing METRICS_TOKEN needs a limit of its own
const metricsLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 60,
  store: createRateLimitStore('metrics'),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: {
      code: 'METRICS_LIMIT_EXCEEDED',
      message: 'Too many metrics requests. Please try again later.',
    },
  },
});

const requireAdmin = [authenticateToken, authorizeRoles(UserRole.ADMIN)];

const sha256 = (value: string): Buffer => crypto.createHash('sha256').update(value).digest();

/**
 * Check the monitoring token. Hashing gives both sides the same length, which
 * timingSafeEqual requires.
 */
const hasMetricsToken = (req: Request): boolean => {
  const expected = process.env.METRICS_TOKEN;
  const header = req.headers.authorization;

  if (!expected || !header?.startsWith('Bearer ')) {
    return false;
  }

  return crypto.timingSafeEqual(sha256(header.slice('Bearer '.length)), sha256(expected));
};

/**
 * Outside production the aggregates are open. In production they need either
 * METRICS_TOKEN or an administrator.
 */
const isOpenTo = (req: Request): boolean =>
  process.env.NODE_ENV !== 'production' || hasMetricsToken(req);

const requireMetricsAccess = requireAdmin.map(
  (guard) =>
    (req: Request, res: Response, next: NextFunction): void | Promise<void> =>
      isOpenTo(req) ? next() : guard(req, res, next)
);

router.use(metricsLimiter);

/**
 * @route   GET /api/metrics
 * @desc    Get aggregate performance metrics of this process
 * @access  Production: METRICS_TOKEN bearer token or admin. Otherwise public.
 */
router.get('/', ...requireMetricsAccess, getMetricsController);

/**
 * @route   GET /api/metrics/details
 * @desc    Get latencies by route pattern and database operation
 * @access  Private (Admin only)
 */
router.get('/details', ...requireAdmin, getDetailedMetricsController);

export default router;
