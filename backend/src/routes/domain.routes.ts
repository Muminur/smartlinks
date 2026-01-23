import { Router } from 'express';
import {
  addDomainController,
  getDomainsController,
  getDomainByIdController,
  updateDomainController,
  deleteDomainController,
  verifyDomainController,
  getDomainVerificationStatusController,
} from '../controllers/domain.controller';
import { authenticateToken } from '../middleware/auth.middleware';
import rateLimit from 'express-rate-limit';
import { Response, Request } from 'express';

const router = Router();

/**
 * Rate limiter for domain verification
 * Prevent abuse by limiting verification attempts
 */
const verifyDomainLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // Limit each user to 10 verification attempts per 15 minutes
  message: {
    success: false,
    error: {
      code: 'DOMAIN_VERIFY_LIMIT_EXCEEDED',
      message:
        'Too many verification attempts. Please wait before trying again. DNS changes can take up to 48 hours to propagate.',
    },
  },
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'DOMAIN_VERIFY_LIMIT_EXCEEDED',
        message:
          'Too many verification attempts. Please wait before trying again. DNS changes can take up to 48 hours to propagate.',
      },
    });
  },
});

/**
 * All domain routes require authentication
 */

/**
 * @route   POST /api/domains
 * @desc    Add a new custom domain
 * @access  Private (Business/Enterprise plans only)
 * @body    domain, verificationMethod (dns, http, email)
 */
router.post('/', authenticateToken, addDomainController);

/**
 * @route   GET /api/domains
 * @desc    Get all domains for authenticated user with filters and pagination
 * @access  Private
 * @query   page, limit, sortBy, order, isVerified, isActive
 */
router.get('/', authenticateToken, getDomainsController);

/**
 * @route   GET /api/domains/:id
 * @desc    Get single domain by ID
 * @access  Private
 * @params  id - Domain ID
 */
router.get('/:id', authenticateToken, getDomainByIdController);

/**
 * @route   PUT /api/domains/:id
 * @desc    Update domain settings
 * @access  Private
 * @params  id - Domain ID
 * @body    sslEnabled, isActive (cannot update domain name, userId, verificationToken, isVerified)
 */
router.put('/:id', authenticateToken, updateDomainController);

/**
 * @route   DELETE /api/domains/:id
 * @desc    Delete domain
 * @access  Private
 * @params  id - Domain ID
 */
router.delete('/:id', authenticateToken, deleteDomainController);

/**
 * @route   POST /api/domains/:id/verify
 * @desc    Verify domain DNS records
 * @access  Private
 * @params  id - Domain ID
 * @note    Rate limited to prevent abuse (10 req/15min)
 */
router.post('/:id/verify', authenticateToken, verifyDomainLimiter, verifyDomainController);

/**
 * @route   GET /api/domains/:id/status
 * @desc    Get domain verification status (check DNS records)
 * @access  Private
 * @params  id - Domain ID
 */
router.get('/:id/status', authenticateToken, getDomainVerificationStatusController);

export default router;
