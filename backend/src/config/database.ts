import mongoose from 'mongoose';
import { logger } from '../utils/logger';

export const connectDB = async (): Promise<void> => {
  try {
    const mongoURI = process.env.MONGODB_URI;

    if (!mongoURI) {
      throw new Error('MONGODB_URI environment variable is required. Please set it in your .env file.');
    }

    // Dynamic pool size based on environment
    const poolSize = parseInt(process.env.MONGODB_POOL_SIZE || '10', 10);
    const isProduction = process.env.NODE_ENV === 'production';
    const defaultPoolSize = isProduction ? 50 : 10;
    const maxPoolSize = poolSize || defaultPoolSize;

    // Configure connection options for remote MongoDB server
    const connectionOptions = {
      serverSelectionTimeoutMS: parseInt(process.env.MONGODB_SERVER_SELECTION_TIMEOUT || '30000', 10),
      socketTimeoutMS: parseInt(process.env.MONGODB_SOCKET_TIMEOUT || '45000', 10),
      connectTimeoutMS: 30000, // 30 seconds connection timeout
      maxPoolSize: maxPoolSize, // Dynamic pool size (10 dev, 50+ prod)
      minPoolSize: isProduction ? 5 : 2,
      retryWrites: true,
      retryReads: true,
      directConnection: true, // Important for remote servers with single node
    };

    logger.info(`MongoDB connection pool configured: maxPoolSize=${maxPoolSize}, minPoolSize=${connectionOptions.minPoolSize}`);

    // Attempt connection with retry logic
    let retries = 5;
    let lastError: unknown;

    while (retries > 0) {
      try {
        await mongoose.connect(mongoURI, connectionOptions);
        logger.info(`MongoDB Connected: ${mongoose.connection.host}`);
        break;
      } catch (err) {
        lastError = err;
        retries--;
        if (retries > 0) {
          const delay = (6 - retries) * 2000; // Exponential backoff: 2s, 4s, 6s, 8s, 10s
          logger.warn(`MongoDB connection failed. Retrying in ${delay / 1000}s... (${retries} retries left)`);
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    }

    if (retries === 0) {
      throw lastError;
    }

    // Connection event handlers
    mongoose.connection.on('error', (err) => {
      logger.error('MongoDB connection error:', err);
    });

    mongoose.connection.on('disconnected', () => {
      logger.warn('MongoDB disconnected. Attempting to reconnect...');
    });

    mongoose.connection.on('reconnected', () => {
      logger.info('MongoDB reconnected successfully');
    });

    mongoose.connection.on('connected', () => {
      logger.info('MongoDB connection established');
    });

    // Connection pool monitoring
    mongoose.connection.on('close', () => {
      logger.warn('MongoDB connection pool closed');
    });

    // Monitor connection pool exhaustion
    setInterval(() => {
      try {
        // Access MongoDB driver client (type assertion needed for internal API)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const client = (mongoose.connection as any).client;
        const poolStats = client?.topology;

        if (poolStats) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const serverDescription = Array.from((poolStats as any).s?.servers?.values() || [])[0];
          if (serverDescription) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const pool = (serverDescription as any).s?.pool;
            if (pool) {
              const availableConnections = pool.availableConnectionCount || 0;
              const totalConnections = pool.totalConnectionCount || 0;
              const waitQueueSize = pool.waitQueueSize || 0;

              if (availableConnections === 0 && totalConnections >= maxPoolSize) {
                logger.warn(
                  `MongoDB connection pool exhausted! Total: ${totalConnections}, Available: ${availableConnections}, Queue: ${waitQueueSize}`
                );
              }

              if (waitQueueSize > 10) {
                logger.warn(
                  `MongoDB connection pool under pressure - ${waitQueueSize} requests waiting. Consider increasing MONGODB_POOL_SIZE.`
                );
              }
            }
          }
        }
      } catch (error) {
        // Silently ignore pool monitoring errors (internal API may change)
        logger.debug('Pool monitoring error (non-critical):', error);
      }
    }, 30000); // Check every 30 seconds

  } catch (error) {
    logger.error('Error connecting to MongoDB after all retries:', error);
    process.exit(1);
  }
};

export const disconnectDB = async (): Promise<void> => {
  try {
    await mongoose.connection.close();
    logger.info('MongoDB disconnected');
  } catch (error) {
    logger.error('Error disconnecting from MongoDB:', error);
    process.exit(1);
  }
};
