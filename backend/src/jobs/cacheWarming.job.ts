import cron, { type ScheduledTask } from 'node-cron';
import Link from '../models/link.model';
import User from '../models/user.model';
import { isRedisAvailable } from '../config/redis';
import { CacheService } from '../services/cache.service';
import { logger } from '../utils/logger';

/**
 * Cache Warming Job
 * Preloads the most clicked links into Redis so their redirects skip MongoDB.
 * Does nothing while Redis is unavailable.
 */

const MAX_LINKS = 100;
const BATCH_SIZE = 10;
const QUERY_TIMEOUT_MS = 5000;
const STARTUP_BUDGET_MS = 5000;
// Cached links live for one hour; refresh them before they expire
const SCHEDULE = '*/30 * * * *';

/**
 * What the redirect controller loads before it caches a link. An entry with less
 * would be ignored, or would let a link through that has to be refused.
 */
const LINK_FIELDS =
  'slug originalUrl shortUrl userId domain title description metadata isActive expiresAt password clicks maxClicks moderation.isFlagged';

let warmingInProgress = false;
let scheduledTask: ScheduledTask | null = null;

/**
 * The IDs of those owners who are banned, which disables their links
 */
async function findBannedOwners(links: Array<{ userId?: unknown }>): Promise<Set<string>> {
  // Anonymous links have no owner
  const owners = new Map(
    links.filter((link) => link.userId).map((link) => [String(link.userId), link.userId])
  );
  if (owners.size === 0) {
    return new Set();
  }

  const banned = await User.find({ _id: { $in: [...owners.values()] }, isBanned: true })
    .select('_id')
    .maxTimeMS(QUERY_TIMEOUT_MS)
    .lean();
  return new Set(banned.map((user) => String(user._id)));
}

/**
 * Warm the link cache. Never throws.
 */
async function warmCache(): Promise<void> {
  if (warmingInProgress || !isRedisAvailable()) {
    logger.debug('Cache warming skipped: Redis unavailable or warming already in progress');
    return;
  }

  warmingInProgress = true;
  try {
    const popular = await Link.find({
      isActive: true,
      clicks: { $gt: 0 },
      // Password-protected links always go to the database, which has the hash
      password: null,
      // Flagged links are refused, so there is nothing to speed up
      'moderation.isFlagged': { $ne: true },
      $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
    })
      .sort({ clicks: -1 })
      .limit(MAX_LINKS)
      .select(LINK_FIELDS)
      .maxTimeMS(QUERY_TIMEOUT_MS)
      .lean();
    const bannedOwners = await findBannedOwners(popular);
    const links = popular.filter((link) => !bannedOwners.has(String(link.userId)));

    for (let i = 0; i < links.length && isRedisAvailable(); i += BATCH_SIZE) {
      await Promise.all(
        links
          .slice(i, i + BATCH_SIZE)
          .map((link) =>
            CacheService.setCachedLink(link.slug, { ...link, isOwnerBanned: false })
          )
      );
    }

    logger.info(`Cache warming completed: ${links.length} links processed`);
  } catch (error) {
    logger.error('Error in cache warming job:', error);
  } finally {
    warmingInProgress = false;
  }
}

/**
 * Warm the cache during startup. Never throws, and stops waiting after a few
 * seconds so that a slow database or Redis cannot hold up the server; warming
 * then carries on in the background.
 */
export async function warmCacheOnStartup(): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const budget = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, STARTUP_BUDGET_MS);
    timer.unref();
  });

  try {
    await Promise.race([warmCache(), budget]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Refresh the cache periodically. Safe to call more than once; does nothing in
 * tests and never keeps the process alive.
 */
export function scheduleCacheWarming(): void {
  if (process.env.NODE_ENV === 'test' || scheduledTask) {
    return;
  }

  try {
    scheduledTask = cron.schedule(SCHEDULE, () => warmCache(), {
      name: 'cache-warming',
      noOverlap: true,
      unref: true,
    });
    logger.info('Cache warming scheduled every 30 minutes');
  } catch (error) {
    logger.error('Failed to schedule cache warming:', error);
  }
}

/**
 * Stop the periodic refresh
 */
export async function stopCacheWarming(): Promise<void> {
  const task = scheduledTask;
  scheduledTask = null;
  await task?.destroy();
}
