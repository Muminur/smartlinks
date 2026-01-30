import { Request, Response, NextFunction } from 'express';
import { linkService, CreateLinkData } from '../services/link.service';
import { urlPreviewService } from '../services/urlPreview.service';
import { ApiResponse } from '../types';
import { logger } from '../utils/logger';
import { AuthRequest } from '../middleware/auth.middleware';
import { ValidationError } from '../utils/errorHandler';
import { CacheService } from '../services/cache.service';
import { isSlugAvailable, isReservedSlug } from '../utils/slugGenerator';
import crypto from 'crypto';

/**
 * Create hash from query parameters for cache key
 */
function createQueryHash(query: Record<string, unknown>): string {
  const queryString = JSON.stringify(query);
  return crypto.createHash('md5').update(queryString).digest('hex');
}

/**
 * Shorten a URL - Public endpoint for anonymous users
 * POST /api/links/public/shorten
 */
export const shortenUrlPublicController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const linkData: CreateLinkData = {
      originalUrl: req.body.originalUrl,
      customSlug: req.body.customSlug,
      // Public links have limited features
      title: undefined,
      description: undefined,
      tags: [],
      expiresAt: undefined,
      maxClicks: undefined,
      password: undefined,
      domain: undefined,
      utm: undefined,
    };

    // Create shortened link without authentication (userId is null)
    const link = await linkService.shortenUrl(null, linkData);

    const response: ApiResponse = {
      success: true,
      data: { link },
      message: 'Link shortened successfully! Sign up for advanced features.',
    };

    res.status(201).json(response);
  } catch (error) {
    logger.error('Shorten URL public controller error:', error);
    next(error);
  }
};

/**
 * Shorten a URL (Create a shortened link)
 * POST /api/links/shorten
 */
export const shortenUrlController = async (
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

    const linkData: CreateLinkData = {
      originalUrl: req.body.originalUrl,
      customSlug: req.body.customSlug,
      title: req.body.title,
      description: req.body.description,
      tags: req.body.tags,
      expiresAt: req.body.expiresAt ? new Date(req.body.expiresAt) : undefined,
      maxClicks: req.body.maxClicks ? parseInt(req.body.maxClicks, 10) : undefined,
      password: req.body.password,
      domain: req.body.domain,
      utm: req.body.utm,
    };

    // Create shortened link
    const link = await linkService.shortenUrl(userId, linkData);

    // Invalidate user's link list cache
    await invalidateUserLinksCache(userId);

    const response: ApiResponse = {
      success: true,
      data: { link },
      message: 'Link shortened successfully',
    };

    res.status(201).json(response);
  } catch (error) {
    logger.error('Shorten URL controller error:', error);
    next(error);
  }
};

/**
 * Get all links for authenticated user with filters and pagination
 * GET /api/links
 * Supports both offset-based pagination (page/limit) and cursor-based pagination (cursor)
 */
export const getLinksController = async (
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
    const {
      cursor, // If cursor is provided, use cursor-based pagination
      page = '1',
      limit = '20',
      sortBy = 'createdAt',
      order = 'desc',
      search = '',
      tags,
      isActive,
      domain,
    } = req.query;

    // Parse tags (can be comma-separated string or array)
    let tagsArray: string[] = [];
    if (tags) {
      if (Array.isArray(tags)) {
        tagsArray = tags as string[];
      } else if (typeof tags === 'string') {
        tagsArray = tags.split(',').map((tag) => tag.trim());
      }
    }

    // Parse isActive (convert string to boolean)
    let isActiveFilter: boolean | undefined;
    if (isActive !== undefined) {
      isActiveFilter = isActive === 'true' || isActive === '1';
    }

    // Parse limit
    const limitNum = parseInt(limit as string, 10);
    if (isNaN(limitNum) || limitNum < 1) {
      throw new ValidationError('Invalid limit number');
    }

    // Create cache key from query parameters
    const queryHash = createQueryHash(req.query);
    const cacheKey = `user:${userId}:links:${queryHash}`;

    // Check cache first
    const cached = await CacheService.get<ApiResponse>(cacheKey);
    if (cached) {
      res.setHeader('X-Cache', 'HIT');
      res.status(200).json(cached);
      return;
    }

    // Use cursor-based pagination if cursor is provided, otherwise use offset-based
    if (cursor && typeof cursor === 'string') {
      // Cursor-based pagination
      const result = await linkService.getUserLinksCursor(userId, {
        cursor: cursor as string,
        limit: limitNum,
        sortBy: sortBy as string,
        order: (order as string).toLowerCase() === 'asc' ? 'asc' : 'desc',
        search: search as string,
        tags: tagsArray,
        isActive: isActiveFilter,
        domain: domain as string,
      });

      const response: ApiResponse = {
        success: true,
        data: result,
        message: `Retrieved ${result.data.length} links (cursor-based pagination)`,
      };

      // Cache response (only for non-empty results)
      if (result.data.length > 0) {
        await CacheService.set(cacheKey, response, 30); // 30 seconds TTL
      }

      res.setHeader('X-Cache', 'MISS');
      res.status(200).json(response);
    } else {
      // Offset-based pagination (traditional)
      const pageNum = parseInt(page as string, 10);
      if (isNaN(pageNum) || pageNum < 1) {
        throw new ValidationError('Invalid page number');
      }

      const result = await linkService.getUserLinks(userId, {
        page: pageNum,
        limit: limitNum,
        sortBy: sortBy as string,
        order: (order as string).toLowerCase() === 'asc' ? 'asc' : 'desc',
        search: search as string,
        tags: tagsArray,
        isActive: isActiveFilter,
        domain: domain as string,
      });

      const response: ApiResponse = {
        success: true,
        data: result,
        message: `Retrieved ${result.data.length} links`,
      };

      // Cache response (only for non-empty results)
      if (result.data.length > 0) {
        await CacheService.set(cacheKey, response, 30); // 30 seconds TTL
      }

      res.setHeader('X-Cache', 'MISS');
      res.status(200).json(response);
    }
  } catch (error) {
    logger.error('Get links controller error:', error);
    next(error);
  }
};

/**
 * Get single link by ID
 * GET /api/links/:id
 */
export const getLinkByIdController = async (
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

    // Get link from service
    const link = await linkService.getLinkById(id, userId);

    const response: ApiResponse = {
      success: true,
      data: { link },
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Get link by ID controller error:', error);
    next(error);
  }
};

/**
 * Update link
 * PUT /api/links/:id
 */
export const updateLinkController = async (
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

    // Prevent updating immutable fields
    const forbiddenFields = ['slug', 'originalUrl', 'shortUrl', 'userId', 'clicks'];
    const hasForbiddenFields = forbiddenFields.some((field) => field in updateData);

    if (hasForbiddenFields) {
      throw new ValidationError(
        `Cannot update the following fields: ${forbiddenFields.join(', ')}`
      );
    }

    // Parse expiresAt and maxClicks (convert null string to null)
    if (updateData.expiresAt === 'null' || updateData.expiresAt === '') {
      updateData.expiresAt = null;
    } else if (updateData.expiresAt) {
      updateData.expiresAt = new Date(updateData.expiresAt);
    }

    if (updateData.maxClicks === 'null' || updateData.maxClicks === '') {
      updateData.maxClicks = null;
    } else if (updateData.maxClicks) {
      updateData.maxClicks = parseInt(updateData.maxClicks, 10);
    }

    // Update link
    const updatedLink = await linkService.updateLink(id, userId, updateData);

    // Invalidate caches
    await invalidateUserLinksCache(userId);
    if (updatedLink.slug) {
      await CacheService.invalidateLinkCacheWithPubSub(updatedLink.slug, userId);
    }

    const response: ApiResponse = {
      success: true,
      data: { link: updatedLink },
      message: 'Link updated successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Update link controller error:', error);
    next(error);
  }
};

/**
 * Delete link
 * DELETE /api/links/:id
 */
export const deleteLinkController = async (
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
    const { hard = 'false' } = req.query;

    // Parse hard delete flag
    const hardDelete = hard === 'true' || hard === '1';

    // Delete link
    await linkService.deleteLink(id, userId, hardDelete);

    // Invalidate caches
    await invalidateUserLinksCache(userId);

    const response: ApiResponse = {
      success: true,
      message: hardDelete ? 'Link permanently deleted' : 'Link deactivated successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Delete link controller error:', error);
    next(error);
  }
};

/**
 * Bulk delete links
 * POST /api/links/bulk-delete
 */
export const bulkDeleteController = async (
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

    const { linkIds, hard = false } = req.body;

    // Validate linkIds
    if (!Array.isArray(linkIds) || linkIds.length === 0) {
      throw new ValidationError('linkIds must be a non-empty array');
    }

    // Delete links
    const deletedCount = await linkService.bulkDeleteLinks(linkIds, userId, hard);

    // Invalidate caches
    await invalidateUserLinksCache(userId);

    const response: ApiResponse = {
      success: true,
      data: { deletedCount },
      message: `${deletedCount} link(s) ${hard ? 'permanently deleted' : 'deactivated'}`,
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Bulk delete controller error:', error);
    next(error);
  }
};

/**
 * Toggle link active status
 * PATCH /api/links/:id/toggle
 */
export const toggleLinkStatusController = async (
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

    // Toggle link status
    const updatedLink = await linkService.toggleLinkStatus(id, userId);

    // Invalidate caches
    await invalidateUserLinksCache(userId);
    if (updatedLink.slug) {
      await CacheService.invalidateLinkCacheWithPubSub(updatedLink.slug, userId);
    }

    const response: ApiResponse = {
      success: true,
      data: { link: updatedLink },
      message: `Link ${updatedLink.isActive ? 'activated' : 'deactivated'} successfully`,
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Toggle link status controller error:', error);
    next(error);
  }
};

/**
 * Get analytics summary for a link
 * GET /api/links/:id/analytics
 */
export const getLinkAnalyticsController = async (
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

    // Parse date parameters
    let start: Date | undefined;
    let end: Date | undefined;

    if (startDate) {
      start = new Date(startDate as string);
      if (isNaN(start.getTime())) {
        throw new ValidationError('Invalid startDate format');
      }
    }

    if (endDate) {
      end = new Date(endDate as string);
      if (isNaN(end.getTime())) {
        throw new ValidationError('Invalid endDate format');
      }
    }

    // Get analytics summary
    const analytics = await linkService.getLinkAnalyticsSummary(id, userId, start, end);

    const response: ApiResponse = {
      success: true,
      data: { analytics },
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Get link analytics controller error:', error);
    next(error);
  }
};

/**
 * Get QR code for a link
 * GET /api/links/:id/qr
 */
export const getQrCodeController = async (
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
    const { format = 'png' } = req.query;

    // Get link to verify ownership and get QR code
    const link = await linkService.getLinkById(id, userId);

    // Check if QR code exists
    if (!link.qrCode) {
      const response: ApiResponse = {
        success: false,
        error: {
          code: 'QR_NOT_AVAILABLE',
          message: 'QR code is not available for this link. Please upgrade to Pro or higher plan.',
        },
      };
      res.status(403).json(response);
      return;
    }

    // Handle different output formats
    if (format === 'download') {
      // Send QR code as downloadable file
      const base64Data = link.qrCode.replace(/^data:image\/png;base64,/, '');
      const buffer = Buffer.from(base64Data, 'base64');

      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Disposition', `attachment; filename="qr-${link.slug}.png"`);
      res.send(buffer);
    } else if (format === 'base64') {
      // Return base64 data URL
      const response: ApiResponse = {
        success: true,
        data: { qrCode: link.qrCode },
      };
      res.status(200).json(response);
    } else {
      // Default: display inline
      const base64Data = link.qrCode.replace(/^data:image\/png;base64,/, '');
      const buffer = Buffer.from(base64Data, 'base64');

      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=31536000'); // Cache for 1 year
      res.send(buffer);
    }

    logger.info(`QR code retrieved for link ${id} in format ${format}`);
  } catch (error) {
    logger.error('Get QR code controller error:', error);
    next(error);
  }
};

/**
 * Get URL preview metadata (title, description, image, favicon)
 * POST /api/links/preview
 */
export const getUrlPreviewController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { url } = req.body;

    if (!url || typeof url !== 'string') {
      throw new ValidationError('URL is required');
    }

    // Validate URL format
    try {
      new URL(url);
    } catch {
      throw new ValidationError('Invalid URL format');
    }

    // Fetch URL preview data
    const previewData = await urlPreviewService.getUrlPreview(url);

    const response: ApiResponse = {
      success: true,
      data: {
        title: previewData.title,
        description: previewData.description,
        image: previewData.image,
        favicon: previewData.favicon,
      },
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Get URL preview controller error:', error);
    next(error);
  }
};

/**
 * Check if a custom slug is available
 * GET /api/links/check-slug/:slug
 */
export const checkSlugAvailabilityController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const { slug } = req.params;

    if (!slug || typeof slug !== 'string') {
      throw new ValidationError('Slug is required');
    }

    // Validate slug format
    const slugRegex = /^[a-zA-Z0-9-_]+$/;
    if (slug.length < 3 || slug.length > 50 || !slugRegex.test(slug)) {
      const response: ApiResponse = {
        success: true,
        data: { available: false, reason: 'Invalid slug format' },
      };
      res.status(200).json(response);
      return;
    }

    // Check if slug is reserved
    if (isReservedSlug(slug)) {
      const response: ApiResponse = {
        success: true,
        data: { available: false, reason: 'This slug is reserved' },
      };
      res.status(200).json(response);
      return;
    }

    // Check database availability
    const available = await isSlugAvailable(slug);

    const response: ApiResponse = {
      success: true,
      data: { available },
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Check slug availability controller error:', error);
    next(error);
  }
};

/**
 * Get all unique tags for authenticated user's links
 * GET /api/links/tags
 */
export const getTagsController = async (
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

    // Get distinct tags from user's links using aggregation
    const tags = await linkService.getUserTags(userId);

    const response: ApiResponse = {
      success: true,
      data: tags,
    };

    res.status(200).json(response);
  } catch (error) {
    logger.error('Get tags controller error:', error);
    next(error);
  }
};

/**
 * Helper function to invalidate user links cache
 * Call this after creating, updating, or deleting links
 */
export const invalidateUserLinksCache = async (userId: string): Promise<void> => {
  await CacheService.publishInvalidation({
    pattern: `user:${userId}:links:*`,
  });
};
