import crypto from 'crypto';
import { MemoryStore, rateLimit, ipKeyGenerator } from 'express-rate-limit';
import type { ClientRateLimitInfo, Options, Store } from 'express-rate-limit';
import { Request, Response } from 'express';
import { getRedisClient } from '../config/redis';
import { authService } from '../services/auth.service';
import { logger } from '../utils/logger';
import type { AuthRequest } from './auth.middleware';

/**
 * Response headers of the limiters, which a browser hides from another origin
 * unless CORS exposes them. Retry-After comes with every 429. Limiters with
 * `standardHeaders` send the RateLimit-* set, the others the X-RateLimit-* one.
 */
export const RATE_LIMIT_HEADERS = [
  'Retry-After',
  'RateLimit-Policy',
  'RateLimit-Limit',
  'RateLimit-Remaining',
  'RateLimit-Reset',
  'X-RateLimit-Limit',
  'X-RateLimit-Remaining',
  'X-RateLimit-Reset',
];

type RedisClient = NonNullable<ReturnType<typeof getRedisClient>>;

/** How long a request waits for its counter in Redis before it is counted in memory */
const REDIS_TIMEOUT_MS = 500;
/** How long Redis is left alone after it failed, so that requests do not queue up behind it */
const REDIS_RETRY_AFTER_MS = 10_000;

let redisPausedUntil = 0;
const storeNames = new Set<string>();

/** The Redis that counters are kept in at this moment, if any */
const getCountingRedis = (): RedisClient | null => {
  if (Date.now() < redisPausedUntil) {
    return null;
  }
  return getRedisClient() || null;
};

/**
 * Stops counting in Redis for a while and says so in one line. The requests that were
 * waiting for Redis at the same moment report the same failure: only the first is logged.
 */
const pauseRedis = (error: unknown): void => {
  const now = Date.now();
  if (now < redisPausedUntil) {
    return;
  }
  redisPausedUntil = now + REDIS_RETRY_AFTER_MS;
  const reason = error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error';
  logger.warn(
    `Rate limits are counted in memory for ${REDIS_RETRY_AFTER_MS / 1000} s, Redis failed: ${reason
      .replace(/\s+/g, ' ')
      .slice(0, 200)}`
  );
};

const withTimeout = async <T>(work: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('no answer in time')), REDIS_TIMEOUT_MS);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Counters of one limiter. They are kept in Redis while it is connected, so that all
 * backend instances enforce one limit, and in the memory of this process otherwise.
 * Redis is looked up for every request: limiters are created before it is connected,
 * and it can go away and come back. A failure of Redis never fails the request.
 *
 * The two sets of counters are separate: while Redis is away a client starts from zero
 * in every instance, and a hit counted in one place is not taken back in the other.
 */
class SharedRateLimitStore implements Store {
  /** What the names of this limiter's counters start with; express-rate-limit reads it too */
  readonly prefix: string;
  private readonly memory = new MemoryStore();
  private windowMs = 60_000;

  constructor(name: string) {
    this.prefix = `ratelimit:${name}:`;
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
    this.memory.init(options);
  }

  /**
   * A window that starts with the first hit, like the one in memory. One transaction
   * creates the counter with its expiry if there is none, counts the hit and reads
   * what is left of the window.
   */
  async increment(key: string): Promise<ClientRateLimitInfo> {
    return this.count(
      async (redis) => {
        const counter = this.counterName(key);
        const [, hits, ttl] = await redis
          .multi()
          .set(counter, '0', { expiration: { type: 'PX', value: this.windowMs }, condition: 'NX' })
          .incr(counter)
          .pTTL(counter)
          .exec();
        const totalHits = Number(hits);
        if (!Number.isFinite(totalHits)) {
          throw new Error('unexpected reply');
        }
        let remainingMs = Number(ttl);
        // A counter without an expiry would block its client for ever
        if (!(remainingMs > 0)) {
          await redis.pExpire(counter, this.windowMs);
          remainingMs = this.windowMs;
        }
        return { totalHits: Math.max(totalHits, 1), resetTime: new Date(Date.now() + remainingMs) };
      },
      () => this.memory.increment(key)
    );
  }

  /**
   * Takes a hit back. A counter that has expired meanwhile is created at 1 first, so that
   * it ends at 0 with an expiry, not at -1 without one.
   */
  async decrement(key: string): Promise<void> {
    await this.count(
      async (redis) => {
        const counter = this.counterName(key);
        await redis
          .multi()
          .set(counter, '1', { expiration: { type: 'PX', value: this.windowMs }, condition: 'NX' })
          .decr(counter)
          .exec();
      },
      () => this.memory.decrement(key)
    );
  }

  async resetKey(key: string): Promise<void> {
    await this.memory.resetKey(key);
    await this.count(
      async (redis) => {
        await redis.del(this.counterName(key));
      },
      async () => undefined
    );
  }

  async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    return this.count(
      async (redis) => {
        const counter = this.counterName(key);
        const [hits, ttl] = await redis.multi().get(counter).pTTL(counter).exec();
        if (hits === null) {
          return undefined;
        }
        const remainingMs = Number(ttl);
        return {
          totalHits: Math.max(Number(hits) || 0, 0),
          resetTime: remainingMs > 0 ? new Date(Date.now() + remainingMs) : undefined,
        };
      },
      () => this.memory.get(key)
    );
  }

  shutdown(): void {
    this.memory.shutdown();
  }

  /**
   * Name of a counter in Redis. The key of a client is an IP address, a user ID or an
   * e-mail address of any length: the name has a fixed length and shows none of them.
   */
  private counterName(key: string): string {
    const digest = crypto
      .createHmac('sha256', process.env.IP_HASH_SECRET ?? '')
      .update(key)
      .digest('hex');
    return `${this.prefix}${digest.slice(0, 32)}`;
  }

  private async count<T>(
    inRedis: (redis: RedisClient) => Promise<T>,
    inMemory: () => Promise<T>
  ): Promise<T> {
    const redis = getCountingRedis();
    if (!redis) {
      return inMemory();
    }
    try {
      return await withTimeout(inRedis(redis));
    } catch (error) {
      pauseRedis(error);
      return inMemory();
    }
  }
}

/**
 * Store for one limiter: `rateLimit({ ..., store: createRateLimitStore('logins') })`.
 * The name is part of the counters' names in Redis, so it must be the same in every
 * instance and after a restart, and no two limiters may use the same one.
 */
export const createRateLimitStore = (name: string): Store => {
  if (!/^[a-z0-9-]+$/.test(name)) {
    throw new Error(`Rate limit store name "${name}" must consist of a-z, 0-9 and "-"`);
  }
  if (storeNames.has(name)) {
    throw new Error(`Rate limit store "${name}" exists already: every limiter needs a name of its own`);
  }
  storeNames.add(name);
  return new SharedRateLimitStore(name);
};

/** Requests per window and IP address, for everyone without a valid access token */
const ANONYMOUS_API_LIMIT = 1000;
/** Requests per window and user: the dashboard makes many calls */
const USER_API_LIMIT = 10000;

/** ID from a valid access token. Any other Authorization header proves nothing. */
const getVerifiedUserId = (req: Request): string | null => {
  const [scheme, token] = (req.headers.authorization ?? '').split(' ');
  if (scheme !== 'Bearer' || !token) {
    return null;
  }
  try {
    return authService.verifyAccessToken(token).id;
  } catch {
    return null;
  }
};

// General API rate limiter - a large bucket per authenticated user, one per IP for the rest
export const apiLimiter = rateLimit({
  store: createRateLimitStore('api'),
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: (req: Request) => (getVerifiedUserId(req) ? USER_API_LIMIT : ANONYMOUS_API_LIMIT),
  keyGenerator: (req: Request) => {
    const userId = getVerifiedUserId(req);
    return userId ? `user:${userId}` : ipKeyGenerator(req.ip ?? '');
  },
  message: {
    success: false,
    error: {
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many requests from this IP, please try again later.',
    },
  },
  standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'RATE_LIMIT_EXCEEDED',
        message: 'Too many requests from this IP, please try again later.',
      },
    });
  },
});

// Strict rate limiter for authentication endpoints
export const authLimiter = rateLimit({
  store: createRateLimitStore('auth'),
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20, // Limit each IP to 20 failed login/register requests per windowMs
  skipSuccessfulRequests: true, // Only count failed attempts - successful logins don't count
  message: {
    success: false,
    error: {
      code: 'AUTH_RATE_LIMIT_EXCEEDED',
      message: 'Too many authentication attempts, please try again later.',
    },
  },
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'AUTH_RATE_LIMIT_EXCEEDED',
        message: 'Too many authentication attempts, please try again later.',
      },
    });
  },
});

// Link creation rate limiter (general for all users)
// Note: This is a basic IP-based rate limiter
// For more advanced plan-based rate limiting, implement custom middleware
// that checks user's plan from the database and applies different limits
export const createLinkLimiter = rateLimit({
  store: createRateLimitStore('link-creation'),
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 100, // Limit each IP to 100 link creations per hour (generous for authenticated users)
  skipSuccessfulRequests: false,
  message: {
    success: false,
    error: {
      code: 'LINK_CREATION_LIMIT_EXCEEDED',
      message: 'Link creation limit exceeded. Please try again later.',
    },
  },
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'LINK_CREATION_LIMIT_EXCEEDED',
        message: 'Link creation limit exceeded. Please try again later.',
      },
    });
  },
});

/**
 * Rate limiter specifically for guest/non-authenticated users
 * More restrictive than authenticated users
 */
export const createLinkLimiterForGuests = rateLimit({
  store: createRateLimitStore('link-creation-guest'),
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10, // Limit guest users to 10 link creations per hour
  skipSuccessfulRequests: false,
  message: {
    success: false,
    error: {
      code: 'GUEST_LINK_LIMIT_EXCEEDED',
      message: 'Visitors without an account can create 10 links per hour. Create a free account to create more.',
    },
  },
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'GUEST_LINK_LIMIT_EXCEEDED',
        message: 'Visitors without an account can create 10 links per hour. Create a free account to create more.',
      },
    });
  },
});

/**
 * Rate limiter specifically for authenticated users
 * Very high limits to avoid blocking legitimate users
 */
export const createLinkLimiterForAuthUsers = rateLimit({
  store: createRateLimitStore('link-creation-user'),
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 1000, // Limit authenticated users to 1000 link creations per hour (virtually unlimited)
  skipSuccessfulRequests: false,
  message: {
    success: false,
    error: {
      code: 'AUTH_USER_LINK_LIMIT_EXCEEDED',
      message: 'You have reached the maximum link creation limit. Please contact support if you need higher limits.',
    },
  },
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'AUTH_USER_LINK_LIMIT_EXCEEDED',
        message: 'You have reached the maximum link creation limit. Please contact support if you need higher limits.',
      },
    });
  },
});

/**
 * Plan-based rate limiters
 * These can be applied based on user's subscription plan
 *
 * Usage example:
 * router.post('/shorten', authenticateToken, getPlanBasedLimiter, shortenUrlController);
 */

// Free plan: 10 links per hour
export const freePlanLimiter = rateLimit({
  store: createRateLimitStore('plan-free'),
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: {
    success: false,
    error: {
      code: 'FREE_PLAN_LIMIT_EXCEEDED',
      message: 'Free plan limit: 10 links per hour. Upgrade to Pro for more.',
    },
  },
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'FREE_PLAN_LIMIT_EXCEEDED',
        message: 'Free plan limit: 10 links per hour. Upgrade to Pro for more.',
      },
    });
  },
});

// Pro plan: 100 links per hour
export const proPlanLimiter = rateLimit({
  store: createRateLimitStore('plan-pro'),
  windowMs: 60 * 60 * 1000,
  max: 100,
  message: {
    success: false,
    error: {
      code: 'PRO_PLAN_LIMIT_EXCEEDED',
      message: 'Pro plan limit: 100 links per hour. Upgrade to Business for more.',
    },
  },
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'PRO_PLAN_LIMIT_EXCEEDED',
        message: 'Pro plan limit: 100 links per hour. Upgrade to Business for more.',
      },
    });
  },
});

// Business plan: 500 links per hour
export const businessPlanLimiter = rateLimit({
  store: createRateLimitStore('plan-business'),
  windowMs: 60 * 60 * 1000,
  max: 500,
  message: {
    success: false,
    error: {
      code: 'BUSINESS_PLAN_LIMIT_EXCEEDED',
      message: 'Business plan limit: 500 links per hour.',
    },
  },
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'BUSINESS_PLAN_LIMIT_EXCEEDED',
        message: 'Business plan limit: 500 links per hour.',
      },
    });
  },
});

// Enterprise plan: No rate limit (very high limit)
export const enterprisePlanLimiter = rateLimit({
  store: createRateLimitStore('plan-enterprise'),
  windowMs: 60 * 60 * 1000,
  max: 10000, // Effectively unlimited
  skipSuccessfulRequests: false,
});

// No-op limiter for authenticated users (effectively no limit)
export const noOpLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 100000, // Extremely high limit that will never be reached
  skip: () => true, // Skip all requests
});

const tooManyRequests = (code: string, message: string) => (_req: Request, res: Response): void => {
  res.status(429).json({ success: false, error: { code, message } });
};

/**
 * Limits for the endpoints that send an email to an address given by anyone:
 * one per IP, and one per target so that many IPs cannot flood one mailbox.
 * They count every request, since these endpoints always report success.
 */
export const emailRequestIpLimiter = rateLimit({
  store: createRateLimitStore('email-ip'),
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10,
  handler: tooManyRequests('EMAIL_LIMIT_EXCEEDED', 'Too many email requests, please try again later.'),
});

/** Must be used after the request body has been validated */
export const emailRequestTargetLimiter = rateLimit({
  store: createRateLimitStore('email-target'),
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 3,
  keyGenerator: (req: Request) => `email:${String(req.body?.email).trim().toLowerCase()}`,
  handler: tooManyRequests('EMAIL_LIMIT_EXCEEDED', 'Too many email requests, please try again later.'),
});

/** Stops guessing of the current password. Must be used after authenticateToken. */
export const changePasswordLimiter = rateLimit({
  store: createRateLimitStore('password-change'),
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5,
  keyGenerator: (req: Request) => `user:${(req as AuthRequest).user?.id}`,
  handler: tooManyRequests(
    'PASSWORD_CHANGE_LIMIT_EXCEEDED',
    'Too many password change attempts, please try again later.'
  ),
});

/**
 * Value of Express's "trust proxy" setting from TRUST_PROXY: a number of hops,
 * true/false, or a comma-separated list of proxy addresses and subnets. It must
 * match the deployment, because the IP-based limits rely on the resulting address.
 */
export const parseTrustProxy = (value?: string): number | boolean | string[] => {
  const setting = value?.trim() ?? '';
  if (setting === '') return 1;
  if (/^\d+$/.test(setting)) return Number(setting);
  if (/^(true|false)$/i.test(setting)) return setting.toLowerCase() === 'true';
  return setting.split(',').map((entry) => entry.trim()).filter(Boolean);
};

/**
 * Allowed origins from a comma-separated list. A wildcard is dropped: it cannot
 * be combined with credentials, which this API needs for its refresh cookie.
 */
export const parseCorsOrigins = (value: string): string[] => {
  const origins = value
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (origins.includes('*')) {
    logger.warn('Ignoring "*" in the CORS origins: list the allowed origins in CORS_ORIGIN');
  }
  return origins.filter((origin) => origin !== '*');
};
