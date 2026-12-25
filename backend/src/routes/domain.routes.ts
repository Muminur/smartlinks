import { Router } from 'express';
import {
  addDomainController,
  getDomainsController,
  getDomainByIdController,
  updateDomainController,
  deleteDomainController,
  verifyDomainController,
  getDomainVerificationStatusController,
  validateSSLController,
  getSSLInfoController,
  checkSSLExpirationController,
  checkDomainAvailabilityController,
  transferDomainController,
  getDomainAnalyticsController,
  checkDomainExpirationController,
  getExpiringDomainsController,
} from '../controllers/domain.controller';
import { authenticateToken, AuthRequest } from '../middleware/auth.middleware';
import { rateLimit } from 'express-rate-limit';
import { NextFunction, Response, Request } from 'express';
import { TRANSFER_ADMIN_ONLY } from '../services/domain.service';
import { UserRole } from '../types';
import { ForbiddenError } from '../utils/errorHandler';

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
 * Rate limiter for the checks that contact the user's domain (DNS, TLS). One bucket per
 * user for all of them. Must be used after authenticateToken.
 */
const domainCheckLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20, // Limit each user to 20 checks per 15 minutes
  keyGenerator: (req: Request) => `user:${(req as AuthRequest).user?.id}`,
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'DOMAIN_CHECK_LIMIT_EXCEEDED',
        message: 'Too many domain checks. Please wait before trying again.',
      },
    });
  },
});

/** Early refusal with a helpful message; the service checks the role again in the database */
const requireAdminForTransfer = (req: Request, _res: Response, next: NextFunction): void => {
  const isAdmin = (req as AuthRequest).user?.role === UserRole.ADMIN;
  next(isAdmin ? undefined : new ForbiddenError(TRANSFER_ADMIN_ONLY));
};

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

// Static paths must be declared before '/:id', which would otherwise swallow them

/**
 * @route   GET /api/domains/expiring
 * @desc    Get all domains expiring within specified days
 * @access  Private
 * @query   days - Number of days (default: 30)
 */
router.get('/expiring', authenticateToken, getExpiringDomainsController);

/**
 * @route   GET /api/domains/check/:domain
 * @desc    Check if domain is available
 * @access  Public (can be used before registration)
 * @params  domain - Domain name to check
 */
router.get('/check/:domain', checkDomainAvailabilityController);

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
router.get('/:id/status', authenticateToken, domainCheckLimiter, getDomainVerificationStatusController);

/**
 * @route   POST /api/domains/:id/ssl/validate
 * @desc    Validate SSL certificate for domain
 * @access  Private
 * @params  id - Domain ID
 */
router.post('/:id/ssl/validate', authenticateToken, domainCheckLimiter, validateSSLController);

/**
 * @route   GET /api/domains/:id/ssl/info
 * @desc    Get detailed SSL certificate information
 * @access  Private
 * @params  id - Domain ID
 */
router.get('/:id/ssl/info', authenticateToken, domainCheckLimiter, getSSLInfoController);

/**
 * @route   GET /api/domains/:id/ssl/expiration
 * @desc    Check SSL certificate expiration status
 * @access  Private
 * @params  id - Domain ID
 */
router.get('/:id/ssl/expiration', authenticateToken, checkSSLExpirationController);

/**
 * @route   POST /api/domains/:id/transfer
 * @desc    Transfer domain ownership to another user
 * @access  Admin
 * @params  id - Domain ID
 * @body    toUserId - Target user ID
 */
router.post('/:id/transfer', authenticateToken, requireAdminForTransfer, transferDomainController);

/**
 * @route   GET /api/domains/:id/analytics
 * @desc    Get analytics data for domain
 * @access  Private
 * @params  id - Domain ID
 * @query   startDate, endDate (optional)
 */
router.get('/:id/analytics', authenticateToken, getDomainAnalyticsController);

/**
 * @route   GET /api/domains/:id/expiration
 * @desc    Check domain SSL certificate expiration status
 * @access  Private
 * @params  id - Domain ID
 */
router.get('/:id/expiration', authenticateToken, checkDomainExpirationController);

export default router;
