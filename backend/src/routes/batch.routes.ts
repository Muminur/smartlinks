import { Router, Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  batchStatusController,
  batchTagsController,
  batchDeleteController,
  batchImportController,
  batchExportController,
} from '../controllers/batch.controller';
import { authenticateToken, AuthRequest } from '../middleware/auth.middleware';
import {
  batchStatusSchema,
  batchTagsSchema,
  batchDeleteSchema,
  batchImportSchema,
  batchExportSchema,
} from '../middleware/batch.validation';
import { validateRequest } from '../middleware/validateRequest';
import { createRateLimitStore } from '../middleware/rateLimiter';

const router = Router();

const perUserLimiter = (name: string, max: number, code: string, message: string) =>
  rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max,
    store: createRateLimitStore(name),
    keyGenerator: (req: Request) => String((req as AuthRequest).user?.id),
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: { code, message } },
  });

/**
 * Rate limiter per user: every request can touch up to 100 links
 */
const batchLimiter = perUserLimiter(
  'batch',
  30,
  'BATCH_LIMIT_EXCEEDED',
  'Too many batch requests. Please try again later.'
);

/**
 * Imports count against the batch limit as well as this one
 */
const importLimiter = perUserLimiter(
  'batch-import',
  5,
  'IMPORT_LIMIT_EXCEEDED',
  'Too many imports. Please try again in a minute.'
);

/**
 * All batch routes require authentication and only affect the caller's own
 * links. Changes answer 200 with a result per link, even if some or all failed.
 */
router.use(authenticateToken, batchLimiter);

/**
 * @route   POST /api/batch/links/status
 * @desc    Activate or deactivate up to 100 links
 * @access  Private
 * @body    linkIds, isActive
 */
router.post('/links/status', validateRequest({ body: batchStatusSchema }), batchStatusController);

/**
 * @route   POST /api/batch/links/tags
 * @desc    Add tags to up to 100 links
 * @access  Private
 * @body    linkIds, tags
 */
router.post('/links/tags', validateRequest({ body: batchTagsSchema }), batchTagsController);

/**
 * @route   POST /api/batch/links/delete
 * @desc    Deactivate up to 100 links, or delete them permanently
 * @access  Private
 * @body    linkIds, hard
 */
router.post('/links/delete', validateRequest({ body: batchDeleteSchema }), batchDeleteController);

/**
 * @route   POST /api/batch/links/import
 * @desc    Create up to 100 links. Stops creating once the plan's quota is used up.
 * @access  Private
 * @body    links - Array of { originalUrl, customSlug, title, description, tags, expiresAt }
 */
router.post(
  '/links/import',
  importLimiter,
  validateRequest({ body: batchImportSchema }),
  batchImportController
);

/**
 * @route   GET /api/batch/links/export
 * @desc    Download links as a file, newest first, at most 25,000
 * @access  Private
 * @query   format (csv, json), linkIds and fields (comma-separated, default: all)
 */
router.get(
  '/links/export',
  validateRequest({ query: batchExportSchema }),
  batchExportController
);

export default router;
