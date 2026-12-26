import { Request, Response, NextFunction } from 'express';
import {
  DomainDateRange,
  DomainRetention,
  NO_CERTIFICATE_ON_RECORD,
  TRANSFER_OFFER_DAYS,
  domainService,
} from '../services/domain.service';
import { ApiResponse, UserRole } from '../types';
import { AuthRequest } from '../middleware/auth.middleware';
import { RETENTION_HEADER } from '../middleware/userAnalytics.validation';
import { UnauthorizedError, ValidationError } from '../utils/errorHandler';
import {
  DownloadFormat,
  MAX_EXPORT_EVENTS,
  datedFilename,
  sendDownload,
  toAnalyticsCsvChunks,
  toJsonChunks,
} from '../utils/exportUtils';
import { getRequiredParam, getStringParam } from '../utils/requestParams';

/** The caller's ID; the routes that use this have authenticated the request */
const getUserId = (req: Request): string => {
  const userId = (req as AuthRequest).user?.id;
  if (!userId) {
    throw new UnauthorizedError('User not authenticated');
  }
  return userId;
};

const parseDate = (value: unknown, name: string): Date | undefined => {
  if (value === undefined || value === '') return undefined;
  const date = typeof value === 'string' ? new Date(value) : new Date(NaN);
  if (Number.isNaN(date.getTime())) {
    throw new ValidationError(`${name} must be a date, for example 2026-01-31 or 2026-01-31T00:00:00Z`);
  }
  return date;
};

/**
 * Says how much history the plan of the domain's owner includes, in the header that
 * every analytics answer carries it in, and lets browsers on other origins read it.
 */
const setRetentionHeader = (res: Response, retention: DomainRetention): void => {
  res.setHeader(RETENTION_HEADER, JSON.stringify(retention));
  // Keep what the CORS middleware exposes already
  res.setHeader(
    'Access-Control-Expose-Headers',
    [res.getHeader('Access-Control-Expose-Headers'), RETENTION_HEADER].flat().filter(Boolean).join(', ')
  );
};

/** The optional `startDate` and `endDate` of a query string */
const parseDateRange = (req: Request): DomainDateRange => {
  const startDate = parseDate(req.query.startDate, 'startDate');
  const endDate = parseDate(req.query.endDate, 'endDate');
  if (startDate && endDate && startDate > endDate) {
    throw new ValidationError('startDate must not be after endDate');
  }
  return { startDate, endDate };
};

/**
 * Add a new custom domain
 * POST /api/domains
 */
export const addDomainController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'User not authenticated',
        },
      };
      res.status(401).json(response);
      return;
    }

    const { domain, verificationMethod } = req.body ?? {};

    if (!domain) {
      throw new ValidationError('Domain is required');
    }
    if (typeof domain !== 'string') {
      throw new ValidationError('Domain must be a string');
    }

    // Create domain
    const newDomain = await domainService.addDomain(userId, {
      domain,
      verificationMethod,
    });

    const response: ApiResponse = {
      success: true,
      data: { domain: newDomain },
      message:
        'Domain added successfully. Please verify your domain by configuring the DNS records shown.',
    };

    res.status(201).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get all domains for authenticated user with filters and pagination
 * GET /api/domains
 */
export const getDomainsController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'User not authenticated',
        },
      };
      res.status(401).json(response);
      return;
    }

    // Extract query parameters
    const { page = '1', limit = '20', sortBy = 'createdAt', order = 'desc', isVerified, isActive } = req.query;

    // Parse and validate parameters
    const pageNum = parseInt(page as string, 10);
    const limitNum = parseInt(limit as string, 10);

    if (isNaN(pageNum) || pageNum < 1) {
      throw new ValidationError('Invalid page number');
    }

    if (isNaN(limitNum) || limitNum < 1) {
      throw new ValidationError('Invalid limit number');
    }

    if (typeof order !== 'string') {
      throw new ValidationError('Invalid order parameter');
    }
    if (typeof sortBy !== 'string' || !/^[A-Za-z_]\w*(\.\w+)*$/.test(sortBy)) {
      throw new ValidationError('Invalid sortBy parameter');
    }

    // Parse boolean filters
    let isVerifiedFilter: boolean | undefined;
    if (isVerified !== undefined) {
      isVerifiedFilter = isVerified === 'true' || isVerified === '1';
    }

    let isActiveFilter: boolean | undefined;
    if (isActive !== undefined) {
      isActiveFilter = isActive === 'true' || isActive === '1';
    }

    // Get domains from service
    const result = await domainService.getUserDomains(userId, {
      page: pageNum,
      limit: limitNum,
      sortBy,
      order: order.toLowerCase() === 'asc' ? 'asc' : 'desc',
      isVerified: isVerifiedFilter,
      isActive: isActiveFilter,
    });

    const response: ApiResponse = {
      success: true,
      data: result,
      message: `Retrieved ${result.data.length} domains`,
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get single domain by ID
 * GET /api/domains/:id
 */
export const getDomainByIdController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'User not authenticated',
        },
      };
      res.status(401).json(response);
      return;
    }

    const id = getRequiredParam(req, 'id');

    // Get domain from service
    const domain = await domainService.getDomainById(id, userId);

    const response: ApiResponse = {
      success: true,
      data: { domain },
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Update domain settings
 * PUT /api/domains/:id
 */
export const updateDomainController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'User not authenticated',
        },
      };
      res.status(401).json(response);
      return;
    }

    const id = getRequiredParam(req, 'id');
    const updateData = req.body ?? {};

    // Update domain
    const updatedDomain = await domainService.updateDomain(id, userId, updateData);

    const response: ApiResponse = {
      success: true,
      data: { domain: updatedDomain },
      message: 'Domain updated successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Delete domain
 * DELETE /api/domains/:id
 */
export const deleteDomainController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'User not authenticated',
        },
      };
      res.status(401).json(response);
      return;
    }

    const id = getRequiredParam(req, 'id');

    // Delete domain
    await domainService.deleteDomain(id, userId);

    const response: ApiResponse = {
      success: true,
      message: 'Domain deleted successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Verify domain DNS records
 * POST /api/domains/:id/verify
 */
export const verifyDomainController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'User not authenticated',
        },
      };
      res.status(401).json(response);
      return;
    }

    const id = getRequiredParam(req, 'id');

    // Verify domain
    const verifiedDomain = await domainService.verifyDomain(id, userId);

    const response: ApiResponse = {
      success: true,
      data: { domain: verifiedDomain },
      message: 'Domain verified successfully! Your custom domain is now active.',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get domain verification status
 * GET /api/domains/:id/status
 */
export const getDomainVerificationStatusController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'User not authenticated',
        },
      };
      res.status(401).json(response);
      return;
    }

    const id = getRequiredParam(req, 'id');

    // Get verification status
    const status = await domainService.getDomainVerificationStatus(id, userId);

    const response: ApiResponse = {
      success: true,
      data: status,
      message: 'Domain verification status retrieved successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Validate SSL certificate for a domain
 * POST /api/domains/:id/ssl/validate
 */
export const validateSSLController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'User not authenticated',
        },
      };
      res.status(401).json(response);
      return;
    }

    const id = getRequiredParam(req, 'id');

    // SSL is on afterwards exactly when the certificate is valid for the domain
    const { domain, ssl } = await domainService.checkDomainCertificate(id, userId);

    const response: ApiResponse = {
      success: true,
      data: {
        domain: domain.domain,
        sslEnabled: domain.sslEnabled,
        ssl,
      },
      message: ssl.valid
        ? 'SSL certificate is valid and has been updated'
        : 'SSL certificate validation failed',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get SSL certificate information
 * GET /api/domains/:id/ssl/info
 */
export const getSSLInfoController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'User not authenticated',
        },
      };
      res.status(401).json(response);
      return;
    }

    const id = getRequiredParam(req, 'id');

    // Get domain to verify ownership
    const domain = await domainService.getDomainById(id, userId);

    // Get SSL certificate info
    const sslInfo = await domainService.getSSLCertificateInfo(domain.domain);

    const response: ApiResponse = {
      success: true,
      data: {
        domain: domain.domain,
        sslInfo,
      },
      message: 'SSL certificate information retrieved successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Check SSL certificate expiration
 * GET /api/domains/:id/ssl/expiration
 */
export const checkSSLExpirationController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'User not authenticated',
        },
      };
      res.status(401).json(response);
      return;
    }

    const id = getRequiredParam(req, 'id');

    // Verify ownership
    await domainService.getDomainById(id, userId);

    // Check SSL expiration
    const expiration = await domainService.checkSSLExpiration(id);

    const response: ApiResponse = {
      success: true,
      data: expiration,
      message: expiration.message,
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Check domain availability
 * GET /api/domains/check/:domain
 */
export const checkDomainAvailabilityController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const domain = getStringParam(req, 'domain');

    if (!domain) {
      throw new ValidationError('Domain parameter is required');
    }

    // Check availability
    const availability = await domainService.checkDomainAvailability(domain);

    const response: ApiResponse = {
      success: true,
      data: availability,
      message: availability.message,
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Transfer domain ownership to another user (administrators only)
 * POST /api/domains/:id/transfer
 */
export const transferDomainController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'User not authenticated',
        },
      };
      res.status(401).json(response);
      return;
    }

    const id = getRequiredParam(req, 'id');
    const { toUserId } = req.body ?? {};

    if (!toUserId) {
      throw new ValidationError('Target user ID is required');
    }

    // Transfer domain (administrators only, checked by the service)
    const transferredDomain = await domainService.transferDomainAsAdmin(userId, id, toUserId, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });

    const response: ApiResponse = {
      success: true,
      data: { domain: transferredDomain },
      message: 'Domain transferred successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get domain analytics
 * GET /api/domains/:id/analytics
 */
export const getDomainAnalyticsController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'User not authenticated',
        },
      };
      res.status(401).json(response);
      return;
    }

    const id = getRequiredParam(req, 'id');
    const { startDate, endDate } = parseDateRange(req);

    // Get analytics
    const { retention, ...analytics } = await domainService.getDomainAnalytics(
      id,
      userId,
      startDate,
      endDate
    );

    const response: ApiResponse = {
      success: true,
      data: analytics,
      message: 'Domain analytics retrieved successfully',
    };

    setRetentionHeader(res, retention);
    // Next to the data, as in the other analytics answers
    res.status(200).json({ ...response, retention });
  } catch (error) {
    next(error);
  }
};

const exportDomainAnalytics =
  (format: DownloadFormat) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { domain, total, rows, range, retention } = await domainService.getDomainClickExport(
        getRequiredParam(req, 'id'),
        getUserId(req),
        parseDateRange(req)
      );
      setRetentionHeader(res, retention);
      await sendDownload(
        res,
        {
          filename: datedFilename(`analytics-${domain}`, format, total > MAX_EXPORT_EVENTS),
          format,
          total,
          limit: MAX_EXPORT_EVENTS,
        },
        format === 'csv'
          ? toAnalyticsCsvChunks(rows)
          : toJsonChunks(rows, total, {
              domain,
              dateRange: { startDate: range.startDate ?? null, endDate: range.endDate ?? null },
            })
      );
    } catch (error) {
      next(error);
    }
  };

/**
 * Download the clicks on a domain's links, newest first
 * GET /api/domains/:id/analytics/export/csv
 */
export const exportDomainAnalyticsCSVController = exportDomainAnalytics('csv');

/**
 * GET /api/domains/:id/analytics/export/json
 */
export const exportDomainAnalyticsJSONController = exportDomainAnalytics('json');

/**
 * Offer a verified domain to the account with an email address
 * POST /api/domains/:id/transfer-offer
 */
export const offerTransferController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const domain = await domainService.offerTransfer(
      getRequiredParam(req, 'id'),
      getUserId(req),
      req.body?.email
    );
    const response: ApiResponse = {
      success: true,
      data: { domain },
      // The same whether or not the address has an account
      message: `Transfer offered. If an account is registered with this email address, it can accept the domain within ${TRANSFER_OFFER_DAYS} days.`,
    };
    res.status(201).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Withdraw the transfer offer of a domain
 * DELETE /api/domains/:id/transfer-offer
 */
export const cancelTransferOfferController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const domain = await domainService.cancelTransferOffer(
      getRequiredParam(req, 'id'),
      getUserId(req)
    );
    const response: ApiResponse = {
      success: true,
      data: { domain },
      message: 'Transfer offer cancelled',
    };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * The open transfer offers made to the caller
 * GET /api/domains/transfers/incoming
 */
export const getIncomingTransfersController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const response: ApiResponse = {
      success: true,
      data: await domainService.getIncomingTransfers(getUserId(req)),
    };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Accept a transfer offer: the domain becomes the caller's
 * POST /api/domains/transfers/:id/accept
 */
export const acceptTransferController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const accepted = await domainService.acceptTransfer(
      getRequiredParam(req, 'id'),
      getUserId(req)
    );
    const response: ApiResponse = {
      success: true,
      data: accepted,
      message: 'Domain transferred to your account',
    };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Decline a transfer offer
 * POST /api/domains/transfers/:id/decline
 */
export const declineTransferController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    await domainService.declineTransfer(getRequiredParam(req, 'id'), getUserId(req));
    const response: ApiResponse = { success: true, message: 'Transfer offer declined' };
    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Check domain expiration status
 * GET /api/domains/:id/expiration
 */
export const checkDomainExpirationController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'User not authenticated',
        },
      };
      res.status(401).json(response);
      return;
    }

    const id = getRequiredParam(req, 'id');

    // Verify ownership
    await domainService.getDomainById(id, userId);

    // Check expiration
    const expiration = await domainService.checkDomainExpiration(id);

    // What is on record says when a certificate expires, not that it is a valid one
    let message = 'Domain SSL certificate does not expire within 30 days';
    if (expiration.daysUntilExpiration === null) {
      message = NO_CERTIFICATE_ON_RECORD;
    } else if (expiration.isExpired) {
      message = 'Domain SSL certificate has expired';
    } else if (expiration.isExpiring) {
      message = 'Domain SSL certificate expires soon';
    }

    const response: ApiResponse = {
      success: true,
      data: expiration,
      message,
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get the caller's expiring domains (admins see every user's)
 * GET /api/domains/expiring?days=30
 */
export const getExpiringDomainsController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'User not authenticated',
        },
      };
      res.status(401).json(response);
      return;
    }

    const { days = '30' } = req.query;
    const daysNum = parseInt(days as string, 10);

    if (isNaN(daysNum) || daysNum < 1 || daysNum > 3650) {
      throw new ValidationError('Invalid days parameter');
    }

    // Get expiring domains
    const allExpiringDomains = await domainService.getExpiringDomains(daysNum);
    const expiringDomains =
      authReq.user?.role === UserRole.ADMIN
        ? allExpiringDomains
        : allExpiringDomains.filter((domain) => domain.userId.toString() === userId);

    const response: ApiResponse = {
      success: true,
      data: { domains: expiringDomains, count: expiringDomains.length },
      message: `Found ${expiringDomains.length} domains expiring within ${daysNum} days`,
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};
