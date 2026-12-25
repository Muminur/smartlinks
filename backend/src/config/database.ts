import mongoose from 'mongoose';
import { logger } from '../utils/logger';

const SLOW_CHECKOUT_MS = 2000;
const POOL_WARNING_INTERVAL_MS = 30000;

let eventHandlersRegistered = false;
let disconnecting = false;

const readPositiveInt = (key: string, defaultValue: number): number => {
  const value = parseInt(process.env[key] ?? '', 10);
  return value > 0 ? value : defaultValue;
};

/**
 * Host part of a MongoDB URI, for log messages. Never contains credentials:
 * everything up to the last "@" is dropped, even when the password holds
 * characters that should have been percent-encoded.
 */
const describeHost = (uri: string): string => {
  const withoutScheme = uri.replace(/^[a-z0-9+.-]+:\/\//i, '');
  const withoutCredentials = withoutScheme.slice(withoutScheme.lastIndexOf('@') + 1);
  return withoutCredentials.split(/[/?]/)[0] || '(no host in MONGODB_URI)';
};

/** Only the message is used: driver error objects can carry the connection string. */
const describeError = (error: unknown, uri: string): string => {
  const message = error instanceof Error ? error.message : String(error);
  return message.split(uri).join('<MONGODB_URI>');
};

/** Problems that another attempt cannot fix: bad credentials or a malformed URI. */
const isPermanentFailure = (error: unknown): boolean => {
  if (!(error instanceof Error)) {
    return false;
  }
  return (
    /authentication failed|bad auth/i.test(error.message) ||
    ['MongoParseError', 'MongoInvalidArgumentError', 'TypeError', 'URIError'].includes(error.name)
  );
};

const registerEventHandlers = (): void => {
  if (eventHandlersRegistered) {
    return;
  }
  eventHandlersRegistered = true;

  mongoose.connection.on('error', (err: Error) => {
    logger.error(`MongoDB connection error: ${err.message}`);
  });

  mongoose.connection.on('disconnected', () => {
    if (!disconnecting) {
      logger.warn('MongoDB disconnected. Attempting to reconnect...');
    }
  });

  mongoose.connection.on('reconnected', () => {
    logger.info('MongoDB reconnected successfully');
  });
};

/**
 * Warn when operations have to wait long for a pooled connection. Driven by the
 * driver's own pool events, so there is no timer to clean up; the listener
 * belongs to the client and disappears with it.
 */
const monitorConnectionPool = (maxPoolSize: number): void => {
  let lastWarningAt = 0;

  mongoose.connection.getClient().on('connectionCheckedOut', ({ durationMS }) => {
    const now = Date.now();
    if (durationMS >= SLOW_CHECKOUT_MS && now - lastWarningAt >= POOL_WARNING_INTERVAL_MS) {
      lastWarningAt = now;
      logger.warn(
        `MongoDB connection pool under pressure: an operation waited ${Math.round(durationMS)} ms ` +
          `for one of ${maxPoolSize} connections. Consider increasing MONGODB_POOL_SIZE.`
      );
    }
  });
};

/**
 * Connect to MongoDB, retrying a few times.
 * Rejects with an actionable, credential-free message when it cannot; the
 * caller decides whether that ends the process.
 */
export const connectDB = async (): Promise<void> => {
  const mongoURI = process.env.MONGODB_URI;

  if (!mongoURI) {
    throw new Error(
      'MONGODB_URI is not set. Copy backend/.env.example to backend/.env and set it.'
    );
  }

  const isProduction = process.env.NODE_ENV === 'production';
  const maxPoolSize = readPositiveInt('MONGODB_POOL_SIZE', isProduction ? 50 : 10);
  const serverSelectionTimeoutMS = readPositiveInt(
    'MONGODB_SERVER_SELECTION_TIMEOUT',
    isProduction ? 30000 : 5000
  );
  const directConnection = process.env.MONGODB_DIRECT_CONNECTION?.toLowerCase();

  const connectionOptions: mongoose.ConnectOptions = {
    serverSelectionTimeoutMS,
    socketTimeoutMS: readPositiveInt('MONGODB_SOCKET_TIMEOUT', 45000),
    connectTimeoutMS: 30000,
    maxPoolSize,
    minPoolSize: Math.min(isProduction ? 5 : 2, maxPoolSize),
    retryWrites: true,
    retryReads: true,
    // Left to the URI and the driver unless overridden: forcing it breaks
    // mongodb+srv:// (Atlas) and replica-set URIs.
    ...(directConnection === 'true' || directConnection === 'false'
      ? { directConnection: directConnection === 'true' }
      : {}),
  };

  const host = describeHost(mongoURI);
  const maxAttempts = isProduction ? 5 : 2;

  for (let attempt = 1; ; attempt++) {
    try {
      await mongoose.connect(mongoURI, connectionOptions);
      break;
    } catch (error) {
      const reason = describeError(error, mongoURI);

      if (attempt >= maxAttempts || isPermanentFailure(error)) {
        // Release whatever the failed attempt left open
        await mongoose.disconnect().catch(() => undefined);
        throw new Error(
          `Could not connect to MongoDB at ${host} (${attempt} attempt(s)): ${reason}\n` +
            'Check that MongoDB is running and reachable, and that MONGODB_URI in backend/.env is correct. ' +
            'No MongoDB installed? Run "npm run dev:memory".'
        );
      }

      const delay = attempt * 2000;
      logger.warn(
        `MongoDB connection to ${host} failed: ${reason}. ` +
          `Retrying in ${delay / 1000}s (attempt ${attempt} of ${maxAttempts})...`
      );
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  disconnecting = false;
  registerEventHandlers();
  monitorConnectionPool(maxPoolSize);
  logger.info(`MongoDB connected: ${host} (maxPoolSize=${maxPoolSize})`);
};

export const disconnectDB = async (): Promise<void> => {
  disconnecting = true;
  await mongoose.disconnect();
  logger.info('MongoDB disconnected');
};
