import http from 'http';
import app from './app';
import { config } from './config/env';
import { connectDB } from './config/database';
import { connectRedis } from './config/redis';
import { logger } from './utils/logger';
import { websocketService } from './services/websocket.service';
import { CacheService } from './services/cache.service';

// Handle uncaught exceptions
process.on('uncaughtException', (error: Error) => {
  logger.error('Uncaught Exception:', error);
  process.exit(1);
});

// Handle unhandled promise rejections
process.on('unhandledRejection', (reason: unknown, promise: Promise<unknown>) => {
  logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
  process.exit(1);
});

const startServer = async (): Promise<void> => {
  try {
    // Connect to MongoDB
    await connectDB();

    // Connect to Redis (non-blocking - app continues even if Redis fails)
    await connectRedis().catch((error) => {
      logger.warn('Redis connection failed, but app will continue without caching:', error.message);
      logger.warn('To enable caching, ensure Redis server is accessible');
    });

    // Initialize cache pub/sub for multi-node cache invalidation
    await CacheService.initPubSub();
    logger.info('Cache pub/sub initialized');

    // Warm cache on startup (only if Redis is available)
    const { warmCacheOnStartup, scheduleCacheWarming } = await import('./jobs/cacheWarming.job');
    await warmCacheOnStartup();
    scheduleCacheWarming();

    // Start analytics cron jobs in production
    if (config.NODE_ENV === 'production') {
      const { startAnalyticsJobs } = await import('./jobs/analyticsAggregation.job');
      startAnalyticsJobs();
      logger.info('Analytics cron jobs started');
    } else {
      logger.info('Analytics cron jobs disabled in development mode');
    }

    // Create HTTP server from Express app
    const server = http.createServer(app);

    // Initialize WebSocket server with HTTP server
    websocketService.initialize(server);
    logger.info('WebSocket server attached to HTTP server');

    // Start HTTP server
    server.listen(config.PORT, () => {
      logger.info(`Server running in ${config.NODE_ENV} mode on port ${config.PORT}`);
      logger.info(`API available at http://localhost:${config.PORT}/api`);
      logger.info(`WebSocket available at ws://localhost:${config.PORT}`);
    });

    // Graceful shutdown
    const gracefulShutdown = async (signal: string): Promise<void> => {
      logger.info(`${signal} received. Starting graceful shutdown...`);

      // Close WebSocket connections first
      await websocketService.close();

      server.close(async () => {
        logger.info('HTTP server closed');

        try {
          const { disconnectDB } = await import('./config/database');
          const { disconnectRedis } = await import('./config/redis');

          // Disconnect cache pub/sub first
          await CacheService.disconnectPubSub();

          await disconnectDB();
          await disconnectRedis();

          logger.info('All connections closed. Exiting process.');
          process.exit(0);
        } catch (error) {
          logger.error('Error during shutdown:', error);
          process.exit(1);
        }
      });

      // Force shutdown after 10 seconds
      setTimeout(() => {
        logger.error('Forced shutdown after timeout');
        process.exit(1);
      }, 10000);
    };

    // Handle shutdown signals
    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
};

// Start the server
startServer();
