import mongoose, { Types } from 'mongoose';
import Link, { ILinkDocument } from '../models/link.model';
import Analytics from '../models/analytics.model';
import Domain from '../models/domain.model';
import User from '../models/user.model';
import { getRedisClient } from '../config/redis';
import { CacheService } from './cache.service';
import { PLACEHOLDER_DOMAIN } from './domainHost.service';
import { webhookService } from './webhook.service';
import { logger } from '../utils/logger';
import {
  AppError,
  NotFoundError,
  ValidationError,
  ForbiddenError,
  ConflictError,
} from '../utils/errorHandler';
import { PaginatedResponse } from '../types';
import { generateUniqueSlug, isValidCustomSlug, isSlugAvailable, isReservedSlug } from '../utils/slugGenerator';
import { extractUrlMetadataWithCache, isSafeUrl } from '../utils/metadataExtractor';
import { generateQRCode, isQRCodeEnabled } from '../utils/qrGenerator';
import { paginateWithCursor, CursorPaginationResult, CursorPaginationOptions } from '../utils/pagination';

interface GetLinksFilters {
  page?: number;
  limit?: number;
  sortBy?: string;
  order?: 'asc' | 'desc';
  search?: string;
  tags?: string[];
  isActive?: boolean;
  domain?: string;
}

interface LinkUpdateData {
  title?: string;
  description?: string;
  tags?: string[];
  expiresAt?: Date | null;
  maxClicks?: number | null;
  isActive?: boolean;
  metadata?: {
    ogTitle?: string;
    ogDescription?: string;
    ogImage?: string;
  };
}

interface AnalyticsSummary {
  totalClicks: number;
  uniqueVisitors: number;
  topCountries: Array<{ country: string; count: number }>;
  topDevices: Array<{ device: string; count: number }>;
  topBrowsers: Array<{ browser: string; count: number }>;
  topReferrers: Array<{ referrer: string; count: number }>;
  clicksByDate: Array<{ date: string; count: number }>;
}

export interface CreateLinkData {
  originalUrl: string;
  customSlug?: string;
  title?: string;
  description?: string;
  tags?: string[];
  expiresAt?: Date;
  maxClicks?: number;
  password?: string;
  domain?: string;
  utm?: {
    source?: string;
    medium?: string;
    campaign?: string;
  };
}

interface PlanLimits {
  linksLimit: number;
  clicksLimit: number;
  customDomain: boolean;
  customSlug: boolean;
  passwordProtection: boolean;
  analytics: boolean;
  qrCode: boolean;
}

const PLAN_LIMITS: Record<string, PlanLimits> = {
  free: {
    linksLimit: 50,
    clicksLimit: 1000,
    customDomain: false,
    customSlug: true,
    passwordProtection: false,
    analytics: false,
    qrCode: false,
  },
  pro: {
    linksLimit: 1000,
    clicksLimit: 50000,
    customDomain: false,
    customSlug: true,
    passwordProtection: true,
    analytics: true,
    qrCode: true,
  },
  business: {
    linksLimit: 10000,
    clicksLimit: 500000,
    customDomain: true,
    customSlug: true,
    passwordProtection: true,
    analytics: true,
    qrCode: true,
  },
  enterprise: {
    linksLimit: Infinity,
    clicksLimit: Infinity,
    customDomain: true,
    customSlug: true,
    passwordProtection: true,
    analytics: true,
    qrCode: true,
  },
};

/** What webhook receivers learn about a link: a subset of what its owner sees in the API */
const WEBHOOK_LINK_FIELDS = [
  'slug',
  'originalUrl',
  'shortUrl',
  'domain',
  'title',
  'description',
  'tags',
  'isActive',
  'expiresAt',
  'maxClicks',
  'clicks',
  'createdAt',
  'updatedAt',
  'userId',
] as const;

type WebhookLink = Pick<ILinkDocument, '_id'> &
  Partial<Pick<ILinkDocument, (typeof WEBHOOK_LINK_FIELDS)[number]>>;

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

class LinkService {
  private readonly CACHE_TTL = 3600; // 1 hour

  private getPlanLimits(planType: string): PlanLimits {
    return PLAN_LIMITS[planType] || PLAN_LIMITS.free;
  }

  async checkQuota(userId: string): Promise<{ allowed: boolean; reason?: string }> {
    const startTime = Date.now();
    const user = await User.findById(userId)
      .select('plan.type quota.linksCreated quota.clicksTracked')
      .lean();
    const duration = Date.now() - startTime;
    if (duration > 100) {
      logger.warn(`Slow query detected: User.findById in checkQuota took ${duration}ms`);
    }

    if (!user) {
      throw new NotFoundError('User not found');
    }

    const limits = this.getPlanLimits(user.plan.type);

    if (user.quota.linksCreated >= limits.linksLimit) {
      return {
        allowed: false,
        reason: `You have reached your plan limit of ${limits.linksLimit} links. Please upgrade your plan to create more links.`,
      };
    }

    if (user.quota.clicksTracked >= limits.clicksLimit) {
      return {
        allowed: false,
        reason: `You have reached your plan limit of ${limits.clicksLimit} clicks. Please upgrade your plan or wait for quota reset.`,
      };
    }

    return { allowed: true };
  }

  async checkDuplicateUrl(userId: string, originalUrl: string): Promise<ILinkDocument | null> {
    const startTime = Date.now();
    const existingLink = await Link.findOne({
      userId: new Types.ObjectId(userId),
      originalUrl,
      isActive: true,
    }).lean();
    const duration = Date.now() - startTime;
    if (duration > 100) {
      logger.warn(`Slow query detected: Link.findOne in checkDuplicateUrl took ${duration}ms`);
    }

    if (!existingLink) {
      return null;
    }
    const [link] = await this.withProtectionFlag([existingLink]);
    return link as unknown as ILinkDocument;
  }

  validateCustomSlug(slug: string, userPlanType: string): void {
    const limits = this.getPlanLimits(userPlanType);

    if (!limits.customSlug) {
      throw new ForbiddenError('Custom slugs are not available on your plan. Please upgrade to Pro or higher.');
    }

    if (!isValidCustomSlug(slug)) {
      throw new ValidationError(
        'Invalid slug format. Slug must be 3-50 characters long, lowercase alphanumeric with hyphens only.'
      );
    }

    if (isReservedSlug(slug)) {
      throw new ValidationError('This slug is reserved and cannot be used.');
    }
  }

  async generateSlug(customSlug: string | undefined | null, userPlanType: string): Promise<string> {
    // If customSlug is provided and not empty, validate and use it
    if (customSlug && customSlug.trim().length > 0) {
      this.validateCustomSlug(customSlug, userPlanType);

      const available = await isSlugAvailable(customSlug);
      if (!available) {
        throw new ConflictError('This slug is already in use. Please choose a different one.');
      }

      return customSlug.toLowerCase();
    }

    // Generate random slug if no custom slug provided or empty
    return await generateUniqueSlug();
  }

  async extractMetadata(url: string): Promise<{ ogTitle?: string; ogDescription?: string; ogImage?: string }> {
    try {
      if (!isSafeUrl(url)) {
        logger.warn('Unsafe URL detected, skipping metadata extraction');
        return {};
      }

      const metadata = await extractUrlMetadataWithCache(url);

      return {
        ogTitle: metadata.title,
        ogDescription: metadata.description,
        ogImage: metadata.image,
      };
    } catch (error) {
      // The extractor reports its own failures; only the error type is safe to log here
      logger.warn(`Metadata extraction failed: ${error instanceof Error ? error.name : 'unknown error'}`);
      return {};
    }
  }

  async shortenUrl(userId: string | null, linkData: CreateLinkData): Promise<ILinkDocument> {
    // Handle anonymous users (userId is null for public endpoint)
    let user = null;
    let userPlanType = 'free';

    if (userId) {
      user = await User.findById(userId);
      if (!user) {
        throw new NotFoundError('User not found');
      }

      await this.releaseExpiredLinks(userId);
      const quotaCheck = await this.checkQuota(userId);
      if (!quotaCheck.allowed) {
        throw new ForbiddenError(quotaCheck.reason || 'Quota exceeded');
      }

      userPlanType = user.plan.type;
    }

    try {
      const { protocol } = new URL(linkData.originalUrl);
      if (protocol !== 'http:' && protocol !== 'https:') {
        throw new Error('Unsupported protocol');
      }
    } catch {
      throw new ValidationError('Invalid URL format. Please provide a valid HTTP or HTTPS URL.');
    }

    // Check for duplicates only for authenticated users
    if (userId) {
      const duplicate = await this.checkDuplicateUrl(userId, linkData.originalUrl);
      if (duplicate) {
        logger.info(`Returning existing link ${duplicate._id} for user ${userId}`);
        return duplicate;
      }
    }

    const limits = this.getPlanLimits(userPlanType);

    if (linkData.password && !limits.passwordProtection) {
      throw new ForbiddenError('Password protection is not available on your plan. Please upgrade to Pro or higher.');
    }

    const customDomain = this.getCustomDomain(linkData.domain);
    if (customDomain) {
      if (!limits.customDomain) {
        throw new ForbiddenError('Custom domains are not available on your plan. Please upgrade to Business or higher.');
      }
      await this.assertMayUseDomain(customDomain, userId);
    }
    const slug = await this.generateSlug(linkData.customSlug, userPlanType);
    const metadata = await this.extractMetadata(linkData.originalUrl);
    const protocol = process.env.NODE_ENV === 'production' ? 'https' : 'http';
    const shortUrl = `${protocol}://${customDomain ?? this.getPlatformDomain()}/${slug}`;

    // Generate QR code if enabled and user has access
    let qrCodeDataURL: string | undefined;
    if (isQRCodeEnabled() && limits.qrCode) {
      try {
        qrCodeDataURL = await generateQRCode(shortUrl);
        logger.info(`QR code generated for link: ${shortUrl}`);
      } catch (error) {
        logger.warn(`QR code generation failed for ${shortUrl}:`, error);
        // Continue without QR code - don't fail link creation
      }
    }

    const link = new Link({
      slug,
      originalUrl: linkData.originalUrl,
      shortUrl,
      userId: userId ? new Types.ObjectId(userId) : undefined,
      domain: customDomain,
      title: linkData.title,
      description: linkData.description,
      tags: linkData.tags || [],
      metadata,
      qrCode: qrCodeDataURL,
      password: linkData.password,
      expiresAt: linkData.expiresAt,
      maxClicks: linkData.maxClicks,
      utm: linkData.utm,
      clicks: 0,
      isActive: true,
    });

    // Only authenticated users have a quota
    if (userId) {
      await this.withReservedSlot(userId, async () => {
        await link.save();
        return true;
      });
    } else {
      await link.save();
    }

    await CacheService.setCachedLink(
      slug,
      { ...link.toObject(), isOwnerBanned: !!user?.isBanned },
      24 * 60 * 60
    );

    logger.info(`Link created: ${shortUrl} by user ${userId}`);
    this.notifyOwner('link.created', link);

    return link;
  }

  async getLinkBySlug(slug: string): Promise<ILinkDocument | null> {
    const startTime = Date.now();
    const link = await Link.findOne({ slug })
      .select('slug originalUrl shortUrl userId domain title description metadata isActive expiresAt maxClicks clicks password moderation.isFlagged')
      .lean();
    const duration = Date.now() - startTime;
    if (duration > 100) {
      logger.warn(`Slow query detected: Link.findOne in getLinkBySlug took ${duration}ms`);
    }

    if (!link) {
      return null;
    }

    await CacheService.setCachedLink(slug, link as unknown as Record<string, unknown>, 24 * 60 * 60);

    // Lean objects bypass the model's serialisation, so drop the hash here
    const { password, ...rest } = link;
    return { ...rest, isPasswordProtected: !!password } as unknown as ILinkDocument;
  }

  async getUserLinks(
    userId: string,
    filters: GetLinksFilters = {}
  ): Promise<PaginatedResponse<ILinkDocument>> {
    const {
      page = 1,
      limit = 20,
      sortBy = 'createdAt',
      order = 'desc',
      search = '',
      tags = [],
      isActive,
      domain,
    } = filters;

    const pageNum = Math.max(1, page);
    const limitNum = Math.min(Math.max(1, limit), 100);
    const skip = (pageNum - 1) * limitNum;

    const query: Record<string, unknown> = { userId: new Types.ObjectId(userId) };

    if (isActive !== undefined) {
      query.isActive = isActive;
    }

    if (domain) {
      query.domain = this.getCustomDomain(domain) ?? {
        $in: [null, PLACEHOLDER_DOMAIN, this.getPlatformDomain().toLowerCase()],
      };
    }

    if (tags.length > 0) {
      query.tags = { $in: tags };
    }

    if (search) {
      const pattern = escapeRegExp(search);
      query.$or = [
        { title: { $regex: pattern, $options: 'i' } },
        { originalUrl: { $regex: pattern, $options: 'i' } },
        { slug: { $regex: pattern, $options: 'i' } },
        { description: { $regex: pattern, $options: 'i' } },
      ];
    }

    const sortOrder = order === 'asc' ? 1 : -1;
    const sortObj: { [key: string]: 1 | -1 } = { [sortBy]: sortOrder };

    const startTime = Date.now();
    const [links, totalItems] = await Promise.all([
      Link.find(query)
        .sort(sortObj)
        .skip(skip)
        .limit(limitNum)
        .select('-password -qrCode -metadata.ogImage')
        .lean(),
      Link.countDocuments(query),
    ]);
    const duration = Date.now() - startTime;
    if (duration > 100) {
      logger.warn(`Slow query detected: Link.find in getUserLinks took ${duration}ms`);
    }

    const totalPages = Math.ceil(totalItems / limitNum);
    const hasNextPage = pageNum < totalPages;
    const hasPreviousPage = pageNum > 1;

    logger.info(`Retrieved ${links.length} links for user ${userId}`);

    return {
      data: (await this.withProtectionFlag(links)) as unknown as ILinkDocument[],
      pagination: {
        currentPage: pageNum,
        totalPages,
        totalItems,
        itemsPerPage: limitNum,
        hasNextPage,
        hasPreviousPage,
      },
    };
  }

  /**
   * Get user links with cursor-based pagination
   * More efficient for large datasets and real-time updates
   * @param userId User ID
   * @param filters Pagination filters with cursor support
   * @returns Cursor-paginated response
   */
  async getUserLinksCursor(
    userId: string,
    filters: GetLinksFilters & { cursor?: string } = {}
  ): Promise<CursorPaginationResult<ILinkDocument>> {
    const {
      cursor,
      limit = 20,
      sortBy = 'createdAt',
      order = 'desc',
      search = '',
      tags = [],
      isActive,
      domain,
    } = filters;

    const limitNum = Math.min(Math.max(1, limit), 100);

    const query: Record<string, unknown> = { userId: new Types.ObjectId(userId) };

    if (isActive !== undefined) {
      query.isActive = isActive;
    }

    if (domain) {
      query.domain = this.getCustomDomain(domain) ?? {
        $in: [null, PLACEHOLDER_DOMAIN, this.getPlatformDomain().toLowerCase()],
      };
    }

    if (tags.length > 0) {
      query.tags = { $in: tags };
    }

    if (search) {
      const pattern = escapeRegExp(search);
      query.$or = [
        { title: { $regex: pattern, $options: 'i' } },
        { originalUrl: { $regex: pattern, $options: 'i' } },
        { slug: { $regex: pattern, $options: 'i' } },
        { description: { $regex: pattern, $options: 'i' } },
      ];
    }

    const options: CursorPaginationOptions = {
      cursor,
      limit: limitNum,
      sortField: sortBy,
      sortOrder: order,
    };

    const startTime = Date.now();
    const result = await paginateWithCursor<ILinkDocument>(
      Link,
      query,
      options
    );
    const duration = Date.now() - startTime;
    if (duration > 100) {
      logger.warn(`Slow query detected: paginateWithCursor in getUserLinksCursor took ${duration}ms`);
    }

    // Apply field selection after pagination
    result.data = result.data.map((link) => {
      const { ogTitle, ogDescription } = link.metadata ?? {};
      const listed: Partial<ILinkDocument> = {
        ...link,
        // Exclude ogImage to reduce payload size
        metadata: link.metadata ? { ogTitle, ogDescription } : undefined,
      };
      delete listed.password;
      delete listed.qrCode;
      return listed as ILinkDocument;
    });

    result.data = await this.withProtectionFlag(result.data);

    logger.info(`Retrieved ${result.data.length} links (cursor-based) for user ${userId}`);

    return result;
  }

  /**
   * The QR code of a link, as a PNG data URL. Whether the owner may have it depends on
   * their plan today, not on the plan the link was created with: a missing code is drawn
   * and stored on first use, and a stored one is withheld after a downgrade.
   */
  async getQrCode(linkId: string, userId: string): Promise<{ qrCode: string; slug: string }> {
    const link = await this.getLinkById(linkId, userId);

    if (!isQRCodeEnabled()) {
      throw new AppError('QR code generation is disabled on this server', 503);
    }

    const user = await User.findById(userId).select('plan.type').lean();
    if (!this.getPlanLimits(user?.plan?.type ?? 'free').qrCode) {
      const error = new ForbiddenError(
        'QR code is not available for this link. Please upgrade to Pro or higher plan.'
      );
      error.code = 'QR_NOT_AVAILABLE';
      throw error;
    }

    if (link.qrCode) {
      return { qrCode: link.qrCode, slug: link.slug };
    }

    const drawn = await generateQRCode(link.shortUrl);
    // Only the first of several concurrent requests stores its code; all serve that one
    const { matchedCount } = await Link.updateOne(
      { _id: linkId, qrCode: { $in: [null, ''] } },
      { $set: { qrCode: drawn } },
      { timestamps: false }
    );
    const stored = matchedCount
      ? drawn
      : (await Link.findById(linkId).select('qrCode').lean())?.qrCode;
    await CacheService.invalidateLinkByIdCache(linkId);

    return { qrCode: stored || drawn, slug: link.slug };
  }

  async getLinkById(linkId: string, userId: string): Promise<ILinkDocument> {
    if (!mongoose.Types.ObjectId.isValid(linkId)) {
      throw new ValidationError('Invalid link ID format');
    }

    const cacheKey = CacheService.linkByIdKey(linkId);
    const redis = getRedisClient();

    // Try to get from cache if Redis is available
    if (redis && redis.isReady) {
      const cachedLink = await redis.get(cacheKey);

      if (cachedLink && typeof cachedLink === 'string') {
        const link = JSON.parse(cachedLink) as ILinkDocument;

        if (link.userId?.toString() !== userId) {
          throw new ForbiddenError('You do not have permission to access this link');
        }

        logger.debug(`Link ${linkId} retrieved from cache`);
        return link;
      }
    }

    const startTime = Date.now();
    const found = await Link.findById(linkId)
      .select('-password')
      .lean();
    const duration = Date.now() - startTime;
    if (duration > 100) {
      logger.warn(`Slow query detected: Link.findById in getLinkById took ${duration}ms`);
    }

    if (!found) {
      throw new NotFoundError('Link not found');
    }

    if (found.userId?.toString() !== userId) {
      throw new ForbiddenError('You do not have permission to access this link');
    }

    const [link] = await this.withProtectionFlag([found]);

    // Cache if Redis is available
    if (redis && redis.isReady) {
      await redis.set(cacheKey, JSON.stringify(link), {
        EX: this.CACHE_TTL,
      });
    }

    logger.info(`Link ${linkId} retrieved for user ${userId}`);
    return link as unknown as ILinkDocument;
  }

  async updateLink(
    linkId: string,
    userId: string,
    updateData: LinkUpdateData
  ): Promise<ILinkDocument> {
    if (!mongoose.Types.ObjectId.isValid(linkId)) {
      throw new ValidationError('Invalid link ID format');
    }

    const link = await Link.findById(linkId).select('+password');

    if (!link) {
      throw new NotFoundError('Link not found');
    }

    if (link.userId?.toString() !== userId) {
      throw new ForbiddenError('You do not have permission to update this link');
    }

    const previousSlug = link.slug;

    if (updateData.title !== undefined) link.title = updateData.title;
    if (updateData.description !== undefined) link.description = updateData.description;
    if (updateData.tags !== undefined) link.tags = updateData.tags;
    if (updateData.expiresAt !== undefined) link.expiresAt = updateData.expiresAt || undefined;
    if (updateData.maxClicks !== undefined) link.maxClicks = updateData.maxClicks || undefined;
    if (updateData.metadata) {
      link.metadata = {
        ...link.metadata,
        ...updateData.metadata,
      };
    }

    let { isActive } = updateData;
    if (link.deactivatedByExpiry) {
      if (isActive !== undefined) {
        link.deactivatedByExpiry = undefined; // From now on it is the owner's decision
      } else if (updateData.expiresAt !== undefined && !link.isExpired()) {
        isActive = true;
      }
    }

    if (typeof isActive === 'boolean' && isActive !== link.isActive) {
      await this.setActive(link, isActive, userId, () => link.save());
    } else {
      await link.save();
    }
    await this.invalidateCache(linkId, previousSlug, link.slug);

    logger.info(`Link ${linkId} updated by user ${userId}`);
    this.notifyOwner('link.updated', link);
    return link;
  }

  async deleteLink(linkId: string, userId: string, hardDelete = false): Promise<void> {
    if (!mongoose.Types.ObjectId.isValid(linkId)) {
      throw new ValidationError('Invalid link ID format');
    }

    const link = await Link.findById(linkId);

    if (!link) {
      throw new NotFoundError('Link not found');
    }

    if (link.userId?.toString() !== userId) {
      throw new ForbiddenError('You do not have permission to delete this link');
    }

    let isDeleted: boolean;
    if (hardDelete) {
      const deleted = await Link.findByIdAndDelete(linkId);
      isDeleted = !!deleted;
      if (deleted?.isActive) {
        await this.adjustLinkCount(userId, -1);
      }
      await Analytics.deleteMany({ linkId: new Types.ObjectId(linkId) });
      logger.info(`Link ${linkId} hard deleted by user ${userId}`);
    } else {
      isDeleted = await this.setActive(link, false, userId);
      logger.info(`Link ${linkId} soft deleted by user ${userId}`);
    }

    await this.invalidateCache(linkId, link.slug);
    await CacheService.invalidateUserAnalyticsCache(userId);
    if (isDeleted) {
      this.notifyOwner('link.deleted', link, { permanent: hardDelete });
    }
  }

  async bulkDeleteLinks(
    linkIds: string[],
    userId: string,
    hardDelete = false
  ): Promise<number> {
    const validIds = linkIds.filter((id) => mongoose.Types.ObjectId.isValid(id));

    if (validIds.length === 0) {
      throw new ValidationError('No valid link IDs provided');
    }

    const startTime = Date.now();
    const links = await Link.find({
      _id: { $in: validIds.map((id) => new Types.ObjectId(id)) },
      userId: new Types.ObjectId(userId),
    })
      .select(WEBHOOK_LINK_FIELDS.join(' '))
      .lean();
    const duration = Date.now() - startTime;
    if (duration > 100) {
      logger.warn(`Slow query detected: Link.find in bulkDeleteLinks took ${duration}ms`);
    }

    if (links.length === 0) {
      throw new NotFoundError('No links found or you do not have permission');
    }

    const linkIdsToDelete = links.map((link) => link._id);

    let deletedCount = 0;
    let deactivatedCount = 0; // Only active links are in the user's link count

    if (hardDelete) {
      const active = await Link.deleteMany({ _id: { $in: linkIdsToDelete }, isActive: true });
      const inactive = await Link.deleteMany({ _id: { $in: linkIdsToDelete } });

      deactivatedCount = active.deletedCount || 0;
      deletedCount = deactivatedCount + (inactive.deletedCount || 0);

      await Analytics.deleteMany({
        linkId: { $in: linkIdsToDelete },
      });

      logger.info(`${deletedCount} links hard deleted by user ${userId}`);
    } else {
      const result = await Link.updateMany(
        { _id: { $in: linkIdsToDelete }, isActive: true },
        { $set: { isActive: false } }
      );

      deactivatedCount = result.modifiedCount || 0;
      deletedCount = deactivatedCount;

      logger.info(`${deletedCount} links soft deleted by user ${userId}`);
    }

    await Promise.all(
      links.map((link) => this.invalidateCache(String(link._id), link.slug))
    );
    await CacheService.invalidateUserAnalyticsCache(userId);

    await this.adjustLinkCount(userId, -deactivatedCount);

    for (const link of links) {
      // Links that were already inactive are not deleted (again) by a soft delete
      if (hardDelete || link.isActive) {
        this.notifyOwner(
          'link.deleted',
          { ...link, isActive: hardDelete && link.isActive },
          { permanent: hardDelete }
        );
      }
    }

    return deletedCount;
  }

  async toggleLinkStatus(linkId: string, userId: string): Promise<ILinkDocument> {
    if (!mongoose.Types.ObjectId.isValid(linkId)) {
      throw new ValidationError('Invalid link ID format');
    }

    const link = await Link.findById(linkId).select('+password');

    if (!link) {
      throw new NotFoundError('Link not found');
    }

    if (link.userId?.toString() !== userId) {
      throw new ForbiddenError('You do not have permission to modify this link');
    }

    await this.setActive(link, !link.isActive, userId);

    await this.invalidateCache(linkId, link.slug);

    logger.info(
      `Link ${linkId} status toggled to ${link.isActive} by user ${userId}`
    );
    return link;
  }

  async getLinkAnalyticsSummary(
    linkId: string,
    userId: string,
    startDate?: Date,
    endDate?: Date
  ): Promise<AnalyticsSummary> {
    if (!mongoose.Types.ObjectId.isValid(linkId)) {
      throw new ValidationError('Invalid link ID format');
    }

    const startTime = Date.now();
    const link = await Link.findById(linkId)
      .select('userId')
      .lean();
    const duration = Date.now() - startTime;
    if (duration > 100) {
      logger.warn(`Slow query detected: Link.findById in getLinkAnalyticsSummary took ${duration}ms`);
    }

    if (!link) {
      throw new NotFoundError('Link not found');
    }

    if (link.userId?.toString() !== userId) {
      throw new ForbiddenError('You do not have permission to view analytics for this link');
    }

    const dateQuery: Record<string, unknown> = { linkId: new Types.ObjectId(linkId) };

    if (startDate || endDate) {
      dateQuery.timestamp = {};
      if (startDate) (dateQuery.timestamp as Record<string, unknown>).$gte = startDate;
      if (endDate) (dateQuery.timestamp as Record<string, unknown>).$lte = endDate;
    }

    const analyticsStartTime = Date.now();
    const analyticsData = await Analytics.find(dateQuery)
      .select('ip location device browser referrer timestamp')
      .lean();
    const analyticsDuration = Date.now() - analyticsStartTime;
    if (analyticsDuration > 100) {
      logger.warn(`Slow query detected: Analytics.find in getLinkAnalyticsSummary took ${analyticsDuration}ms`);
    }

    const totalClicks = analyticsData.length;

    const uniqueVisitors = new Set(analyticsData.map((a) => a.ip)).size;

    const countryCounts: Record<string, number> = {};
    analyticsData.forEach((a) => {
      const country = a.location?.country || 'Unknown';
      countryCounts[country] = (countryCounts[country] || 0) + 1;
    });
    const topCountries = Object.entries(countryCounts)
      .map(([country, count]) => ({ country, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    const deviceCounts: Record<string, number> = {};
    analyticsData.forEach((a) => {
      const device = a.device?.type || 'unknown';
      deviceCounts[device] = (deviceCounts[device] || 0) + 1;
    });
    const topDevices = Object.entries(deviceCounts)
      .map(([device, count]) => ({ device, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    const browserCounts: Record<string, number> = {};
    analyticsData.forEach((a) => {
      const browser = a.browser?.name || 'Unknown';
      browserCounts[browser] = (browserCounts[browser] || 0) + 1;
    });
    const topBrowsers = Object.entries(browserCounts)
      .map(([browser, count]) => ({ browser, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    const referrerCounts: Record<string, number> = {};
    analyticsData.forEach((a) => {
      const referrer = a.referrer?.domain || 'Direct';
      referrerCounts[referrer] = (referrerCounts[referrer] || 0) + 1;
    });
    const topReferrers = Object.entries(referrerCounts)
      .map(([referrer, count]) => ({ referrer, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    const clicksByDateMap: Record<string, number> = {};
    analyticsData.forEach((a) => {
      const date = new Date(a.timestamp).toISOString().split('T')[0];
      clicksByDateMap[date] = (clicksByDateMap[date] || 0) + 1;
    });
    const clicksByDate = Object.entries(clicksByDateMap)
      .map(([date, count]) => ({ date, count }))
      .sort((a, b) => a.date.localeCompare(b.date));

    logger.info(`Analytics summary generated for link ${linkId}`);

    return {
      totalClicks,
      uniqueVisitors,
      topCountries,
      topDevices,
      topBrowsers,
      topReferrers,
      clicksByDate,
    };
  }

  /**
   * Get all unique tags for a user's links
   * @param userId - User ID
   * @returns Array of unique tags
   */
  async getUserTags(userId: string): Promise<string[]> {
    // Use aggregation to get unique tags
    const result = await Link.aggregate([
      {
        $match: {
          userId: new Types.ObjectId(userId),
          isActive: true,
        },
      },
      {
        $unwind: '$tags',
      },
      {
        $group: {
          _id: '$tags',
        },
      },
      {
        $sort: { _id: 1 },
      },
    ]);

    const tags = result.map((item) => item._id).filter((tag) => tag && tag.trim());

    logger.info(`Retrieved ${tags.length} unique tags for user ${userId}`);

    return tags;
  }

  /** Host (and port) of the platform's own short links */
  private getPlatformDomain(): string {
    if (process.env.SHORT_DOMAIN) return process.env.SHORT_DOMAIN;
    // Use backend URL for redirects (PORT 5000), not frontend URL (PORT 3000)
    return process.env.NODE_ENV === 'production'
      ? process.env.BACKEND_URL?.replace(/^https?:\/\//, '') || 'localhost'
      : `localhost:${process.env.PORT || '5000'}`;
  }

  /**
   * The requested custom domain, normalised like the Domain model does, or undefined if the
   * link goes under the platform's own domain
   */
  private getCustomDomain(requested: unknown): string | undefined {
    if (requested === undefined || requested === null || requested === '') return undefined;
    if (typeof requested !== 'string') {
      throw new ValidationError('Domain must be a string');
    }
    const hostname = requested.trim().toLowerCase();
    // Older clients send the placeholder for "no custom domain"
    const platformHosts = ['', PLACEHOLDER_DOMAIN, this.getPlatformDomain().toLowerCase()];
    return platformHosts.includes(hostname) ? undefined : hostname;
  }

  /** Links may only be published under a verified, active domain of their owner */
  private async assertMayUseDomain(hostname: string, userId: string | null): Promise<void> {
    const domain = await Domain.findOne({ domain: hostname })
      .select('userId isVerified isActive')
      .lean();
    if (domain && domain.userId?.toString() !== userId) {
      throw new ForbiddenError('You do not have permission to use this domain');
    }
    if (!domain?.isVerified || !domain.isActive) {
      throw new ValidationError('This domain is not one of your verified, active domains');
    }
  }

  /**
   * Switch off active links that have expired and give their owners the slot back; for one
   * user, or for everyone. The conditional update lets exactly one caller release each
   * link. The links keep answering 410 "expired", and extending one switches it on again.
   */
  async releaseExpiredLinks(userId?: string): Promise<number> {
    const isStillCounted = {
      isActive: true,
      expiresAt: { $lte: new Date() },
      ...(userId && { userId: new Types.ObjectId(userId) }),
    };

    let released = 0;
    for (;;) {
      const links = await Link.find(isStillCounted).select('userId').limit(100).lean();
      if (links.length === 0) return released;

      for (const link of links) {
        const { modifiedCount } = await Link.updateOne(
          { ...isStillCounted, _id: link._id },
          { $set: { isActive: false, deactivatedByExpiry: true } }
        );
        if (modifiedCount === 0) continue;
        released += 1;
        if (link.userId) {
          await this.adjustLinkCount(link.userId.toString(), -1);
        }
        await this.invalidateCache(String(link._id));
      }
      const ownerIds = new Set(links.flatMap((link) => (link.userId ? [String(link.userId)] : [])));
      await Promise.all([...ownerIds].map((id) => CacheService.invalidateUserLinksCache(id)));
    }
  }

  /**
   * Tell clients which links have a password, without loading any hash
   */
  private async withProtectionFlag<T extends { _id?: unknown }>(links: T[]): Promise<T[]> {
    if (links.length === 0) return links;
    const protectedIds = await Link.distinct('_id', {
      _id: { $in: links.map((link) => link._id) },
      password: { $nin: [null, ''] },
    });
    const lookup = new Set(protectedIds.map(String));
    return links.map((link) => ({ ...link, isPasswordProtected: lookup.has(String(link._id)) }));
  }

  /**
   * Adjust the user's link count, which is the number of their ACTIVE links.
   * Atomic, and never goes below zero. With a `limit`, only applies while the count is
   * below it. Returns whether it was applied.
   */
  private async adjustLinkCount(userId: string, delta: number, limit = Infinity): Promise<boolean> {
    if (delta === 0) return true;
    const belowLimit =
      limit === Infinity ? {} : { 'quota.linksCreated': { $not: { $gte: limit } } };
    const result = await User.updateOne({ _id: userId, ...belowLimit }, [
      {
        $set: {
          'quota.linksCreated': {
            $max: [0, { $add: [{ $ifNull: ['$quota.linksCreated', 0] }, delta] }],
          },
        },
      },
    ]);
    return result.matchedCount > 0;
  }

  /**
   * Run a write that adds an active link, within the plan limit. The slot is taken before
   * the write, in one conditional update, so simultaneous requests cannot share the last
   * one. It is given back if the write fails or reports that it added no active link.
   */
  private async withReservedSlot(userId: string, write: () => Promise<boolean>): Promise<boolean> {
    const user = await User.findById(userId).select('plan.type').lean();
    if (!user) {
      throw new NotFoundError('User not found');
    }
    const { linksLimit } = this.getPlanLimits(user.plan.type);
    if (!(await this.adjustLinkCount(userId, 1, linksLimit))) {
      throw new ForbiddenError(
        `You have reached your plan limit of ${linksLimit} links. Please upgrade your plan to add more active links.`
      );
    }

    let isUsed = false;
    try {
      isUsed = await write();
    } finally {
      if (!isUsed) {
        await this.adjustLinkCount(userId, -1);
      }
    }
    return isUsed;
  }

  /**
   * Change a link's status and keep the owner's link count in step; activating consumes
   * quota just like creating. The filter on the current status makes concurrent requests
   * count a transition only once. `before` runs first, once a slot is reserved.
   * Returns whether the status changed.
   */
  private async setActive(
    link: ILinkDocument,
    isActive: boolean,
    userId: string,
    before?: () => Promise<unknown>
  ): Promise<boolean> {
    const write = async (): Promise<boolean> => {
      await before?.();
      const result = await Link.updateOne(
        { _id: link._id, isActive: !isActive },
        { $set: { isActive }, $unset: { deactivatedByExpiry: 1 } }
      );
      link.isActive = isActive;
      return result.modifiedCount > 0;
    };

    if (isActive) {
      return this.withReservedSlot(userId, write);
    }
    const isChanged = await write();
    if (isChanged) {
      await this.adjustLinkCount(userId, -1);
    }
    return isChanged;
  }

  /**
   * Tell the owner's webhooks about a change that has been saved. Runs in the background:
   * it can neither delay nor fail the request. Anonymous links have nobody to tell.
   */
  private notifyOwner(
    event: 'link.created' | 'link.updated' | 'link.deleted',
    link: WebhookLink,
    details: Record<string, unknown> = {}
  ): void {
    if (!link.userId) return;
    const ownerId = link.userId.toString();
    const data: Record<string, unknown> = { id: String(link._id) };
    for (const field of WEBHOOK_LINK_FIELDS) {
      if (field !== 'userId') data[field] = link[field];
    }

    const send = async (): Promise<void> => {
      try {
        await webhookService.triggerWebhooks(ownerId, event, { link: data, ...details });
      } catch (error) {
        logger.error(`Could not trigger ${event} webhooks:`, error);
      }
    };
    void send();
  }

  /**
   * Drop both cached copies of a link: the API copy (by id) and the redirect copy (by slug)
   */
  private async invalidateCache(linkId: string, ...slugs: string[]): Promise<void> {
    await Promise.all([
      CacheService.invalidateLinkByIdCache(linkId),
      ...[...new Set(slugs)].map((slug) => CacheService.invalidateLinkCache(slug)),
    ]);
  }
}

export const linkService = new LinkService();
