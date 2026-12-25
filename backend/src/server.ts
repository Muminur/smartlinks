// Must stay first: loads and validates backend/.env before any other module reads it
import { config } from './config/env';
import http from 'http';
import app from './app';
import { connectDB, disconnectDB } from './config/database';
import { connectRedis, disconnectRedis, isRedisAvailable } from './config/redis';
import { logger } from './utils/logger';
import { websocketService } from './services/websocket.service';
import { CacheService } from './services/cache.service';
import { ensureDefaultPlans } from './services/planSeed.service';
import { webhookService } from './services/webhook.service';
import { startSubscriptionJobs, stopSubscriptionJobs } from './jobs/subscriptionExpiry.job';
import { scheduleLinkExpiry, stopLinkExpiry } from './jobs/linkExpiry.job';

const SHUTDOWN_TIMEOUT_MS = 10000;

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// After an uncaught exception the process state is unknown, so exit
process.on('uncaughtException', (error: Error) => {
  logger.error('Uncaught Exception:', error);
  process.exit(1);
});

// A stray rejection (e.g. a Redis hiccup in a fire-and-forget call) affects one
// operation, not the whole process: log it and keep serving requests.
process.on('unhandledRejection', (reason: unknown) => {
  const detail = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
  logger.error(`Unhandled promise rejection: ${detail}`);
});

/** Run a step the server can do without: a failure is logged and goes no further. */
const attempt = async (step: string, run: () => unknown): Promise<void> => {
  try {
    await run();
  } catch (error) {
    logger.error(`${step} failed, continuing without it: ${errorMessage(error)}`);
  }
};

/** Redis is only a cache here; nothing in this function may stop the server from starting. */
const startCaching = async (): Promise<void> => {
  try {
    await connectRedis();
    if (isRedisAvailable()) {
      await CacheService.initPubSub();
    }
  } catch (error) {
    logger.warn(`Redis is unavailable, continuing without caching: ${errorMessage(error)}`);
  }
};

const warmCache = async (): Promise<void> => {
  try {
    const { warmCacheOnStartup, scheduleCacheWarming } = await import('./jobs/cacheWarming.job');
    scheduleCacheWarming();
    await warmCacheOnStartup();
  } catch (error) {
    logger.warn(`Cache warming failed, continuing without it: ${errorMessage(error)}`);
  }
};

const listen = (server: http.Server): Promise<void> =>
  new Promise((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') {
        reject(
          new Error(
            `Port ${config.PORT} is already in use. Stop the other process or set a different ` +
              'PORT in backend/.env (on macOS, AirPlay Receiver uses port 5000).'
          )
        );
      } else {
        reject(error);
      }
    });
    server.listen(config.PORT, resolve);
  });

const registerShutdownHandlers = (server: http.Server): void => {
  let shuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    // Ctrl+C often arrives twice: from the terminal and forwarded by nodemon/npm
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info(`${signal} received. Starting graceful shutdown...`);

    setTimeout(() => {
      logger.error('Forced shutdown after timeout');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();

    try {
      // Resolves once in-flight requests have finished
      const serverClosed = new Promise<void>((resolve) => server.close(() => resolve()));
      await websocketService.close();
      server.closeIdleConnections();
      await serverClosed;
      logger.info('HTTP server closed');

      // These use the database, so they have to end before it is disconnected
      await attempt('Stopping the subscription expiry job', stopSubscriptionJobs);
      await attempt('Stopping the link expiry job', stopLinkExpiry);
      await attempt('Clearing webhook retries', () => webhookService.clearTimers());

      await CacheService.disconnectPubSub();
      await disconnectDB();
      await disconnectRedis();

      logger.info('All connections closed. Exiting process.');
      process.exit(0);
    } catch (error) {
      logger.error(`Error during shutdown: ${errorMessage(error)}`);
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
};

const startServer = async (): Promise<void> => {
  try {
    await connectDB();
    await attempt('Creating the default plans', ensureDefaultPlans);
    await startCaching();

    const server = http.createServer(app);
    websocketService.initialize(server);
    await listen(server);
    registerShutdownHandlers(server);

    logger.info(`Server running in ${config.NODE_ENV} mode on port ${config.PORT}`);
    logger.info(`API available at http://localhost:${config.PORT}/api`);
    logger.info(`WebSocket available at ws://localhost:${config.PORT}`);

    await attempt('Scheduling the subscription expiry job', startSubscriptionJobs);
    await attempt('Scheduling the link expiry job', scheduleLinkExpiry);

    // Start analytics cron jobs in production
    if (config.NODE_ENV === 'production') {
      const { startAnalyticsJobs } = await import('./jobs/analyticsAggregation.job');
      startAnalyticsJobs();
      logger.info('Analytics cron jobs started');
    } else {
      logger.info('Analytics cron jobs disabled outside production');
    }

    // In the background: warming must not delay or prevent serving requests
    void warmCache();
  } catch (error) {
    logger.error(`Failed to start server: ${errorMessage(error)}`);
    process.exit(1);
  }
};

void startServer();
