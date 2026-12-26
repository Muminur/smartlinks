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
  exportDomainAnalyticsCSVController,
  exportDomainAnalyticsJSONController,
  offerTransferController,
  cancelTransferOfferController,
  getIncomingTransfersController,
  acceptTransferController,
  declineTransferController,
  checkDomainExpirationController,
  getExpiringDomainsController,
} from '../controllers/domain.controller';
import { authenticateToken, AuthRequest } from '../middleware/auth.middleware';
import { createRateLimitStore } from '../middleware/rateLimiter';
import { userAnalyticsExportLimiter } from '../middleware/userAnalytics.validation';
import { rateLimit } from 'express-rate-limit';
import { NextFunction, Response, Request } from 'express';
import { DOMAIN_ERROR, TRANSFER_ADMIN_ONLY } from '../services/domain.service';
import { UserRole } from '../types';
import { ForbiddenError } from '../utils/errorHandler';

const router = Router();

/**
 * Rate limiter for domain verification
 * Prevent abuse by limiting verification attempts
 */
const verifyDomainLimiter = rateLimit({
  store: createRateLimitStore('domain-verify'),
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
  store: createRateLimitStore('domain-check'),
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

/**
 * Switching SSL on makes the server read the domain's certificate, so it counts as one
 * of the checks that contact the domain. Other updates are not limited here.
 */
const limitCertificateCheck = (req: Request, res: Response, next: NextFunction): void => {
  if (req.body?.sslEnabled === true) {
    void domainCheckLimiter(req, res, next);
    return;
  }
  next();
};

/** Early refusal with a helpful message; the service checks the role again in the database */
const requireAdminForTransfer = (req: Request, _res: Response, next: NextFunction): void => {
  if ((req as AuthRequest).user?.role === UserRole.ADMIN) {
    next();
    return;
  }
  const refusal = new ForbiddenError(TRANSFER_ADMIN_ONLY);
  refusal.code = DOMAIN_ERROR.ADMIN_TRANSFER_ONLY;
  next(refusal);
};

/**
 * Rate limiter for transfer offers and their answers, per user. Must be used after
 * authenticateToken.
 */
const transferLimiter = rateLimit({
  store: createRateLimitStore('domain-transfer'),
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 30,
  keyGenerator: (req: Request) => `user:${(req as AuthRequest).user?.id}`,
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'DOMAIN_TRANSFER_LIMIT_EXCEEDED',
        message: 'Too many transfer requests. Please wait before trying again.',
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
 * @access  Private (as many domains as the plan allows)
 * @body    domain, verificationMethod (dns, http, meta)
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
 * @route   GET /api/domains/transfers/incoming
 * @desc    The open transfer offers made to the caller's email address
 * @access  Private
 */
router.get('/transfers/incoming', authenticateToken, getIncomingTransfersController);

/**
 * @route   POST /api/domains/transfers/:id/accept
 * @desc    Accept an offer: the domain and its links become the caller's
 * @access  Private (the account the offer was made to)
 * @params  id - Domain ID
 */
router.post('/transfers/:id/accept', authenticateToken, transferLimiter, acceptTransferController);

/**
 * @route   POST /api/domains/transfers/:id/decline
 * @desc    Decline an offer
 * @access  Private (the account the offer was made to)
 * @params  id - Domain ID
 */
router.post('/transfers/:id/decline', authenticateToken, transferLimiter, declineTransferController);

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
 * @note    SSL is switched on only if the certificate that answers for the domain is
 *          valid for it at that moment (400 CERTIFICATE_NOT_VALID otherwise)
 */
router.put('/:id', authenticateToken, limitCertificateCheck, updateDomainController);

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
 * @desc    Check the certificate that answers for the domain: within its dates, listing
 *          the hostname, from a trusted authority. SSL is on afterwards exactly when
 *          all three hold.
 * @access  Private
 * @params  id - Domain ID
 */
router.post('/:id/ssl/validate', authenticateToken, domainCheckLimiter, validateSSLController);

/**
 * @route   GET /api/domains/:id/ssl/info
 * @desc    Get the details of the certificate that answers for the domain, and whether
 *          it is valid for it
 * @access  Private
 * @params  id - Domain ID
 */
router.get('/:id/ssl/info', authenticateToken, domainCheckLimiter, getSSLInfoController);

/**
 * @route   GET /api/domains/:id/ssl/expiration
 * @desc    When the certificate on record expires (no statement about its validity)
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
 * @route   POST /api/domains/:id/transfer-offer
 * @desc    Offer a verified domain to the account with an email address
 * @access  Private (owner)
 * @params  id - Domain ID
 * @body    email - Address of the receiving account
 */
router.post('/:id/transfer-offer', authenticateToken, transferLimiter, offerTransferController);

/**
 * @route   DELETE /api/domains/:id/transfer-offer
 * @desc    Withdraw the open transfer offer
 * @access  Private (owner)
 * @params  id - Domain ID
 */
router.delete('/:id/transfer-offer', authenticateToken, cancelTransferOfferController);

/**
 * @route   GET /api/domains/:id/analytics
 * @desc    Get analytics data for domain
 * @access  Private (owner)
 * @params  id - Domain ID
 * @query   startDate, endDate (optional)
 * @note    Starts no earlier than the history of the owner's plan. The answer says so in
 *          `retention`, next to `data`, and in the X-Analytics-Retention header.
 */
router.get('/:id/analytics', authenticateToken, getDomainAnalyticsController);

/**
 * @route   GET /api/domains/:id/analytics/export/{csv,json}
 * @desc    Download the clicks on the domain's links, at most 50000 per file
 * @access  Private (owner)
 * @params  id - Domain ID
 * @query   startDate, endDate (optional)
 * @note    Shares the per-user limit of the other analytics exports. Starts no earlier
 *          than the history of the owner's plan, see the X-Analytics-Retention header.
 */
router.get(
  '/:id/analytics/export/csv',
  authenticateToken,
  userAnalyticsExportLimiter,
  exportDomainAnalyticsCSVController
);
router.get(
  '/:id/analytics/export/json',
  authenticateToken,
  userAnalyticsExportLimiter,
  exportDomainAnalyticsJSONController
);

/**
 * @route   GET /api/domains/:id/expiration
 * @desc    Whether the certificate on record expires soon or has expired
 * @access  Private
 * @params  id - Domain ID
 */
router.get('/:id/expiration', authenticateToken, checkDomainExpirationController);

export default router;
