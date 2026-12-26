import { Types } from 'mongoose';
import { Response } from 'express';
import Analytics, { IAnalyticsDocument } from '../models/analytics.model';
import Link from '../models/link.model';
import User from '../models/user.model';
import { CacheService } from './cache.service';
import { getEffectivePlan } from './planSeed.service';
import { logger } from '../utils/logger';
import { ForbiddenError, NotFoundError } from '../utils/errorHandler';
import { getRedisClient } from '../config/redis';
import { dailyVisitorsKey } from '../utils/analytics.utils';
import crypto from 'crypto';

/**
 * Analytics Service - Comprehensive analytics aggregation and reporting
 * Provides high-performance analytics with MongoDB aggregation pipelines and Redis caching.
 * Every answer is cached for at most a minute (CacheService.cacheAnalytics), which is how
 * long a new click can take to show up.
 */

/**
 * Interface for analytics filters
 */
export interface AnalyticsFilters {
  startDate?: Date;
  endDate?: Date;
  page?: number;
  limit?: number;
}

/**
 * Interface for timeline stats
 */
export interface TimelineStats {
  period: string;
  clicks: number;
  uniqueVisitors?: number;
}

/**
 * Generate cache key with hash of filters
 */
function generateCacheKey(type: string, identifier: string, filters?: Record<string, unknown>): string {
  let key = `${type}:${identifier}`;

  if (filters && Object.keys(filters).length > 0) {
    const filterHash = crypto
      .createHash('md5')
      .update(JSON.stringify(filters))
      .digest('hex')
      .substring(0, 8);
    key += `:${filterHash}`;
  }

  return key;
}

/**
 * Build date filter for MongoDB queries
 */
function buildDateFilter(startDate?: Date, endDate?: Date): Record<string, unknown> {
  const dateFilter: Record<string, Date> = {};

  if (startDate || endDate) {
    if (startDate) dateFilter.$gte = startDate;
    if (endDate) dateFilter.$lte = endDate;
    return { timestamp: dateFilter };
  }

  return {};
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The history of clicks that the plan of a user includes */
export interface RetentionWindow {
  /** Days of history in the plan */
  days: number;
  /** The first moment that the plan includes */
  earliestDate: Date;
}

/**
 * How far back the analytics of a user go: the days of their plan before today, counted
 * in whole UTC days. The start of a day is a stable limit: a request for "the last 30
 * days" is not cut by the seconds it took to arrive, and answers can be cached under it.
 * Older clicks stay stored, so a larger plan shows them again.
 */
export async function getRetentionWindow(userId: string, now: Date = new Date()): Promise<RetentionWindow> {
  const user = await User.findById(userId).select('plan').lean();
  const days = getEffectivePlan(user ?? {}, now).limits.analyticsRetentionDays;
  const today = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  return {
    days,
    earliestDate: Number.isFinite(days) ? new Date(today - days * DAY_MS) : new Date(0),
  };
}

/** Time limit for counting visitors; the query itself is backed by an index on its filter */
const VISITOR_QUERY_TIMEOUT_MS = 10000;

/** Distinct hashed IPs among the stored clicks. Grouped, so that no list is loaded. */
async function countRecordedVisitors(match: Record<string, unknown>): Promise<number> {
  const rows = await Analytics.aggregate(
    [{ $match: match }, { $group: { _id: '$ip' } }, { $count: 'visitors' }],
    { maxTimeMS: VISITOR_QUERY_TIMEOUT_MS }
  );
  return rows[0]?.visitors ?? 0;
}

/**
 * Unique visitors of a link: distinct hashed IPs within the range. The stored clicks are
 * the reference. Click tracking mirrors each day's visitors in Redis, and that set gives
 * the same answer when all of the link's clicks in the range are from today.
 */
async function countUniqueVisitors(linkId: string, startDate?: Date, endDate?: Date): Promise<number> {
  const id = new Types.ObjectId(linkId);
  const now = new Date();
  const today = new Date(new Date(now).setUTCHours(0, 0, 0, 0));
  const redis = getRedisClient();

  if (redis?.isReady && (!startDate || startDate <= today) && (!endDate || endDate >= now)) {
    try {
      const count = await redis.sCard(dailyVisitorsKey(id.toString(), now));
      const isComplete =
        count > 0 &&
        !(await Analytics.exists({
          linkId: id,
          timestamp: { $lt: today, ...(startDate && { $gte: startDate }) },
        }));
      if (isComplete) return count;
    } catch (error) {
      logger.warn('Could not read visitors from Redis, counting stored clicks:', error);
    }
  }

  return countRecordedVisitors({ linkId: id, ...buildDateFilter(startDate, endDate) });
}

/**
 * Verify user owns the link
 */
async function verifyLinkOwnership(linkId: string, userId: string): Promise<void> {
  const startTime = Date.now();
  const link = await Link.findById(linkId)
    .select('userId')
    .lean();
  const duration = Date.now() - startTime;
  if (duration > 100) {
    logger.warn(`Slow query detected: Link.findById in verifyLinkOwnership took ${duration}ms`);
  }

  if (!link) {
    throw new NotFoundError('Link not found');
  }

  if (link.userId?.toString() !== userId) {
    throw new ForbiddenError('You do not have permission to access analytics for this link');
  }
}

/**
 * Get raw analytics events for a link with pagination
 */
export async function getAnalyticsByLink(
  linkId: string,
  userId: string,
  filters: AnalyticsFilters = {}
): Promise<{
  data: IAnalyticsDocument[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}> {
  // Verify ownership
  await verifyLinkOwnership(linkId, userId);

  const { startDate, endDate, page = 1, limit = 100 } = filters;

  // Build query
  const query: Record<string, unknown> = { linkId: new Types.ObjectId(linkId) };
  Object.assign(query, buildDateFilter(startDate, endDate));

  // Get total count
  const total = await Analytics.countDocuments(query);

  // Get paginated analytics
  const queryStartTime = Date.now();
  const data = await Analytics.find(query)
    .sort({ timestamp: -1 })
    .skip((page - 1) * limit)
    .limit(limit)
    .select('timestamp ip location device browser os referrer utm')
    .lean()
    .exec();
  const queryDuration = Date.now() - queryStartTime;
  if (queryDuration > 100) {
    logger.warn(`Slow query detected: Analytics.find in getAnalyticsByLink took ${queryDuration}ms`);
  }

  const totalPages = Math.ceil(total / limit);

  logger.debug(`Retrieved ${data.length} analytics events for link ${linkId}`);

  return {
    data: data as unknown as IAnalyticsDocument[],
    total,
    page,
    limit,
    totalPages,
  };
}

/**
 * Analytics summary interface
 */
interface AnalyticsSummary {
  totalClicks: number;
  uniqueVisitors: number;
  clicksByDate: Array<{ date: string; clicks: number }>;
  topCountries: Array<{ country: string; countryCode: string; clicks: number; percentage: number }>;
  topDevices: Array<{ device: string; clicks: number; percentage: number }>;
  topBrowsers: Array<{ browser: string; clicks: number; percentage: number }>;
  topOS: Array<{ os: string; clicks: number; percentage: number }>;
  topReferrers: Array<{ referrer: string; type: string; clicks: number; percentage: number }>;
  referrerTypeBreakdown: Array<{ type: string; clicks: number; percentage: number }>;
  dateRange: {
    startDate: Date | null;
    endDate: Date | null;
  };
}

/**
 * Get aggregated analytics summary for a link
 */
export async function getAnalyticsSummary(
  linkId: string,
  userId: string,
  startDate?: Date,
  endDate?: Date
): Promise<AnalyticsSummary> {
  // Verify ownership
  await verifyLinkOwnership(linkId, userId);

  // Check cache
  const cacheKey = generateCacheKey('summary', linkId, { startDate, endDate });
  const cached = await CacheService.getCachedAnalytics(cacheKey);
  if (cached) {
    logger.debug(`Cache HIT for analytics summary: ${linkId}`);
    return cached as unknown as AnalyticsSummary;
  }

  logger.debug(`Cache MISS for analytics summary: ${linkId}`);

  const matchStage: Record<string, unknown> = { linkId: new Types.ObjectId(linkId) };
  Object.assign(matchStage, buildDateFilter(startDate, endDate));

  // Get total clicks
  const countStartTime = Date.now();
  const totalClicks = await Analytics.countDocuments(matchStage);
  const countDuration = Date.now() - countStartTime;
  if (countDuration > 100) {
    logger.warn(`Slow query detected: Analytics.countDocuments in getAnalyticsSummary took ${countDuration}ms`);
  }

  const uniqueVisitors = await countUniqueVisitors(linkId, startDate, endDate);

  // Get clicks by date (daily breakdown)
  const clicksDateStartTime = Date.now();
  const clicksByDate = await Analytics.aggregate([
    { $match: matchStage },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$timestamp' } },
        clicks: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
    { $project: { date: '$_id', clicks: 1, _id: 0 } },
  ]);
  const clicksDateDuration = Date.now() - clicksDateStartTime;
  if (clicksDateDuration > 100) {
    logger.warn(`Slow query detected: Analytics.aggregate (clicksByDate) took ${clicksDateDuration}ms`);
  }

  // Get top 10 countries (optimized with early $match)
  const countriesStartTime = Date.now();
  const topCountries = await Analytics.aggregate([
    { $match: { ...matchStage, 'location.country': { $ne: null } } },
    {
      $group: {
        _id: '$location.country',
        clicks: { $sum: 1 },
        countryCode: { $first: '$location.countryCode' },
      },
    },
    { $sort: { clicks: -1 } },
    { $limit: 10 },
    {
      $project: {
        country: '$_id',
        countryCode: 1,
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);
  const countriesDuration = Date.now() - countriesStartTime;
  if (countriesDuration > 100) {
    logger.warn(`Slow query detected: Analytics.aggregate (topCountries) took ${countriesDuration}ms`);
  }

  // Get top 10 devices
  const topDevices = await Analytics.aggregate([
    { $match: matchStage },
    { $group: { _id: '$device.type', clicks: { $sum: 1 } } },
    { $sort: { clicks: -1 } },
    { $limit: 10 },
    {
      $project: {
        device: '$_id',
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);

  // Get top 10 browsers
  const topBrowsers = await Analytics.aggregate([
    { $match: matchStage },
    { $match: { 'browser.name': { $ne: null } } },
    { $group: { _id: '$browser.name', clicks: { $sum: 1 } } },
    { $sort: { clicks: -1 } },
    { $limit: 10 },
    {
      $project: {
        browser: '$_id',
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);

  // Get top 10 operating systems
  const topOS = await Analytics.aggregate([
    { $match: matchStage },
    { $match: { 'os.name': { $ne: null } } },
    { $group: { _id: '$os.name', clicks: { $sum: 1 } } },
    { $sort: { clicks: -1 } },
    { $limit: 10 },
    {
      $project: {
        os: '$_id',
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);

  // Get top 10 referrers
  const topReferrers = await Analytics.aggregate([
    { $match: matchStage },
    { $match: { 'referrer.domain': { $ne: null } } },
    {
      $group: {
        _id: '$referrer.domain',
        clicks: { $sum: 1 },
        type: { $first: '$referrer.type' },
      },
    },
    { $sort: { clicks: -1 } },
    { $limit: 10 },
    {
      $project: {
        referrer: '$_id',
        type: 1,
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);

  // Get referrer type breakdown
  const referrerTypeBreakdown = await Analytics.aggregate([
    { $match: matchStage },
    { $group: { _id: '$referrer.type', clicks: { $sum: 1 } } },
    { $sort: { clicks: -1 } },
    {
      $project: {
        type: '$_id',
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);

  const summary = {
    totalClicks,
    uniqueVisitors,
    clicksByDate,
    topCountries,
    topDevices,
    topBrowsers,
    topOS,
    topReferrers,
    referrerTypeBreakdown,
    dateRange: {
      startDate: startDate || null,
      endDate: endDate || null,
    },
  };

  // Cache the result
  await CacheService.cacheAnalytics(cacheKey, summary);

  return summary;
}

/**
 * Geographic stats interface
 */
interface GeographicStats {
  totalClicks: number;
  clicksByCountry: Array<{
    country: string;
    countryCode: string;
    clicks: number;
    coordinates: { latitude: number | null; longitude: number | null };
    percentage: number;
  }>;
  clicksByRegion: Array<{
    country: string;
    region: string;
    clicks: number;
    percentage: number;
  }>;
  clicksByCity: Array<{
    country: string;
    region: string;
    city: string;
    clicks: number;
    percentage: number;
  }>;
  dateRange: {
    startDate: Date | null;
    endDate: Date | null;
  };
}

/**
 * Get geographic analytics for a link
 */
export async function getGeographicStats(
  linkId: string,
  userId: string,
  startDate?: Date,
  endDate?: Date
): Promise<GeographicStats> {
  // Verify ownership
  await verifyLinkOwnership(linkId, userId);

  // Check cache
  const cacheKey = generateCacheKey('geographic', linkId, { startDate, endDate });
  const cached = await CacheService.getCachedAnalytics(cacheKey);
  if (cached) {
    logger.debug(`Cache HIT for geographic analytics: ${linkId}`);
    return cached as unknown as GeographicStats;
  }

  logger.debug(`Cache MISS for geographic analytics: ${linkId}`);

  const matchStage: Record<string, unknown> = { linkId: new Types.ObjectId(linkId) };
  Object.assign(matchStage, buildDateFilter(startDate, endDate));

  const totalClicks = await Analytics.countDocuments(matchStage);

  // Clicks by country with coordinates (optimized with early $match)
  const countryStartTime = Date.now();
  const clicksByCountry = await Analytics.aggregate([
    { $match: { ...matchStage, 'location.country': { $ne: null } } },
    {
      $group: {
        _id: '$location.country',
        clicks: { $sum: 1 },
        countryCode: { $first: '$location.countryCode' },
        latitude: { $first: '$location.latitude' },
        longitude: { $first: '$location.longitude' },
      },
    },
    { $sort: { clicks: -1 } },
    {
      $project: {
        country: '$_id',
        countryCode: 1,
        clicks: 1,
        coordinates: {
          latitude: '$latitude',
          longitude: '$longitude',
        },
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);
  const countryDuration = Date.now() - countryStartTime;
  if (countryDuration > 100) {
    logger.warn(`Slow query detected: Analytics.aggregate (clicksByCountry) took ${countryDuration}ms`);
  }

  // Clicks by region (optimized with early $match)
  const clicksByRegion = await Analytics.aggregate([
    { $match: { ...matchStage, 'location.region': { $ne: null } } },
    {
      $group: {
        _id: {
          country: '$location.country',
          region: '$location.region',
        },
        clicks: { $sum: 1 },
      },
    },
    { $sort: { clicks: -1 } },
    { $limit: 20 },
    {
      $project: {
        country: '$_id.country',
        region: '$_id.region',
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);

  // Clicks by city (optimized with early $match)
  const clicksByCity = await Analytics.aggregate([
    { $match: { ...matchStage, 'location.city': { $ne: null } } },
    {
      $group: {
        _id: {
          country: '$location.country',
          region: '$location.region',
          city: '$location.city',
        },
        clicks: { $sum: 1 },
      },
    },
    { $sort: { clicks: -1 } },
    { $limit: 20 },
    {
      $project: {
        country: '$_id.country',
        region: '$_id.region',
        city: '$_id.city',
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);

  const geoStats = {
    totalClicks,
    clicksByCountry,
    clicksByRegion,
    clicksByCity,
    dateRange: {
      startDate: startDate || null,
      endDate: endDate || null,
    },
  };

  // Cache the result
  await CacheService.cacheAnalytics(cacheKey, geoStats);

  return geoStats;
}

/**
 * Device stats interface
 */
interface DeviceStats {
  totalClicks: number;
  deviceTypeBreakdown: Array<{ deviceType: string; clicks: number; percentage: number }>;
  topDeviceBrands: Array<{ brand: string; clicks: number; percentage: number }>;
  topDeviceModels: Array<{ model: string; brand: string; clicks: number; percentage: number }>;
  osDistribution: Array<{ os: string; clicks: number; percentage: number }>;
  browserDistribution: Array<{ browser: string; clicks: number; percentage: number }>;
  dateRange: {
    startDate: Date | null;
    endDate: Date | null;
  };
}

/**
 * Get device analytics for a link
 */
export async function getDeviceStats(
  linkId: string,
  userId: string,
  startDate?: Date,
  endDate?: Date
): Promise<DeviceStats> {
  // Verify ownership
  await verifyLinkOwnership(linkId, userId);

  // Check cache
  const cacheKey = generateCacheKey('device', linkId, { startDate, endDate });
  const cached = await CacheService.getCachedAnalytics(cacheKey);
  if (cached) {
    logger.debug(`Cache HIT for device analytics: ${linkId}`);
    return cached as unknown as DeviceStats;
  }

  logger.debug(`Cache MISS for device analytics: ${linkId}`);

  const matchStage: Record<string, unknown> = { linkId: new Types.ObjectId(linkId) };
  Object.assign(matchStage, buildDateFilter(startDate, endDate));

  const totalClicks = await Analytics.countDocuments(matchStage);

  // Device type breakdown
  const deviceTypeBreakdown = await Analytics.aggregate([
    { $match: matchStage },
    { $group: { _id: '$device.type', clicks: { $sum: 1 } } },
    { $sort: { clicks: -1 } },
    {
      $project: {
        deviceType: '$_id',
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);

  // Top device brands
  const topDeviceBrands = await Analytics.aggregate([
    { $match: matchStage },
    { $match: { 'device.brand': { $ne: null } } },
    { $group: { _id: '$device.brand', clicks: { $sum: 1 } } },
    { $sort: { clicks: -1 } },
    { $limit: 10 },
    {
      $project: {
        brand: '$_id',
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);

  // Top device models
  const topDeviceModels = await Analytics.aggregate([
    { $match: matchStage },
    { $match: { 'device.model': { $ne: null } } },
    {
      $group: {
        _id: '$device.model',
        clicks: { $sum: 1 },
        brand: { $first: '$device.brand' },
      },
    },
    { $sort: { clicks: -1 } },
    { $limit: 10 },
    {
      $project: {
        model: '$_id',
        brand: 1,
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);

  // OS distribution
  const osDistribution = await Analytics.aggregate([
    { $match: matchStage },
    { $match: { 'os.name': { $ne: null } } },
    { $group: { _id: '$os.name', clicks: { $sum: 1 } } },
    { $sort: { clicks: -1 } },
    {
      $project: {
        os: '$_id',
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);

  // Browser distribution
  const browserDistribution = await Analytics.aggregate([
    { $match: matchStage },
    { $match: { 'browser.name': { $ne: null } } },
    { $group: { _id: '$browser.name', clicks: { $sum: 1 } } },
    { $sort: { clicks: -1 } },
    {
      $project: {
        browser: '$_id',
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);

  const deviceStats = {
    totalClicks,
    deviceTypeBreakdown,
    topDeviceBrands,
    topDeviceModels,
    osDistribution,
    browserDistribution,
    dateRange: {
      startDate: startDate || null,
      endDate: endDate || null,
    },
  };

  // Cache the result
  await CacheService.cacheAnalytics(cacheKey, deviceStats);

  return deviceStats;
}

/**
 * Referrer stats interface
 */
interface ReferrerStats {
  totalClicks: number;
  topReferrers: Array<{ domain: string; type: string; clicks: number; percentage: number }>;
  referrerTypeBreakdown: Array<{ type: string; clicks: number; percentage: number }>;
  utmCampaigns: Array<{
    campaign: string;
    source: string;
    medium: string;
    clicks: number;
    percentage: number;
  }>;
  dateRange: {
    startDate: Date | null;
    endDate: Date | null;
  };
}

/**
 * Get referrer analytics for a link
 */
export async function getReferrerStats(
  linkId: string,
  userId: string,
  startDate?: Date,
  endDate?: Date
): Promise<ReferrerStats> {
  // Verify ownership
  await verifyLinkOwnership(linkId, userId);

  // Check cache
  const cacheKey = generateCacheKey('referrer', linkId, { startDate, endDate });
  const cached = await CacheService.getCachedAnalytics(cacheKey);
  if (cached) {
    logger.debug(`Cache HIT for referrer analytics: ${linkId}`);
    return cached as unknown as ReferrerStats;
  }

  logger.debug(`Cache MISS for referrer analytics: ${linkId}`);

  const matchStage: Record<string, unknown> = { linkId: new Types.ObjectId(linkId) };
  Object.assign(matchStage, buildDateFilter(startDate, endDate));

  const totalClicks = await Analytics.countDocuments(matchStage);

  // Top referrer domains (optimized with early $match)
  const referrerStartTime = Date.now();
  const topReferrers = await Analytics.aggregate([
    { $match: { ...matchStage, 'referrer.domain': { $ne: null } } },
    {
      $group: {
        _id: '$referrer.domain',
        clicks: { $sum: 1 },
        type: { $first: '$referrer.type' },
      },
    },
    { $sort: { clicks: -1 } },
    { $limit: 20 },
    {
      $project: {
        domain: '$_id',
        type: 1,
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);
  const referrerDuration = Date.now() - referrerStartTime;
  if (referrerDuration > 100) {
    logger.warn(`Slow query detected: Analytics.aggregate (topReferrers) took ${referrerDuration}ms`);
  }

  // Referrer type breakdown
  const referrerTypeBreakdown = await Analytics.aggregate([
    { $match: matchStage },
    { $group: { _id: '$referrer.type', clicks: { $sum: 1 } } },
    { $sort: { clicks: -1 } },
    {
      $project: {
        type: '$_id',
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);

  // UTM campaign performance (optimized with early $match)
  const utmCampaigns = await Analytics.aggregate([
    { $match: { ...matchStage, 'utm.campaign': { $ne: null } } },
    {
      $group: {
        _id: {
          campaign: '$utm.campaign',
          source: '$utm.source',
          medium: '$utm.medium',
        },
        clicks: { $sum: 1 },
      },
    },
    { $sort: { clicks: -1 } },
    { $limit: 20 },
    {
      $project: {
        campaign: '$_id.campaign',
        source: '$_id.source',
        medium: '$_id.medium',
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);

  const referrerStats = {
    totalClicks,
    topReferrers,
    referrerTypeBreakdown,
    utmCampaigns,
    dateRange: {
      startDate: startDate || null,
      endDate: endDate || null,
    },
  };

  // Cache the result
  await CacheService.cacheAnalytics(cacheKey, referrerStats);

  return referrerStats;
}

/**
 * Get timeline analytics for a link
 */
export async function getTimelineStats(
  linkId: string,
  userId: string,
  period: 'hour' | 'day' | 'week' | 'month' | 'year',
  startDate?: Date,
  endDate?: Date
): Promise<TimelineStats[]> {
  // Verify ownership
  await verifyLinkOwnership(linkId, userId);

  // Check cache
  const cacheKey = generateCacheKey('timeline', linkId, { period, startDate, endDate });
  const cached = await CacheService.getCachedAnalytics(cacheKey);
  if (cached) {
    logger.debug(`Cache HIT for timeline analytics: ${linkId}`);
    return cached as unknown as TimelineStats[];
  }

  logger.debug(`Cache MISS for timeline analytics: ${linkId}`);

  const matchStage: Record<string, unknown> = { linkId: new Types.ObjectId(linkId) };
  Object.assign(matchStage, buildDateFilter(startDate, endDate));

  // Define date format based on period
  const dateFormats: Record<string, string> = {
    hour: '%Y-%m-%d %H:00',
    day: '%Y-%m-%d',
    week: '%Y-W%U', // Year-Week format
    month: '%Y-%m',
    year: '%Y',
  };

  const dateFormat = dateFormats[period];

  // Get timeline data
  const timelineStartTime = Date.now();
  const timeline = await Analytics.aggregate([
    { $match: matchStage },
    // One row per visitor and period first, so that no list of visitors is built
    {
      $group: {
        _id: { period: { $dateToString: { format: dateFormat, date: '$timestamp' } }, ip: '$ip' },
        clicks: { $sum: 1 },
        timestamp: { $first: '$timestamp' },
      },
    },
    {
      $group: {
        _id: { $dateToString: { format: dateFormat, date: '$timestamp' } },
        clicks: { $sum: '$clicks' },
        uniqueVisitors: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
    { $project: { period: '$_id', clicks: 1, uniqueVisitors: 1, _id: 0 } },
  ]);
  const timelineDuration = Date.now() - timelineStartTime;
  if (timelineDuration > 100) {
    logger.warn(`Slow query detected: Analytics.aggregate (timeline ${period}) took ${timelineDuration}ms`);
  }

  // Cache the result
  await CacheService.cacheAnalytics(cacheKey, timeline as unknown as Record<string, unknown>);

  return timeline;
}

/**
 * User analytics interface
 */
interface UserAnalytics {
  totalClicks: number;
  uniqueVisitors: number;
  totalLinks: number;
  topLinks: Array<{
    linkId: string;
    slug: string;
    shortUrl: string;
    title: string;
    clicks: number;
  }>;
  geoDistribution: Array<{ country: string; clicks: number; percentage: number }>;
  deviceStats: Array<{ deviceType: string; clicks: number; percentage: number }>;
  browserStats: Array<{ browser: string; clicks: number; percentage: number }>;
}

/**
 * Get analytics summary for all user's links
 * @param since - Ignore clicks from before this moment; all clicks if omitted
 */
export async function getUserAnalytics(userId: string, since?: Date): Promise<UserAnalytics> {
  // Check cache
  const cacheKey = await CacheService.getUserAnalyticsKey(userId, 'user', { since });
  const cached = await CacheService.getCachedAnalytics(cacheKey);
  if (cached) {
    logger.debug(`Cache HIT for user analytics: ${userId}`);
    return cached as unknown as UserAnalytics;
  }

  logger.debug(`Cache MISS for user analytics: ${userId}`);

  const ownerId = new Types.ObjectId(userId);
  const linksStartTime = Date.now();
  const userLinks = await Link.find({ userId: ownerId })
    .select('_id')
    .lean();
  const linksDuration = Date.now() - linksStartTime;
  if (linksDuration > 100) {
    logger.warn(`Slow query detected: Link.find in getUserAnalytics took ${linksDuration}ms`);
  }

  // Same rule as in userAnalytics.service: a click counts only if it was recorded for
  // this user AND the link is still theirs, since links can change hands
  const matchStage = {
    userId: ownerId,
    linkId: { $in: userLinks.map((link) => link._id) },
    ...buildDateFilter(since),
  };

  // Get total clicks across all links
  const totalClicks = await Analytics.countDocuments(matchStage);

  // Someone who visited several links counts once
  const uniqueVisitors = await countRecordedVisitors(matchStage);

  // Get top performing links
  const topLinks = await Analytics.aggregate([
    { $match: matchStage },
    {
      $group: {
        _id: '$linkId',
        clicks: { $sum: 1 },
      },
    },
    { $sort: { clicks: -1 } },
    { $limit: 10 },
    {
      $lookup: {
        from: 'links',
        localField: '_id',
        foreignField: '_id',
        as: 'linkInfo',
      },
    },
    { $unwind: '$linkInfo' },
    { $match: { 'linkInfo.userId': ownerId } },
    {
      $project: {
        linkId: '$_id',
        slug: '$linkInfo.slug',
        shortUrl: '$linkInfo.shortUrl',
        title: '$linkInfo.title',
        clicks: 1,
        _id: 0,
      },
    },
  ]);

  // Overall geographic distribution (optimized with early $match)
  const geoDistribution = await Analytics.aggregate([
    { $match: { ...matchStage, 'location.country': { $ne: null } } },
    { $group: { _id: '$location.country', clicks: { $sum: 1 } } },
    { $sort: { clicks: -1 } },
    { $limit: 10 },
    {
      $project: {
        country: '$_id',
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);

  // Overall device stats
  const deviceStats = await Analytics.aggregate([
    { $match: matchStage },
    { $group: { _id: '$device.type', clicks: { $sum: 1 } } },
    { $sort: { clicks: -1 } },
    {
      $project: {
        deviceType: '$_id',
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);

  // Overall browser stats (optimized with early $match)
  const browserStats = await Analytics.aggregate([
    { $match: { ...matchStage, 'browser.name': { $ne: null } } },
    { $group: { _id: '$browser.name', clicks: { $sum: 1 } } },
    { $sort: { clicks: -1 } },
    { $limit: 10 },
    {
      $project: {
        browser: '$_id',
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);

  const userAnalytics = {
    totalClicks,
    uniqueVisitors,
    totalLinks: userLinks.length,
    topLinks,
    geoDistribution,
    deviceStats,
    browserStats,
  };

  // Cache the result
  await CacheService.cacheAnalytics(cacheKey, userAnalytics);

  return userAnalytics;
}

/**
 * Compare links result interface
 */
interface CompareLinksResult {
  comparison: Array<{
    linkId: string;
    slug: string;
    shortUrl: string;
    title: string;
    clicks: number;
    uniqueVisitors: number;
    uniqueCountries: number;
    deviceTypes: string[];
    topCountries: Array<{ country: string; clicks: number }>;
  }>;
  dateRange: {
    startDate: Date | null;
    endDate: Date | null;
  };
}

/**
 * Compare performance of multiple links
 */
export async function compareLinks(
  linkIds: string[],
  userId: string,
  startDate?: Date,
  endDate?: Date
): Promise<CompareLinksResult> {
  // Verify all links belong to the user
  const linksStartTime = Date.now();
  const links = await Link.find({
    _id: { $in: linkIds.map((id) => new Types.ObjectId(id)) },
  })
    .select('userId slug shortUrl title')
    .lean();
  const linksDuration = Date.now() - linksStartTime;
  if (linksDuration > 100) {
    logger.warn(`Slow query detected: Link.find in compareLinks took ${linksDuration}ms`);
  }

  if (links.length !== linkIds.length) {
    throw new NotFoundError('One or more links not found');
  }

  const unauthorizedLink = links.find((link) => link.userId?.toString() !== userId);
  if (unauthorizedLink) {
    throw new ForbiddenError('You do not have permission to access one or more links');
  }

  // Check cache
  const cacheKey = generateCacheKey('compare', linkIds.sort().join('-'), {
    startDate,
    endDate,
  });
  const cached = await CacheService.getCachedAnalytics(cacheKey);
  if (cached) {
    logger.debug(`Cache HIT for compare analytics`);
    return cached as unknown as CompareLinksResult;
  }

  logger.debug(`Cache MISS for compare analytics`);

  const matchStage: Record<string, unknown> = {
    linkId: { $in: linkIds.map((id) => new Types.ObjectId(id)) },
  };
  Object.assign(matchStage, buildDateFilter(startDate, endDate));

  // Get comparison data for each link
  const comparison = await Analytics.aggregate([
    { $match: matchStage },
    {
      $group: {
        _id: '$linkId',
        clicks: { $sum: 1 },
        countries: { $addToSet: '$location.country' },
        devices: { $addToSet: '$device.type' },
      },
    },
    {
      $lookup: {
        from: 'links',
        localField: '_id',
        foreignField: '_id',
        as: 'linkInfo',
      },
    },
    { $unwind: '$linkInfo' },
    {
      $project: {
        linkId: '$_id',
        slug: '$linkInfo.slug',
        shortUrl: '$linkInfo.shortUrl',
        title: '$linkInfo.title',
        clicks: 1,
        uniqueCountries: { $size: { $ifNull: ['$countries', []] } },
        deviceTypes: '$devices',
        _id: 0,
      },
    },
  ]);

  // Get unique visitors for each link
  for (const item of comparison) {
    item.uniqueVisitors = await countUniqueVisitors(String(item.linkId), startDate, endDate);
  }

  // Get top countries for each link
  for (const item of comparison) {
    const topCountries = await Analytics.aggregate([
      {
        $match: {
          linkId: new Types.ObjectId(item.linkId.toString()),
          'location.country': { $ne: null },
          ...buildDateFilter(startDate, endDate),
        },
      },
      { $group: { _id: '$location.country', clicks: { $sum: 1 } } },
      { $sort: { clicks: -1 } },
      { $limit: 5 },
      { $project: { country: '$_id', clicks: 1, _id: 0 } },
    ]);
    item.topCountries = topCountries;
  }

  const result = {
    comparison,
    dateRange: {
      startDate: startDate || null,
      endDate: endDate || null,
    },
  };

  // Cache the result
  await CacheService.cacheAnalytics(cacheKey, result);

  return result;
}

/**
 * Export analytics to CSV file
 */
export async function exportAnalyticsCSV(
  linkId: string,
  userId: string,
  res: Response,
  startDate?: Date,
  endDate?: Date
): Promise<void> {
  // Verify ownership
  await verifyLinkOwnership(linkId, userId);

  // Get link info for filename
  const link = await Link.findById(linkId);
  if (!link) {
    throw new NotFoundError('Link not found');
  }

  const { streamCSVExport } = await import('../utils/exportUtils');

  // Build query
  const query: Record<string, unknown> = { linkId: new Types.ObjectId(linkId) };
  Object.assign(query, buildDateFilter(startDate, endDate));

  // Generate filename
  const dateStr = new Date().toISOString().split('T')[0];
  const filename = `analytics-${link.slug}-${dateStr}.csv`;

  // Create query for streaming
  const streamQuery = Analytics.find(query).sort({ timestamp: -1 });

  // Stream CSV export
  await streamCSVExport(streamQuery, res, filename);
}

/**
 * Export analytics to JSON file
 */
export async function exportAnalyticsJSON(
  linkId: string,
  userId: string,
  res: Response,
  startDate?: Date,
  endDate?: Date
): Promise<void> {
  // Verify ownership
  await verifyLinkOwnership(linkId, userId);

  // Get link info for filename
  const linkStartTime = Date.now();
  const link = await Link.findById(linkId)
    .select('slug')
    .lean();
  const linkDuration = Date.now() - linkStartTime;
  if (linkDuration > 100) {
    logger.warn(`Slow query detected: Link.findById in exportAnalyticsJSON took ${linkDuration}ms`);
  }

  if (!link) {
    throw new NotFoundError('Link not found');
  }

  const { exportAnalyticsToJSON } = await import('../utils/exportUtils');

  // Build query
  const query: Record<string, unknown> = { linkId: new Types.ObjectId(linkId) };
  Object.assign(query, buildDateFilter(startDate, endDate));

  // Get total count
  const totalRecords = await Analytics.countDocuments(query);

  // Get analytics data (limit to 10000 records for JSON)
  const analyticsStartTime = Date.now();
  const analytics = await Analytics.find(query)
    .sort({ timestamp: -1 })
    .limit(10000)
    .lean()
    .exec();
  const analyticsDuration = Date.now() - analyticsStartTime;
  if (analyticsDuration > 100) {
    logger.warn(`Slow query detected: Analytics.find in exportAnalyticsJSON took ${analyticsDuration}ms`);
  }

  // Generate JSON
  const jsonData = exportAnalyticsToJSON(analytics as unknown as IAnalyticsDocument[], {
    slug: link.slug,
    startDate,
    endDate,
    totalRecords,
  });

  // Generate filename
  const dateStr = new Date().toISOString().split('T')[0];
  const filename = `analytics-${link.slug}-${dateStr}.json`;

  // Set response headers
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

  // Send JSON
  res.send(jsonData);
}

/** Length in days of the period that trends are measured over; it is compared with the one before */
export const TRENDING_PERIOD_DAYS = { day: 1, week: 7, month: 30 };

/**
 * Get trending links based on recent growth
 * @param since - Ignore clicks from before this moment; a period that starts earlier is shorter
 */
export async function getTrendingLinks(
  userId: string,
  period: 'day' | 'week' | 'month' = 'week',
  limit: number = 10,
  since?: Date
): Promise<unknown[]> {
  // Check cache
  const cacheKey = await CacheService.getUserAnalyticsKey(userId, 'trending', {
    period,
    limit,
    since,
  });
  const cached = await CacheService.getCachedAnalytics(cacheKey);

  if (cached) {
    logger.debug(`Cache HIT for trending links: ${userId}`);
    return cached as unknown as unknown[];
  }

  logger.debug(`Cache MISS for trending links: ${userId}`);

  // Calculate date ranges
  const now = new Date();
  const periodMs = TRENDING_PERIOD_DAYS[period] * DAY_MS;
  const notBefore = (date: Date): Date => (since && since > date ? since : date);
  const previousPeriodEnd = new Date(now.getTime() - periodMs);
  const currentPeriodStart = notBefore(previousPeriodEnd);
  const previousPeriodStart = notBefore(new Date(now.getTime() - 2 * periodMs));

  // Get user's links
  const linksStartTime = Date.now();
  const userLinks = await Link.find({ userId: new Types.ObjectId(userId) })
    .select('_id')
    .lean();
  const linksDuration = Date.now() - linksStartTime;
  if (linksDuration > 100) {
    logger.warn(`Slow query detected: Link.find in getTrendingLinks took ${linksDuration}ms`);
  }
  const linkIds = userLinks.map((link) => link._id);

  if (linkIds.length === 0) {
    return [];
  }

  // Get current period clicks
  const currentPeriodClicks = await Analytics.aggregate([
    {
      $match: {
        linkId: { $in: linkIds },
        timestamp: { $gte: currentPeriodStart, $lte: now },
      },
    },
    {
      $group: {
        _id: '$linkId',
        clicks: { $sum: 1 },
      },
    },
  ]);

  // Get previous period clicks
  const previousPeriodClicks = await Analytics.aggregate([
    {
      $match: {
        linkId: { $in: linkIds },
        timestamp: { $gte: previousPeriodStart, $lte: previousPeriodEnd },
      },
    },
    {
      $group: {
        _id: '$linkId',
        clicks: { $sum: 1 },
      },
    },
  ]);

  // Create maps for easy lookup
  const currentMap = new Map(
    currentPeriodClicks.map((item) => [item._id.toString(), item.clicks])
  );
  const previousMap = new Map(
    previousPeriodClicks.map((item) => [item._id.toString(), item.clicks])
  );

  // Calculate growth for each link
  const trending = [];
  for (const linkId of linkIds) {
    const linkIdStr = (linkId as Types.ObjectId).toString();
    const current = currentMap.get(linkIdStr) || 0;
    const previous = previousMap.get(linkIdStr) || 0;

    // Calculate growth rate
    let growthRate = 0;
    let growthPercentage = 0;

    if (previous === 0 && current > 0) {
      // New link with clicks
      growthRate = current;
      growthPercentage = 100;
    } else if (previous > 0) {
      growthRate = current - previous;
      growthPercentage = ((current - previous) / previous) * 100;
    }

    // Only include links with positive growth or significant clicks
    if (current > 0) {
      trending.push({
        linkId: linkIdStr,
        currentClicks: current,
        previousClicks: previous,
        growthRate,
        growthPercentage: Math.round(growthPercentage * 100) / 100,
      });
    }
  }

  // Sort by growth percentage (descending)
  trending.sort((a, b) => b.growthPercentage - a.growthPercentage);

  // Limit results
  const limitedTrending = trending.slice(0, limit);

  // Get link details
  const enrichedTrending = await Promise.all(
    limitedTrending.map(async (item) => {
      const linkStartTime = Date.now();
      const link = await Link.findById(item.linkId)
        .select('slug shortUrl title')
        .lean();
      const linkDuration = Date.now() - linkStartTime;
      if (linkDuration > 100) {
        logger.warn(`Slow query detected: Link.findById (enrichment) in getTrendingLinks took ${linkDuration}ms`);
      }
      return {
        ...item,
        slug: link?.slug,
        shortUrl: link?.shortUrl,
        title: link?.title,
      };
    })
  );

  // Cache the result
  await CacheService.cacheAnalytics(cacheKey, enrichedTrending);

  return enrichedTrending;
}

/**
 * Get performance metrics for a link
 * @param since - Ignore clicks from before this moment; all clicks if omitted
 */
export async function getPerformanceMetrics(
  linkId: string,
  userId: string,
  since?: Date
): Promise<Record<string, unknown>> {
  // Verify ownership
  await verifyLinkOwnership(linkId, userId);

  // Check cache
  const cacheKey = generateCacheKey('performance', linkId, since && { since });
  const cached = await CacheService.getCachedAnalytics(cacheKey);
  if (cached) {
    logger.debug(`Cache HIT for performance metrics: ${linkId}`);
    return cached;
  }

  logger.debug(`Cache MISS for performance metrics: ${linkId}`);

  const matchStage: Record<string, unknown> = {
    linkId: new Types.ObjectId(linkId),
    ...buildDateFilter(since),
  };

  // Get total clicks
  const totalClicks = await Analytics.countDocuments(matchStage);

  // Peak traffic hours (0-23)
  const hourlyStartTime = Date.now();
  const hourlyDistribution = await Analytics.aggregate([
    { $match: matchStage },
    {
      $group: {
        _id: { $hour: '$timestamp' },
        clicks: { $sum: 1 },
      },
    },
    { $sort: { clicks: -1 } },
  ]);
  const hourlyDuration = Date.now() - hourlyStartTime;
  if (hourlyDuration > 100) {
    logger.warn(`Slow query detected: Analytics.aggregate (hourlyDistribution) took ${hourlyDuration}ms`);
  }

  const peakHour = hourlyDistribution.length > 0 ? hourlyDistribution[0]._id : null;

  // Day-of-week distribution (0 = Sunday, 6 = Saturday)
  const dayOfWeekDistribution = await Analytics.aggregate([
    { $match: matchStage },
    {
      $group: {
        _id: { $dayOfWeek: '$timestamp' },
        clicks: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
    {
      $project: {
        day: {
          $switch: {
            branches: [
              { case: { $eq: ['$_id', 1] }, then: 'Sunday' },
              { case: { $eq: ['$_id', 2] }, then: 'Monday' },
              { case: { $eq: ['$_id', 3] }, then: 'Tuesday' },
              { case: { $eq: ['$_id', 4] }, then: 'Wednesday' },
              { case: { $eq: ['$_id', 5] }, then: 'Thursday' },
              { case: { $eq: ['$_id', 6] }, then: 'Friday' },
              { case: { $eq: ['$_id', 7] }, then: 'Saturday' },
            ],
            default: 'Unknown',
          },
        },
        clicks: 1,
        percentage: {
          $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
        },
        _id: 0,
      },
    },
  ]);

  // Geographic diversity
  const uniqueCountries = await Analytics.distinct('location.country', matchStage);
  const uniqueRegions = await Analytics.distinct('location.region', matchStage);
  const uniqueCities = await Analytics.distinct('location.city', matchStage);

  const uniqueVisitors = await countUniqueVisitors(linkId, since);

  // Calculate engagement rate (unique visitors / total clicks)
  const engagementRate = totalClicks > 0 ? (uniqueVisitors / totalClicks) * 100 : 0;

  const metrics = {
    totalClicks,
    uniqueVisitors,
    engagementRate: Math.round(engagementRate * 100) / 100,
    peakHour,
    hourlyDistribution: hourlyDistribution.map((h) => ({
      hour: h._id,
      clicks: h.clicks,
      percentage: Math.round((h.clicks / totalClicks) * 10000) / 100,
    })),
    dayOfWeekDistribution,
    geographicDiversity: {
      uniqueCountries: uniqueCountries.length,
      uniqueRegions: uniqueRegions.length,
      uniqueCities: uniqueCities.length,
    },
  };

  // Cache the result
  await CacheService.cacheAnalytics(cacheKey, metrics);

  return metrics;
}

/**
 * Generate custom analytics report
 */
interface ReportConfig {
  linkIds: string[];
  startDate?: Date;
  endDate?: Date;
  groupBy?: string;
  includeDevices?: boolean;
  includeGeo?: boolean;
  includeReferrers?: boolean;
}

interface CustomReport {
  generatedAt: string;
  config: {
    linkIds: string[];
    startDate: Date | null;
    endDate: Date | null;
    groupBy: string | null;
  };
  links: Record<string, unknown>[];
}

export async function generateCustomReport(userId: string, config: ReportConfig): Promise<CustomReport> {
  // Verify all links belong to the user
  const linksStartTime = Date.now();
  const links = await Link.find({
    _id: { $in: config.linkIds.map((id: string) => new Types.ObjectId(id)) },
  })
    .select('userId slug shortUrl title')
    .lean();
  const linksDuration = Date.now() - linksStartTime;
  if (linksDuration > 100) {
    logger.warn(`Slow query detected: Link.find in generateCustomReport took ${linksDuration}ms`);
  }

  if (links.length !== config.linkIds.length) {
    throw new NotFoundError('One or more links not found');
  }

  const unauthorizedLink = links.find((link) => link.userId?.toString() !== userId);
  if (unauthorizedLink) {
    throw new ForbiddenError('You do not have permission to access one or more links');
  }

  // Check cache
  const cacheKey = await CacheService.getUserAnalyticsKey(userId, 'custom-report', config);
  const cached = await CacheService.getCachedAnalytics(cacheKey);
  if (cached) {
    logger.debug(`Cache HIT for custom report`);
    return cached as unknown as CustomReport;
  }

  logger.debug(`Cache MISS for custom report`);

  // Build match stage
  const matchStage: Record<string, unknown> = {
    linkId: { $in: config.linkIds.map((id: string) => new Types.ObjectId(id)) },
  };

  if (config.startDate || config.endDate) {
    Object.assign(matchStage, buildDateFilter(config.startDate, config.endDate));
  }

  // Build report structure
  const report: CustomReport = {
    generatedAt: new Date().toISOString(),
    config: {
      linkIds: config.linkIds,
      startDate: config.startDate || null,
      endDate: config.endDate || null,
      groupBy: config.groupBy || null,
    },
    links: [],
  };

  // Get detailed stats for each link
  for (const link of links) {
    const linkIdStr = (link._id as Types.ObjectId).toString();
    const linkStats: Record<string, unknown> = {
      linkId: linkIdStr,
      slug: link.slug,
      shortUrl: link.shortUrl,
      title: link.title,
    };

    // Get basic metrics
    const linkMatchStage = {
      ...matchStage,
      linkId: new Types.ObjectId(linkIdStr),
    };
    const totalClicks = await Analytics.countDocuments(linkMatchStage);
    linkStats.totalClicks = totalClicks;

    // Include geographic data if requested
    if (config.includeGeo) {
      const geoStats = await Analytics.aggregate([
        { $match: { ...linkMatchStage, 'location.country': { $ne: null } } },
        {
          $group: {
            _id: '$location.country',
            clicks: { $sum: 1 },
          },
        },
        { $sort: { clicks: -1 } },
        { $limit: 10 },
        {
          $project: {
            country: '$_id',
            clicks: 1,
            percentage: {
              $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
            },
            _id: 0,
          },
        },
      ]);
      linkStats.topCountries = geoStats;
    }

    // Include device data if requested
    if (config.includeDevices) {
      const deviceStats = await Analytics.aggregate([
        { $match: linkMatchStage },
        {
          $group: {
            _id: '$device.type',
            clicks: { $sum: 1 },
          },
        },
        { $sort: { clicks: -1 } },
        {
          $project: {
            deviceType: '$_id',
            clicks: 1,
            percentage: {
              $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
            },
            _id: 0,
          },
        },
      ]);
      linkStats.deviceBreakdown = deviceStats;
    }

    // Include referrer data if requested
    if (config.includeReferrers) {
      const referrerStats = await Analytics.aggregate([
        { $match: { ...linkMatchStage, 'referrer.domain': { $ne: null } } },
        {
          $group: {
            _id: '$referrer.domain',
            clicks: { $sum: 1 },
            type: { $first: '$referrer.type' },
          },
        },
        { $sort: { clicks: -1 } },
        { $limit: 10 },
        {
          $project: {
            domain: '$_id',
            type: 1,
            clicks: 1,
            percentage: {
              $multiply: [{ $divide: ['$clicks', totalClicks || 1] }, 100],
            },
            _id: 0,
          },
        },
      ]);
      linkStats.topReferrers = referrerStats;
    }

    report.links.push(linkStats);
  }

  // Cache the result
  await CacheService.cacheAnalytics(cacheKey, report as unknown as Record<string, unknown>);

  return report;
}

/**
 * Get analytics alerts for unusual activity
 * @param since - What a link has seen before this moment is not known: a country or referrer
 *   that was last seen earlier counts as new
 */
export async function getAnalyticsAlerts(userId: string, since?: Date): Promise<unknown[]> {
  // Check cache
  const cacheKey = await CacheService.getUserAnalyticsKey(userId, 'alerts', { since });
  const cached = await CacheService.getCachedAnalytics(cacheKey);

  if (cached) {
    logger.debug(`Cache HIT for analytics alerts: ${userId}`);
    return cached as unknown as unknown[];
  }

  logger.debug(`Cache MISS for analytics alerts: ${userId}`);

  // Get user's links
  const linksStartTime = Date.now();
  const userLinks = await Link.find({ userId: new Types.ObjectId(userId) })
    .select('_id slug')
    .lean();
  const linksDuration = Date.now() - linksStartTime;
  if (linksDuration > 100) {
    logger.warn(`Slow query detected: Link.find in getAnalyticsAlerts took ${linksDuration}ms`);
  }
  const linkIds = userLinks.map((link) => link._id);

  if (linkIds.length === 0) {
    return [];
  }

  const alerts = [];

  // Calculate time ranges
  const now = new Date();
  const last24Hours = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const previous24Hours = new Date(now.getTime() - 48 * 60 * 60 * 1000);

  // Get clicks for last 24 hours
  const last24HoursClicks = await Analytics.aggregate([
    {
      $match: {
        linkId: { $in: linkIds },
        timestamp: { $gte: last24Hours, $lte: now },
      },
    },
    {
      $group: {
        _id: '$linkId',
        clicks: { $sum: 1 },
        countries: { $addToSet: '$location.country' },
        referrers: { $addToSet: '$referrer.domain' },
        deviceTypes: { $addToSet: '$device.type' },
      },
    },
  ]);

  // Get clicks for previous 24 hours
  const previous24HoursClicks = await Analytics.aggregate([
    {
      $match: {
        linkId: { $in: linkIds },
        timestamp: { $gte: previous24Hours, $lte: last24Hours },
      },
    },
    {
      $group: {
        _id: '$linkId',
        clicks: { $sum: 1 },
      },
    },
  ]);

  // Create maps for easy lookup
  const lastMap = new Map(last24HoursClicks.map((item) => [item._id.toString(), item]));
  const previousMap = new Map(
    previous24HoursClicks.map((item) => [item._id.toString(), item.clicks])
  );

  // Check for anomalies
  for (const link of userLinks) {
    const linkIdStr = (link._id as Types.ObjectId).toString();
    const lastData = lastMap.get(linkIdStr);
    const previousClicks = previousMap.get(linkIdStr) || 0;

    if (!lastData) continue;

    const currentClicks = lastData.clicks;

    // Check for traffic spike (> 300% increase)
    if (previousClicks > 0 && currentClicks / previousClicks > 3) {
      alerts.push({
        linkId: linkIdStr,
        slug: link.slug,
        type: 'traffic_spike',
        severity: 'warning',
        message: `Traffic increased by ${Math.round(((currentClicks - previousClicks) / previousClicks) * 100)}% in the last 24 hours`,
        data: {
          currentClicks,
          previousClicks,
          increase: currentClicks - previousClicks,
        },
      });
    }

    // Check for traffic drop (> 70% decrease)
    if (previousClicks > 10 && currentClicks / previousClicks < 0.3) {
      alerts.push({
        linkId: linkIdStr,
        slug: link.slug,
        type: 'traffic_drop',
        severity: 'critical',
        message: `Traffic decreased by ${Math.round(((previousClicks - currentClicks) / previousClicks) * 100)}% in the last 24 hours`,
        data: {
          currentClicks,
          previousClicks,
          decrease: previousClicks - currentClicks,
        },
      });
    }

    // Check for new countries
    const historicalCountries = await Analytics.distinct('location.country', {
      linkId: link._id,
      timestamp: { $lt: last24Hours, ...(since && { $gte: since }) },
    });

    const newCountries = lastData.countries.filter(
      (country: string) => country && !historicalCountries.includes(country)
    );

    if (newCountries.length > 0) {
      alerts.push({
        linkId: linkIdStr,
        slug: link.slug,
        type: 'new_countries',
        severity: 'info',
        message: `Link accessed from ${newCountries.length} new ${newCountries.length === 1 ? 'country' : 'countries'}`,
        data: {
          newCountries,
        },
      });
    }

    // Check for unusual referrers
    const knownReferrers = await Analytics.distinct('referrer.domain', {
      linkId: link._id,
      timestamp: { $lt: last24Hours, ...(since && { $gte: since }) },
    });

    const newReferrers = lastData.referrers.filter(
      (referrer: string) => referrer && !knownReferrers.includes(referrer)
    );

    if (newReferrers.length > 0 && currentClicks > 10) {
      alerts.push({
        linkId: linkIdStr,
        slug: link.slug,
        type: 'new_referrers',
        severity: 'info',
        message: `Link accessed from ${newReferrers.length} new referrer${newReferrers.length === 1 ? '' : 's'}`,
        data: {
          newReferrers: newReferrers.slice(0, 5), // Limit to 5
        },
      });
    }
  }

  // Cache the result
  await CacheService.cacheAnalytics(cacheKey, alerts);

  return alerts;
}

export const analyticsService = {
  getRetentionWindow,
  getAnalyticsByLink,
  getAnalyticsSummary,
  getGeographicStats,
  getDeviceStats,
  getReferrerStats,
  getTimelineStats,
  getUserAnalytics,
  compareLinks,
  exportAnalyticsCSV,
  exportAnalyticsJSON,
  getTrendingLinks,
  getPerformanceMetrics,
  generateCustomReport,
  getAnalyticsAlerts,
};
