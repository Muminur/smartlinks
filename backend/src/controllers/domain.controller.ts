import { Request, Response, NextFunction } from 'express';
import { domainService } from '../services/domain.service';
import { ApiResponse } from '../types';
import { logger } from '../utils/logger';
import { AuthRequest } from '../middleware/auth.middleware';
import { ValidationError } from '../utils/errorHandler';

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

    const { domain, verificationMethod } = req.body;

    if (!domain) {
      throw new ValidationError('Domain is required');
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
    logger.error('Add domain controller error:', error);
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
      sortBy: sortBy as string,
      order: (order as string).toLowerCase() === 'asc' ? 'asc' : 'desc',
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
    logger.error('Get domains controller error:', error);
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

    const { id } = req.params;

    // Get domain from service
    const domain = await domainService.getDomainById(id, userId);

    const response: ApiResponse = {
      success: true,
      data: { domain },
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Get domain by ID controller error:', error);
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

    const { id } = req.params;
    const updateData = req.body;

    // Update domain
    const updatedDomain = await domainService.updateDomain(id, userId, updateData);

    const response: ApiResponse = {
      success: true,
      data: { domain: updatedDomain },
      message: 'Domain updated successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Update domain controller error:', error);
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

    const { id } = req.params;

    // Delete domain
    await domainService.deleteDomain(id, userId);

    const response: ApiResponse = {
      success: true,
      message: 'Domain deleted successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Delete domain controller error:', error);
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

    const { id } = req.params;

    // Verify domain
    const verifiedDomain = await domainService.verifyDomain(id, userId);

    const response: ApiResponse = {
      success: true,
      data: { domain: verifiedDomain },
      message: 'Domain verified successfully! Your custom domain is now active.',
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Verify domain controller error:', error);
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

    const { id } = req.params;

    // Get verification status
    const status = await domainService.getDomainVerificationStatus(id, userId);

    const response: ApiResponse = {
      success: true,
      data: status,
      message: 'Domain verification status retrieved successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Get domain verification status controller error:', error);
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

    const { id } = req.params;

    // Get domain to verify ownership
    const domain = await domainService.getDomainById(id, userId);

    // Validate SSL certificate
    const sslValidation = await domainService.validateSSLCertificate(domain.domain);

    // Update domain with SSL info if valid
    if (sslValidation.valid && sslValidation.issuer && sslValidation.expiresAt) {
      domain.sslEnabled = true;
      domain.sslCertificate = {
        issuer: sslValidation.issuer,
        expiresAt: sslValidation.expiresAt,
        autoRenew: domain.sslCertificate?.autoRenew ?? true,
      };
      await domain.save();
    }

    const response: ApiResponse = {
      success: true,
      data: {
        domain: domain.domain,
        ssl: sslValidation,
      },
      message: sslValidation.valid
        ? 'SSL certificate is valid and has been updated'
        : 'SSL certificate validation failed',
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Validate SSL controller error:', error);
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

    const { id } = req.params;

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
    logger.error('Get SSL info controller error:', error);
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

    const { id } = req.params;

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
    logger.error('Check SSL expiration controller error:', error);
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
    const { domain } = req.params;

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
    logger.error('Check domain availability controller error:', error);
    next(error);
  }
};

/**
 * Transfer domain ownership to another user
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

    const { id } = req.params;
    const { toUserId } = req.body;

    if (!toUserId) {
      throw new ValidationError('Target user ID is required');
    }

    // Transfer domain
    const transferredDomain = await domainService.transferDomain(id, userId, toUserId);

    const response: ApiResponse = {
      success: true,
      data: { domain: transferredDomain },
      message: 'Domain transferred successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Transfer domain controller error:', error);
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

    const { id } = req.params;
    const { startDate, endDate } = req.query;

    // Parse dates if provided
    const start = startDate ? new Date(startDate as string) : undefined;
    const end = endDate ? new Date(endDate as string) : undefined;

    // Get analytics
    const analytics = await domainService.getDomainAnalytics(id, userId, start, end);

    const response: ApiResponse = {
      success: true,
      data: analytics,
      message: 'Domain analytics retrieved successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Get domain analytics controller error:', error);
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

    const { id } = req.params;

    // Verify ownership
    await domainService.getDomainById(id, userId);

    // Check expiration
    const expiration = await domainService.checkDomainExpiration(id);

    const response: ApiResponse = {
      success: true,
      data: expiration,
      message: expiration.isExpiring
        ? `Domain SSL certificate ${expiration.isExpired ? 'has expired' : 'expires soon'}`
        : 'Domain SSL certificate is valid',
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Check domain expiration controller error:', error);
    next(error);
  }
};

/**
 * Get all expiring domains (admin/cron)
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

    // Optional: Check if user is admin
    // For now, allowing all authenticated users to check expiring domains

    const { days = '30' } = req.query;
    const daysNum = parseInt(days as string, 10);

    if (isNaN(daysNum) || daysNum < 1) {
      throw new ValidationError('Invalid days parameter');
    }

    // Get expiring domains
    const expiringDomains = await domainService.getExpiringDomains(daysNum);

    const response: ApiResponse = {
      success: true,
      data: { domains: expiringDomains, count: expiringDomains.length },
      message: `Found ${expiringDomains.length} domains expiring within ${daysNum} days`,
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Get expiring domains controller error:', error);
    next(error);
  }
};
