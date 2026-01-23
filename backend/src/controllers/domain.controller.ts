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
