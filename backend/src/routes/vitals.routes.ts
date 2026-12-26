import express, { Router, Request, Response, NextFunction } from 'express';
import { rateLimit } from 'express-rate-limit';
import { recordVitalController, getVitalsController } from '../controllers/vitals.controller';
import { authenticateToken, authorizeRoles } from '../middleware/auth.middleware';
import { createRateLimitStore } from '../middleware/rateLimiter';
import { validateRequest } from '../middleware/validateRequest';
import { vitalsSchema } from '../middleware/vitals.validation';
import { UserRole } from '../types';
import { AppError, ValidationError } from '../utils/errorHandler';

const router = Router();

const MAX_BODY_BYTES = 8 * 1024;

/**
 * Rate limiter for anonymous reports: a page view sends about five
 */
const vitalsLimiter = rateLimit({
  store: createRateLimitStore('vitals'),
  windowMs: 60 * 1000, // 1 minute
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: {
      code: 'VITALS_LIMIT_EXCEEDED',
      message: 'Too many vitals reports. Please try again later.',
    },
  },
});

/**
 * Reject oversized reports. JSON bodies have already been parsed by the global
 * parser, whose limit is far higher than a report needs, so the declared length
 * is what counts: chunked and compressed bodies, which would hide their real
 * size, are refused. Browsers send neither for a report.
 */
const limitBodySize = (req: Request, _res: Response, next: NextFunction): void => {
  if (req.headers['transfer-encoding']) {
    next(new AppError('Content-Length is required', 411));
    return;
  }
  if (req.headers['content-encoding']) {
    next(new AppError('Compressed vitals reports are not supported', 415));
    return;
  }
  if (Number(req.headers['content-length'] ?? 0) > MAX_BODY_BYTES) {
    next(new AppError('Vitals report is too large', 413));
    return;
  }
  next();
};

/**
 * navigator.sendBeacon() sends strings as text/plain, which the global JSON
 * parser ignores
 */
const parseBeaconBody = (req: Request, _res: Response, next: NextFunction): void => {
  if (typeof req.body === 'string') {
    try {
      req.body = JSON.parse(req.body);
    } catch {
      next(new ValidationError('Request body must be valid JSON'));
      return;
    }
  }
  next();
};

/**
 * navigator.sendBeacon() is a no-cors request from the frontend's origin. With
 * the default same-origin resource policy the browser blocks the (empty)
 * response and logs an error for every report, so this one response opts out.
 */
const allowCrossOriginBeacon = (_req: Request, res: Response, next: NextFunction): void => {
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
};

/**
 * @route   POST /api/vitals
 * @desc    Record a Web Vitals measurement sent by the frontend
 * @access  Public (rate limited)
 * @body    name, value, rating, delta, id, navigationType, page, userAgent, timestamp
 */
router.post(
  '/',
  allowCrossOriginBeacon,
  vitalsLimiter,
  limitBodySize,
  express.text({ type: 'text/plain', limit: MAX_BODY_BYTES }),
  parseBeaconBody,
  validateRequest({ body: vitalsSchema }),
  recordVitalController
);

/**
 * @route   GET /api/vitals
 * @desc    Get aggregated Web Vitals
 * @access  Private (Admin only)
 */
router.get('/', authenticateToken, authorizeRoles(UserRole.ADMIN), getVitalsController);

export default router;
