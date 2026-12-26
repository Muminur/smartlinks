import { Request, Response, NextFunction } from 'express';
import { linkService, CreateLinkData } from '../services/link.service';
import { urlPreviewService } from '../services/urlPreview.service';
import { ApiResponse } from '../types';
import { logger } from '../utils/logger';
import { AuthRequest } from '../middleware/auth.middleware';
import { ValidationError } from '../utils/errorHandler';
import { CacheService } from '../services/cache.service';
import { isSlugAvailable, isReservedSlug } from '../utils/slugGenerator';
import { getRequiredParam } from '../utils/requestParams';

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
    const body = req.body ?? {};
    const linkData: CreateLinkData = {
      originalUrl: body.originalUrl,
      customSlug: body.customSlug,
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

    // Without an account (userId is null) every request creates a link, so "duplicate"
    // is always false here; it is sent to give both endpoints one shape
    const { link, duplicate } = await linkService.shortenUrl(null, linkData);

    const response: ApiResponse = {
      success: true,
      data: { link, duplicate },
      message: 'Link shortened successfully! Sign up for advanced features.',
    };

    res.status(201).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Shorten a URL: 201 with the new link, or 200 with the link the user already has
 * when the request asks for nothing that link lacks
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

    const body = req.body ?? {};
    const linkData: CreateLinkData = {
      originalUrl: body.originalUrl,
      customSlug: body.customSlug,
      title: body.title,
      description: body.description,
      tags: body.tags,
      expiresAt: body.expiresAt ? new Date(body.expiresAt) : undefined,
      maxClicks: body.maxClicks ? parseInt(body.maxClicks, 10) : undefined,
      password: body.password,
      domain: body.domain,
      utm: body.utm,
    };

    const { link, duplicate } = await linkService.shortenUrl(userId, linkData);

    // Invalidate user's link list cache
    await invalidateUserLinksCache(userId);

    // A link the user already had is told apart from a new one by "duplicate" and by
    // the status: 200, as nothing was created
    const response: ApiResponse = {
      success: true,
      data: { link, duplicate },
      message: duplicate
        ? 'You have already shortened this address: this is your existing link'
        : 'Link shortened successfully',
    };

    res.status(duplicate ? 200 : 201).json(response);
  } catch (error) {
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

    if (typeof order !== 'string') {
      throw new ValidationError('Invalid order parameter');
    }
    if (typeof sortBy !== 'string' || !/^[A-Za-z_]\w*$/.test(sortBy)) {
      throw new ValidationError('Invalid sortBy parameter');
    }
    if (typeof search !== 'string' || (domain !== undefined && typeof domain !== 'string')) {
      throw new ValidationError('Invalid filter parameter');
    }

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

    // Check cache first
    const cacheKey = await CacheService.getUserLinksListKey(userId, req.query);
    const cached = cacheKey && (await CacheService.get<ApiResponse>(cacheKey));
    if (cached) {
      res.setHeader('X-Cache', 'HIT');
      res.status(200).json(cached);
      return;
    }

    // Use cursor-based pagination if cursor is provided, otherwise use offset-based
    if (typeof cursor === 'string') {
      // Cursor-based pagination
      const result = await linkService.getUserLinksCursor(userId, {
        cursor: cursor as string,
        limit: limitNum,
        sortBy,
        order: order.toLowerCase() === 'asc' ? 'asc' : 'desc',
        search,
        tags: tagsArray,
        isActive: isActiveFilter,
        domain,
      });

      const response: ApiResponse = {
        success: true,
        data: result,
        message: `Retrieved ${result.data.length} links (cursor-based pagination)`,
      };

      // Cache response (only for non-empty results)
      if (cacheKey && result.data.length > 0) {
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
        sortBy,
        order: order.toLowerCase() === 'asc' ? 'asc' : 'desc',
        search,
        tags: tagsArray,
        isActive: isActiveFilter,
        domain,
      });

      const response: ApiResponse = {
        success: true,
        data: result,
        message: `Retrieved ${result.data.length} links`,
      };

      // Cache response (only for non-empty results)
      if (cacheKey && result.data.length > 0) {
        await CacheService.set(cacheKey, response, 30); // 30 seconds TTL
      }

      res.setHeader('X-Cache', 'MISS');
      res.status(200).json(response);
    }
  } catch (error) {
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

    const id = getRequiredParam(req, 'id');

    // Get link from service
    const link = await linkService.getLinkById(id, userId);

    const response: ApiResponse = {
      success: true,
      data: { link },
    };

    res.status(200).json(response);
  } catch (error) {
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

    const id = getRequiredParam(req, 'id');
    const updateData = req.body ?? {};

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

    const id = getRequiredParam(req, 'id');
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

    const { linkIds, hard = false } = req.body ?? {};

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

    const id = getRequiredParam(req, 'id');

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

    const id = getRequiredParam(req, 'id');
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

    const { retention, ...analytics } = await linkService.getLinkAnalyticsSummary(
      id,
      userId,
      start,
      end
    );

    // Like the other analytics answers, this one says how much history the plan includes
    const response: ApiResponse = {
      success: true,
      data: { analytics },
      retention: { ...retention, earliestDate: retention.earliestDate.toISOString() },
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

const QR_FORMATS = ['png', 'base64', 'download'] as const;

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

    const id = getRequiredParam(req, 'id');
    const { format = 'png' } = req.query;

    if (!QR_FORMATS.some((allowed) => allowed === format)) {
      throw new ValidationError(`Invalid format. Must be one of: ${QR_FORMATS.join(', ')}`);
    }

    const { qrCode, slug } = await linkService.getQrCode(id, userId);

    // Handle different output formats
    if (format === 'download') {
      // Send QR code as downloadable file
      const base64Data = qrCode.replace(/^data:image\/png;base64,/, '');
      const buffer = Buffer.from(base64Data, 'base64');

      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Disposition', `attachment; filename="qr-${slug}.png"`);
      res.send(buffer);
    } else if (format === 'base64') {
      // Return base64 data URL
      const response: ApiResponse = {
        success: true,
        data: { qrCode },
      };
      res.status(200).json(response);
    } else {
      // Default: display inline
      const base64Data = qrCode.replace(/^data:image\/png;base64,/, '');
      const buffer = Buffer.from(base64Data, 'base64');

      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=31536000'); // Cache for 1 year
      res.send(buffer);
    }

    logger.info(`QR code retrieved for link ${id} in format ${format}`);
  } catch (error) {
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
    const { url } = req.body ?? {};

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
    next(error);
  }
};

/**
 * Helper function to invalidate user links cache
 * Call this after creating, updating, or deleting links
 */
export const invalidateUserLinksCache = async (userId: string): Promise<void> => {
  await CacheService.invalidateUserLinksCache(userId);
};
