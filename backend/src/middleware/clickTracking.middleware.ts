import { Request } from 'express';
import Analytics from '../models/analytics.model';
import Link from '../models/link.model';
import { logger } from '../utils/logger';
import {
  parseUserAgent,
  hashIp,
  parseReferrer,
  extractUtmParams,
  getGeolocation,
  getClientIp,
  dailyVisitorsKey,
} from '../utils/analytics.utils';
import { getRedisClient } from '../config/redis';
import { CacheService } from '../services/cache.service';
import { websocketService, ClickEventData } from '../services/websocket.service';
import { webhookService } from '../services/webhook.service';

/** An owner's webhooks receive at most one link.clicked delivery per window */
const CLICK_WEBHOOK_WINDOW_MS = 10_000;
// Bounds on what is kept in memory between deliveries
const MAX_CLICK_WEBHOOK_OWNERS = 1000;
const MAX_LINKS_PER_CLICK_WEBHOOK = 100;

interface ClickedLink {
  linkId: string;
  slug: string;
  clicks: number;
  lastClick: {
    timestamp: string;
    country: string | null;
    device: string;
    referrer: string | null;
  };
}

interface ClickBatch {
  clicks: number;
  links: Map<string, ClickedLink>;
}

/** Clicks waiting for each owner's next delivery; an entry exists while a window is open */
const clickBatches = new Map<string, ClickBatch>();

const addToBatch = (batch: ClickBatch, click: ClickEventData): void => {
  batch.clicks += 1;
  const known = batch.links.get(click.linkId);
  if (!known && batch.links.size >= MAX_LINKS_PER_CLICK_WEBHOOK) {
    return; // Still part of the batch's total
  }
  batch.links.set(click.linkId, {
    linkId: click.linkId,
    slug: click.slug,
    clicks: (known?.clicks ?? 0) + 1,
    lastClick: {
      timestamp: click.timestamp.toISOString(),
      country: click.location.country,
      device: click.device.type,
      referrer: click.referrer.domain,
    },
  });
};

/** Send an owner's pending clicks, then open the next window. Never rejects. */
const deliverClickBatch = async (userId: string): Promise<void> => {
  const batch = clickBatches.get(userId);
  if (!batch?.clicks) {
    clickBatches.delete(userId); // A quiet window: stop until the next click
    return;
  }
  clickBatches.set(userId, { clicks: 0, links: new Map() });

  try {
    await webhookService.triggerWebhooks(userId, 'link.clicked', {
      clicks: batch.clicks,
      links: [...batch.links.values()],
    });
  } catch (error) {
    logger.error('Error triggering click webhooks:', error);
  }

  // Counted from the end of the delivery, so a slow receiver never has two at once
  setTimeout(() => void deliverClickBatch(userId), CLICK_WEBHOOK_WINDOW_MS).unref();
};

/**
 * Announce a click to its owner's webhooks without waiting for them. The first click
 * goes out at once; those that follow are combined into one delivery per window.
 */
const queueClickWebhook = (click: ClickEventData): void => {
  const open = clickBatches.get(click.userId);
  if (open) {
    addToBatch(open, click);
    return;
  }
  if (clickBatches.size >= MAX_CLICK_WEBHOOK_OWNERS) {
    logger.debug('Too many owners with pending click webhooks, skipping one');
    return;
  }
  const batch: ClickBatch = { clicks: 0, links: new Map() };
  addToBatch(batch, click);
  clickBatches.set(click.userId, batch);
  void deliverClickBatch(click.userId);
};

/**
 * Track click event asynchronously
 * This function MUST NOT block the redirect response
 * @param req - Express request object
 * @param linkId - Link document ID
 * @param userId - User ID who owns the link, or '' for an anonymous link. Those only
 *   have their click counter increased: no user could query a per-click record.
 * @param slug - Link slug for cache invalidation
 */
export const trackClick = async (
  req: Request,
  linkId: string,
  userId: string,
  slug: string
): Promise<void> => {
  try {
    // Extract request data
    const userAgent = req.headers['user-agent'] || '';
    const referrerUrl = req.headers.referer || req.headers.referrer;
    const ip = getClientIp(req);

    // Check if request is from a bot (skip analytics for bots if configured)
    const skipAnalytics = (req as unknown as Record<string, unknown>).skipAnalytics || false;

    if (skipAnalytics) {
      logger.debug(`Skipping analytics for bot: ${slug}`);
      // Still increment click count for bots
      await incrementClickCount(linkId, slug);
      return;
    }

    // Parse user agent
    const { device, os, browser } = parseUserAgent(userAgent);

    // Hash IP for privacy
    const hashedIp = hashIp(ip);

    // Get geolocation from IP
    const location = getGeolocation(ip);

    // Parse referrer
    const referrer = parseReferrer(referrerUrl as string);

    // Extract UTM parameters
    const utm = extractUtmParams(req);

    // Create analytics record (async, non-blocking)
    const analyticsData = {
      linkId,
      userId,
      timestamp: new Date(),
      ip: hashedIp,
      location,
      device,
      os,
      browser,
      referrer,
      utm,
    };

    // Save to database asynchronously
    if (userId) {
      Analytics.create(analyticsData)
        .then(() => recordDailyVisitor(linkId, hashedIp, analyticsData.timestamp))
        .catch((error) => {
          logger.error('Error saving analytics:', error);
        });
    }

    // Emit WebSocket event for real-time analytics
    const clickEventData: ClickEventData = {
      linkId,
      userId,
      slug,
      timestamp: analyticsData.timestamp,
      location: {
        country: location.country || null,
        countryCode: location.countryCode || null,
        region: location.region || null,
        city: location.city || null,
      },
      device: {
        type: device.type,
        brand: device.brand || null,
        model: device.model || null,
      },
      os: {
        name: os.name || null,
        version: os.version || null,
      },
      browser: {
        name: browser.name || null,
        version: browser.version || null,
      },
      referrer: {
        url: referrer.url || null,
        domain: referrer.domain || null,
        type: referrer.type,
      },
    };

    // Emit to WebSocket clients (non-blocking)
    try {
      websocketService.emitClickEvent(clickEventData);
    } catch (wsError) {
      logger.debug('WebSocket emit failed (non-critical):', wsError);
    }

    // Increment click count (with optimistic cache update)
    await incrementClickCount(linkId, slug);

    if (userId) {
      queueClickWebhook(clickEventData);
    }

    logger.debug(`Tracked click for link: ${slug} from ${location.country || 'Unknown'}`);
  } catch (error) {
    // Log error but don't throw - analytics failure shouldn't break redirects
    logger.error('Error in trackClick:', error);
  }
};

const DAILY_VISITORS_TTL_SECONDS = 48 * 60 * 60;

/**
 * Add the visitor of a stored click to the link's set for the day, which
 * analytics.service reads. The set only ever mirrors the stored records: when it has to
 * be created, it starts from the day's records, so that a set lost to a Redis restart
 * does not come back incomplete.
 */
const recordDailyVisitor = async (
  linkId: string,
  hashedIp: string,
  timestamp: Date
): Promise<void> => {
  const redis = getRedisClient();
  if (!redis?.isReady) return;

  try {
    const key = dailyVisitorsKey(linkId, timestamp);
    const visitors = (await redis.exists(key))
      ? [hashedIp]
      : await Analytics.distinct('ip', {
          linkId,
          timestamp: { $gte: new Date(new Date(timestamp).setUTCHours(0, 0, 0, 0)) },
        });
    await redis.sAdd(key, visitors);
    await redis.expire(key, DAILY_VISITORS_TTL_SECONDS);
  } catch (error) {
    // Readers count the stored records instead
    logger.debug('Could not record daily visitor:', error);
  }
};

/**
 * Increment link click count in database and cache
 * Uses MongoDB atomic increment for accuracy
 * @param linkId - Link document ID
 * @param slug - Link slug
 */
const incrementClickCount = async (linkId: string, slug: string): Promise<void> => {
  try {
    // Atomic increment in MongoDB
    await Link.findByIdAndUpdate(
      linkId,
      {
        $inc: { clicks: 1 },
        $set: { lastClickedAt: new Date() },
      },
      { new: false } // Don't return the document for performance
    );

    // Optimistically update cache
    await CacheService.incrementCachedClicks(slug);

    logger.debug(`Incremented click count for link: ${slug}`);
  } catch (error) {
    logger.error('Error incrementing click count:', error);
  }
};

/**
 * Batch track multiple clicks (for bulk operations or delayed processing)
 * @param clicks - Array of click events to track
 */
export const batchTrackClicks = async (
  clicks: Array<{
    req: Request;
    linkId: string;
    userId: string;
    slug: string;
  }>
): Promise<void> => {
  try {
    // Anonymous links are only counted, see trackClick
    const analyticsRecords = clicks.filter((click) => click.userId).map((click) => {
      const userAgent = click.req.headers['user-agent'] || '';
      const referrerUrl = click.req.headers.referer || click.req.headers.referrer;
      const ip = getClientIp(click.req);

      const { device, os, browser } = parseUserAgent(userAgent);
      const hashedIp = hashIp(ip);
      const location = getGeolocation(ip);
      const referrer = parseReferrer(referrerUrl as string);
      const utm = extractUtmParams(click.req);

      return {
        linkId: click.linkId,
        userId: click.userId,
        timestamp: new Date(),
        ip: hashedIp,
        location,
        device,
        os,
        browser,
        referrer,
        utm,
      };
    });

    // Bulk insert analytics records
    await Analytics.insertMany(analyticsRecords);

    // Bulk update click counts
    const bulkOps = clicks.map((click) => ({
      updateOne: {
        filter: { _id: click.linkId },
        update: {
          $inc: { clicks: 1 },
          $set: { lastClickedAt: new Date() },
        },
      },
    }));

    await Link.bulkWrite(bulkOps);

    logger.info(`Batch tracked ${clicks.length} clicks`);
  } catch (error) {
    logger.error('Error in batchTrackClicks:', error);
  }
};

/**
 * Track unique visitors using Redis sets
 * Tracks unique IPs per link per day
 * @param slug - Link slug
 * @param ip - Client IP address
 * @returns true if unique visitor, false if already seen today
 */
export const trackUniqueVisitor = async (slug: string, ip: string): Promise<boolean> => {
  try {
    const { getRedisClient } = await import('../config/redis');
    const redis = getRedisClient();
    const hashedIp = hashIp(ip);

    // Create daily unique visitor key
    const today = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
    const uniqueKey = `unique:${slug}:${today}`;

    // Check if IP already visited today
    if (!redis) return false;
    const isUnique = await redis.sAdd(uniqueKey, hashedIp);

    // Set expiration to 48 hours (cleanup old data)
    await redis.expire(uniqueKey, 172800);

    return isUnique === 1; // 1 = new member, 0 = already exists
  } catch (error) {
    logger.error('Error tracking unique visitor:', error);
    return false;
  }
};

/**
 * Get unique visitor count for a link
 * @param slug - Link slug
 * @returns Number of unique visitors today
 */
export const getUniqueVisitorCount = async (slug: string): Promise<number> => {
  try {
    const { getRedisClient } = await import('../config/redis');
    const redis = getRedisClient();
    const today = new Date().toISOString().split('T')[0];
    const uniqueKey = `unique:${slug}:${today}`;

    const count = redis ? await redis.sCard(uniqueKey) : 0;
    return count;
  } catch (error) {
    logger.error('Error getting unique visitor count:', error);
    return 0;
  }
};

/**
 * Track click with real-time event emitter
 * Uses WebSocket service to broadcast to connected clients
 * @param slug - Link slug
 * @param clickData - Click event data
 */
export const emitClickEvent = (slug: string, clickData: ClickEventData): void => {
  try {
    // Emit to WebSocket clients via websocketService
    websocketService.emitClickEvent(clickData);

    logger.debug(`Click event emitted for ${slug}:`, {
      device: clickData.device,
      location: clickData.location,
      timestamp: clickData.timestamp,
    });
  } catch (error) {
    logger.debug('Error emitting click event:', error);
  }
};

/**
 * Validate click legitimacy (prevent click fraud)
 * Checks for suspicious patterns that might indicate fraud
 * @param req - Express request object
 * @param slug - Link slug
 * @returns true if click seems legitimate, false if suspicious
 */
export const isLegitimateClick = async (req: Request, slug: string): Promise<boolean> => {
  try {
    const { getRedisClient } = await import('../config/redis');
    const redis = getRedisClient();
    const ip = getClientIp(req);
    const hashedIp = hashIp(ip);

    // Check 1: Rate limit per IP (max 10 clicks per minute per link)
    const rateLimitKey = `click-rate:${slug}:${hashedIp}`;
    if (!redis) return true; // Allow click if Redis unavailable
    const clickCount = await redis.incr(rateLimitKey);
    await redis.expire(rateLimitKey, 60); // 1 minute TTL

    if (clickCount > 10) {
      logger.warn(`Suspicious click activity from visitor ${hashedIp} for link: ${slug}`);
      return false;
    }

    // Check 2: Bot detection
    const isBot = (req as unknown as Record<string, unknown>).isBot || false;
    if (isBot && !(req as unknown as Record<string, unknown>).isTrustedBot) {
      logger.debug(`Untrusted bot detected: ${slug}`);
      return false; // Don't count untrusted bots
    }

    // Check 3: Missing critical headers (likely automation)
    if (!req.headers['user-agent'] && !req.headers.accept) {
      logger.warn(`Missing headers detected for link: ${slug}`);
      return false;
    }

    return true;
  } catch (error) {
    logger.error('Error validating click legitimacy:', error);
    return true; // Default to allowing click on error
  }
};

/**
 * Clean up old analytics data (called by cron job)
 * Removes analytics records older than retention period
 * @param retentionDays - Number of days to keep analytics (default: 730 = 2 years)
 */
export const cleanupOldAnalytics = async (retentionDays: number = 730): Promise<number> => {
  try {
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - retentionDays);

    const result = await Analytics.deleteMany({
      timestamp: { $lt: cutoffDate },
    });

    logger.info(`Cleaned up ${result.deletedCount} old analytics records`);
    return result.deletedCount || 0;
  } catch (error) {
    logger.error('Error cleaning up old analytics:', error);
    return 0;
  }
};

export default {
  trackClick,
  batchTrackClicks,
  trackUniqueVisitor,
  getUniqueVisitorCount,
  emitClickEvent,
  isLegitimateClick,
  cleanupOldAnalytics,
};
