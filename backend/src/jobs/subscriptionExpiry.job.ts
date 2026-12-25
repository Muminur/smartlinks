import cron, { type ScheduledTask } from 'node-cron';
import { paymentService } from '../services/payment.service';
import { logger } from '../utils/logger';

/**
 * Subscription Expiry Job
 * Moves users whose paid period is over to the free plan.
 *
 * Every API node may run it: each user is moved by one conditional update, so
 * only one node can succeed for a given user.
 */

// Daily at 00:30
const SCHEDULE = '30 0 * * *';
const STARTUP_DELAY_MS = 30 * 1000;
// Each batch handles up to 500 users
const MAX_BATCHES = 200;

let scheduledTask: ScheduledTask | null = null;
let startupTimer: NodeJS.Timeout | null = null;
let running = false;
let stopRequested = false;

/**
 * Expire subscriptions batch by batch until none are left. Never throws;
 * returns the number of users moved.
 */
export async function expireSubscriptions(): Promise<number> {
  if (running) {
    logger.debug('Subscription expiry skipped: the previous run is still in progress');
    return 0;
  }

  running = true;
  stopRequested = false;
  let total = 0;
  try {
    let batches = 0;
    let expired: number;
    do {
      expired = await paymentService.checkExpiredSubscriptions();
      total += expired;
      batches++;
    } while (expired > 0 && batches < MAX_BATCHES && !stopRequested);

    if (expired > 0 && batches >= MAX_BATCHES) {
      logger.warn(`Subscription expiry stopped after ${MAX_BATCHES} batches; the next run continues`);
    }
    logger.info(`Subscription expiry completed: ${total} users moved to the free plan`);
  } catch (error) {
    logger.error('Error in subscription expiry job:', error);
  } finally {
    running = false;
  }
  return total;
}

/**
 * Schedule the daily run and one run shortly after startup. Safe to call more
 * than once; does nothing in tests and never keeps the process alive.
 */
export function startSubscriptionJobs(): void {
  if (process.env.NODE_ENV === 'test' || scheduledTask) {
    return;
  }

  try {
    scheduledTask = cron.schedule(SCHEDULE, () => expireSubscriptions(), {
      name: 'subscription-expiry',
      noOverlap: true,
      unref: true,
    });
    // Catches up on what was missed while the server was down
    startupTimer = setTimeout(() => {
      startupTimer = null;
      void expireSubscriptions();
    }, STARTUP_DELAY_MS);
    startupTimer.unref();
    logger.info('Subscription expiry scheduled daily at 00:30');
  } catch (error) {
    logger.error('Failed to schedule subscription expiry:', error);
  }
}

/**
 * Stop the schedule; a run in progress ends after its current batch
 */
export async function stopSubscriptionJobs(): Promise<void> {
  stopRequested = true;
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
  const task = scheduledTask;
  scheduledTask = null;
  await task?.destroy();
}
