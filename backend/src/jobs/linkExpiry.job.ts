import cron, { type ScheduledTask } from 'node-cron';
import { linkService } from '../services/link.service';
import { logger } from '../utils/logger';

/**
 * Link Expiry Job
 * Expired links are kept (they answer 410 and hold their slug), but no longer count
 * towards their owner's plan limit. Safe to run on several instances at once.
 */

const SCHEDULE = '*/10 * * * *';

let scheduledTask: ScheduledTask | null = null;

/** Release the slots of links that have expired. Never throws. */
export async function sweepExpiredLinks(): Promise<void> {
  try {
    const released = await linkService.releaseExpiredLinks();
    if (released > 0) {
      logger.info(`Link expiry: released ${released} expired link(s)`);
    }
  } catch (error) {
    logger.error('Link expiry sweep failed:', error);
  }
}

/** Sweep now and every 10 minutes. Calling it again changes nothing. */
export function scheduleLinkExpiry(): void {
  if (scheduledTask) return;
  scheduledTask = cron.schedule(SCHEDULE, () => sweepExpiredLinks(), {
    name: 'link-expiry',
    noOverlap: true,
    unref: true,
  });
  void sweepExpiredLinks();
}

export function stopLinkExpiry(): void {
  void scheduledTask?.destroy();
  scheduledTask = null;
}
