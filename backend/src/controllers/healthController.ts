import { Request, Response } from 'express';
import mongoose from 'mongoose';
import { getRedisClient } from '../config/redis';
import { asyncHandler } from '../middleware/errorMiddleware';

export const healthCheck = asyncHandler(async (_req: Request, res: Response): Promise<void> => {
  const health = {
    uptime: process.uptime(),
    message: 'OK',
    timestamp: Date.now(),
    environment: process.env.NODE_ENV || 'development',
  };

  res.status(200).json({
    success: true,
    data: health,
  });
});

type RedisStatus = 'ok' | 'unavailable' | 'disabled';

const MONGODB_TIMEOUT_MS = 2000;
const REDIS_TIMEOUT_MS = 1000;

/**
 * Whether an operation succeeds in time. Never rejects.
 */
const succeedsWithin = async (
  timeoutMs: number,
  operation: () => Promise<unknown> | undefined
): Promise<boolean> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });

  try {
    return await Promise.race([Promise.resolve(operation()).then(Boolean), timeout]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
};

/** An actual round trip: a connection can look open long after the server is gone */
const checkMongoDB = async (): Promise<boolean> =>
  mongoose.connection.readyState === 1 &&
  succeedsWithin(MONGODB_TIMEOUT_MS, () => mongoose.connection.db?.admin().ping());

const checkRedis = async (): Promise<RedisStatus> => {
  // The same settings that make connectRedis() run without Redis
  const setting = process.env.REDIS_ENABLED?.toLowerCase();
  if (setting === 'false' || setting === '0' || !process.env.REDIS_URL) {
    return 'disabled';
  }

  const isOk = await succeedsWithin(REDIS_TIMEOUT_MS, () => getRedisClient()?.ping());
  return isOk ? 'ok' : 'unavailable';
};

/**
 * Whether this instance can serve requests, which takes MongoDB. Redis is only a
 * cache that everything works without, so its status is for information.
 */
export const readinessCheck = asyncHandler(async (_req: Request, res: Response): Promise<void> => {
  const [mongodb, redis] = await Promise.all([checkMongoDB(), checkRedis()]);

  res.status(mongodb ? 200 : 503).json({
    success: mongodb,
    data: {
      status: mongodb ? 'ready' : 'not ready',
      checks: { mongodb, redis },
      timestamp: Date.now(),
    },
  });
});

export const livenessCheck = asyncHandler(async (_req: Request, res: Response): Promise<void> => {
  res.status(200).json({
    success: true,
    data: {
      status: 'alive',
      timestamp: Date.now(),
    },
  });
});
