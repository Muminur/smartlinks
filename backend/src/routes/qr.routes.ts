import { Router, Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { generateQrController, getLinkQrController } from '../controllers/qr.controller';
import { authenticateToken, AuthRequest } from '../middleware/auth.middleware';
import { linkIdSchema } from '../middleware/link.validation';
import { generateQrSchema, linkQrQuerySchema } from '../middleware/qr.validation';
import { createRateLimitStore } from '../middleware/rateLimiter';
import { validateParams, validateQuery, validateRequest } from '../middleware/validateRequest';

const router = Router();

/**
 * Rate limiter per user: rendering is CPU-bound
 */
const qrLimiter = rateLimit({
  store: createRateLimitStore('qr'),
  windowMs: 60 * 1000, // 1 minute
  max: 60,
  keyGenerator: (req: Request) => String((req as AuthRequest).user?.id),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: {
      code: 'QR_LIMIT_EXCEEDED',
      message: 'Too many QR code requests. Please try again later.',
    },
  },
});

router.use(authenticateToken, qrLimiter);

/**
 * @route   POST /api/qr/generate
 * @desc    Generate a QR code for a URL
 * @access  Private (every plan)
 * @body    url, format (png, svg, base64), size, margin, errorCorrectionLevel
 */
router.post('/generate', validateRequest({ body: generateQrSchema }), generateQrController);

/**
 * @route   GET /api/qr/links/:id
 * @desc    Render the QR code of a link with custom options.
 *          GET /api/links/:id/qr returns the one stored with the link.
 * @access  Private (link owner, every plan)
 * @params  id - Link ID
 * @query   format (png, svg, base64), size, margin, errorCorrectionLevel
 */
router.get(
  '/links/:id',
  validateParams(linkIdSchema),
  validateQuery(linkQrQuerySchema),
  getLinkQrController
);

export default router;
