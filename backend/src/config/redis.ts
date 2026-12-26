import { createClient, RedisClientType } from 'redis';
import { logger } from '../utils/logger';

/** Longest wait for one connection attempt, and for Redis when the server starts */
const CONNECT_TIMEOUT_MS = 5000;
const RECONNECT_FIRST_DELAY_MS = 500;
const RECONNECT_MAX_DELAY_MS = 30_000;

let redisClient: RedisClientType | null = null;

/**
 * What was last logged about the connection. A change is logged once: the attempts of
 * an outage, which can last for hours, are not.
 */
let status: 'starting' | 'up' | 'down' = 'starting';
let hasBeenUp = false;
let downSince = 0;

/**
 * Check if Redis is enabled via environment variable
 * REDIS_ENABLED=false can be used to disable Redis entirely
 */
const isRedisEnabled = (): boolean => {
  const redisEnabledEnv = process.env.REDIS_ENABLED?.toLowerCase();
  if (redisEnabledEnv === 'false' || redisEnabledEnv === '0') {
    return false;
  }
  return true;
};

/**
 * The pause before the next attempt to connect, given the number of failed ones: twice
 * as long every time, up to 30 s, for as long as the process runs. Each pause is cut by
 * a random part of up to a quarter, so that the instances that lost Redis together do
 * not all return in the same instant.
 */
const reconnectDelay = (retries: number): number => {
  const delay = Math.min(RECONNECT_FIRST_DELAY_MS * 2 ** retries, RECONNECT_MAX_DELAY_MS);
  return Math.round(delay * (0.75 + Math.random() * 0.25));
};

/** One line about an error, in which the credentials of the connection cannot appear */
const describeError = (error: unknown, credentials: string[] = []): string => {
  const { message, code, name } = (error ?? {}) as { message?: unknown; code?: unknown; name?: unknown };
  // Node gives several failed addresses of one host as an error without a message
  const text = [message, code, name].find((part) => typeof part === 'string' && part !== '');
  return credentials
    .reduce((line, secret) => line.split(secret).join('***'), String(text ?? 'unknown error'))
    .replace(/\s+/g, ' ')
    .slice(0, 200);
};

const connectionUp = (target: string): void => {
  if (status === 'up') {
    return;
  }
  const message = hasBeenUp
    ? `Redis is back at ${target} after ${Math.round((Date.now() - downSince) / 1000)} s: caching and shared rate limits are active again`
    : `Redis connected at ${target}: caching and shared rate limits are active`;
  status = 'up';
  hasBeenUp = true;
  logger.info(message);
};

const connectionDown = (target: string, reason: string): void => {
  if (status === 'down') {
    return;
  }
  const what = status === 'up' ? 'Redis connection lost' : `Redis is not reachable at ${target}`;
  status = 'down';
  downSince = Date.now();
  logger.warn(
    `${what} (${reason}). Serving without cache and with rate limits per process; reconnecting in the background`
  );
};

/**
 * Connect to Redis with graceful degradation
 * Returns RedisClientType if successful, null if Redis is unavailable
 * App will continue to function without Redis (caching will be disabled)
 *
 * The call waits for the first attempt only. A connection that could not be made, or
 * that is lost later, is retried in the background until the process ends, and
 * getRedisClient() returns the client again as soon as it is there.
 */
export const connectRedis = async (): Promise<RedisClientType | null> => {
  // Check if Redis is explicitly disabled
  if (!isRedisEnabled()) {
    logger.info('Redis is disabled via REDIS_ENABLED environment variable');
    logger.info('Application will run without caching');
    return null;
  }

  const redisURL = process.env.REDIS_URL;

  if (!redisURL) {
    logger.warn('REDIS_URL environment variable is not set.');
    logger.warn('Redis caching will be disabled. Set REDIS_URL in your .env file to enable caching.');
    return null;
  }

  // One connection per process: it finds its way back by itself
  if (redisClient) {
    return getRedisClient();
  }

  let client: RedisClientType;
  let target: string;
  let credentials: string[];
  try {
    const url = new URL(redisURL);
    const database = Number.parseInt(url.pathname.slice(1), 10) || 0;
    // Never log the URL itself: it can contain credentials
    target = `${url.hostname}:${url.port || 6379}/${database}`;
    credentials = [url.password, url.username]
      .flatMap((part) => [part, decodeURIComponent(part)])
      .filter(Boolean);

    client = createClient({
      url: redisURL,
      password: url.password || undefined,
      database,
      socket: {
        connectTimeout: CONNECT_TIMEOUT_MS,
        reconnectStrategy: reconnectDelay,
        keepAlive: true, // Enable TCP keep-alive
      },
      commandsQueueMaxLength: 1000,
      disableOfflineQueue: true, // Don't queue commands when disconnected
    });
  } catch (error) {
    logger.warn(`REDIS_URL cannot be used (${describeError(error)}). Application will run without caching`);
    return null;
  }

  redisClient = client;
  status = 'starting';
  hasBeenUp = false;

  client.on('ready', () => {
    if (redisClient === client) {
      connectionUp(target);
    }
  });
  // The client reports every failed attempt here
  client.on('error', (error: unknown) => {
    if (redisClient !== client) {
      return;
    }
    const reason = describeError(error, credentials);
    if (client.isReady) {
      logger.warn(`Redis client error: ${reason}`);
    } else {
      connectionDown(target, reason);
    }
  });

  await new Promise<void>((resolve) => {
    // A server that accepts the connection and then says nothing fails no attempt
    const timer = setTimeout(() => {
      if (redisClient === client && status === 'starting') {
        connectionDown(target, `no answer within ${CONNECT_TIMEOUT_MS / 1000} s`);
      }
      resolve();
    }, CONNECT_TIMEOUT_MS);
    const settle = (): void => {
      clearTimeout(timer);
      resolve();
    };
    client.once('ready', settle);
    client.once('error', settle);
    // Settles when the connection is there, however long that takes, or when the client is closed
    client.connect().then(settle, settle);
  });

  return getRedisClient();
};

/**
 * Get Redis client if available
 * Returns null if Redis is not connected (graceful degradation)
 * Callers should handle null and implement fallback logic
 */
export const getRedisClient = (): RedisClientType | null => (redisClient?.isReady ? redisClient : null);

/**
 * Check if Redis is available and ready to use
 */
export const isRedisAvailable = (): boolean => getRedisClient() !== null;

/**
 * Disconnect from Redis gracefully
 */
export const disconnectRedis = async (): Promise<void> => {
  const client = redisClient;
  if (!client) {
    return;
  }
  // From here on, what happens to this client is no news about the connection
  redisClient = null;

  try {
    if (client.isReady) {
      await client.quit();
      logger.info('Redis disconnected gracefully');
    } else if (client.isOpen) {
      // A client that is reconnecting would go on for ever
      client.destroy();
    }
  } catch (error) {
    logger.warn(`Error disconnecting Redis: ${describeError(error)}`);
  }
};
