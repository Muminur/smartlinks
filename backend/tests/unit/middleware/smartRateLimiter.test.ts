import express, { Application, Request, RequestHandler } from 'express';
import { rateLimit, RateLimitRequestHandler } from 'express-rate-limit';
import request from 'supertest';
import { AuthRequest } from '../../../src/middleware/auth.middleware';
import {
  createLinkLimiterForAuthUsers,
  createLinkLimiterForGuests,
} from '../../../src/middleware/rateLimiter';
import defaultExport, {
  conditionalRateLimit,
  createPlanBasedRateLimiter,
  getRateLimiterForRequest,
  RateLimitStrategies,
  smartApiLimiter,
  smartLinkCreationLimiter,
  smartRateLimiter,
} from '../../../src/middleware/smartRateLimiter';

interface Caller {
  id: string;
}

/**
 * An app with the limiter under test in front of one route. The first middleware stands
 * in for authenticateToken: the test names the caller in a header.
 */
const buildApp = (limiter: RequestHandler): Application => {
  const app = express();
  app.set('trust proxy', 1);
  app.use((req, _res, next) => {
    const caller = req.header('x-test-user');
    if (caller !== undefined) {
      (req as AuthRequest).user = {
        email: 'user@example.com',
        role: 'user',
        ...(JSON.parse(caller) as Caller),
      };
    }
    next();
  });
  app.use(limiter);
  app.use((_req, res) => {
    res.json({ ok: true });
  });
  return app;
};

let lastAddress = 0;
/** A client address no other test has used: the limiters count per address */
const newAddress = (): string => `198.51.100.${++lastAddress}`;

interface Outcome {
  status: number;
  /** Error code of a refusal */
  code?: string;
  /** The limit and what is left of it, as the limiter that ran reported them */
  limit?: number;
  remaining?: number;
}

const hit = async (app: Application, address: string, caller?: Caller): Promise<Outcome> => {
  const call = request(app).get('/').set('X-Forwarded-For', address);
  const { status, body, headers } = await (caller
    ? call.set('x-test-user', JSON.stringify(caller))
    : call);
  const header = (name: string): number | undefined => {
    const value = headers[`x-ratelimit-${name}`] ?? headers[`ratelimit-${name}`];
    return value === undefined ? undefined : Number(value);
  };
  return {
    status,
    code: body?.error?.code,
    limit: header('limit'),
    remaining: header('remaining'),
  };
};

/** A limiter of this test, with a limit no limiter of the application has */
const limiterOf = (limit: number): RateLimitRequestHandler =>
  rateLimit({ windowMs: 60 * 60 * 1000, limit });

const ALICE: Caller = { id: 'alice' };
const WITHOUT_ID: Caller = { id: '' };

describe('Smart rate limiters', () => {
  describe('smartLinkCreationLimiter', () => {
    const app = buildApp(smartLinkCreationLimiter);

    it('lets a guest create 10 links an hour', async () => {
      const address = newAddress();

      for (let used = 1; used <= 10; used++) {
        expect(await hit(app, address)).toEqual({ status: 200, limit: 10, remaining: 10 - used });
      }
      expect(await hit(app, address)).toMatchObject({
        status: 429,
        code: 'GUEST_LINK_LIMIT_EXCEEDED',
      });
    });

    it('tells a guest at the limit what an account gives, without promising what no plan has', async () => {
      const address = newAddress();
      for (let used = 1; used <= 10; used++) {
        await hit(app, address);
      }

      const refused = await request(app).get('/').set('X-Forwarded-For', address);

      expect(refused.status).toBe(429);
      expect(refused.body.error.message).toBe(
        'Visitors without an account can create 10 links per hour. Create a free account to create more.'
      );
      expect(refused.body.error.message).not.toMatch(/unlimited/i);
    });

    it('gives a signed-in user 1000, counted apart from the guests at the same address', async () => {
      const address = newAddress();

      expect(await hit(app, address)).toMatchObject({ limit: 10, remaining: 9 });
      expect(await hit(app, address, ALICE)).toEqual({ status: 200, limit: 1000, remaining: 999 });
      expect(await hit(app, address)).toMatchObject({ limit: 10, remaining: 8 });
      expect(await hit(app, address, ALICE)).toMatchObject({ limit: 1000, remaining: 998 });
    });

    it('treats a session without a user ID as a guest', async () => {
      expect(await hit(app, newAddress(), WITHOUT_ID)).toMatchObject({ limit: 10, remaining: 9 });
    });
  });

  describe('smartApiLimiter', () => {
    const app = buildApp(smartApiLimiter);

    it('does not limit a signed-in user', async () => {
      // No limiter counted the request: there is no limit to report
      expect(await hit(app, newAddress(), ALICE)).toEqual({ status: 200 });
    });

    it('applies the general API limit to a guest', async () => {
      const address = newAddress();

      expect(await hit(app, address)).toEqual({ status: 200, limit: 1000, remaining: 999 });
      expect(await hit(app, address)).toMatchObject({ remaining: 998 });
    });
  });

  describe('smartRateLimiter', () => {
    it('is the default export', () => {
      expect(defaultExport).toBe(smartRateLimiter);
    });

    it.each([[false], [true]])(
      'chooses the limiter by whether somebody is signed in (planBased: %s)',
      async (planBased) => {
        const app = buildApp(
          smartRateLimiter({
            authenticated: limiterOf(5),
            unauthenticated: limiterOf(2),
            planBased,
          })
        );
        const address = newAddress();

        expect(await hit(app, address, ALICE)).toEqual({ status: 200, limit: 5, remaining: 4 });
        expect(await hit(app, address)).toEqual({ status: 200, limit: 2, remaining: 1 });
        expect(await hit(app, address)).toMatchObject({ status: 200, remaining: 0 });
        expect((await hit(app, address)).status).toBe(429);
        // The guests used up their limit, the user has not
        expect(await hit(app, address, ALICE)).toMatchObject({ status: 200, remaining: 3 });
      }
    );

    it('falls back to the limiter for guests when the one for users fails', async () => {
      const broken = (() => {
        throw new Error('limiter is broken');
      }) as unknown as RateLimitRequestHandler;
      const app = buildApp(
        smartRateLimiter({ authenticated: broken, unauthenticated: limiterOf(2) })
      );
      const address = newAddress();

      expect(await hit(app, address, ALICE)).toEqual({ status: 200, limit: 2, remaining: 1 });
      expect(await hit(app, address, ALICE)).toMatchObject({ status: 200, remaining: 0 });
      expect((await hit(app, address, ALICE)).status).toBe(429);
    });
  });

  describe('createPlanBasedRateLimiter', () => {
    /** The limiter, and the user IDs it asked the plan of */
    const withPlan = (plan: () => Promise<string>) => {
      const asked: string[] = [];
      const app = buildApp(
        createPlanBasedRateLimiter((userId) => {
          asked.push(userId);
          return plan();
        })
      );
      return { app, asked };
    };

    it.each([
      ['free', 10],
      ['pro', 100],
      ['business', 500],
      ['enterprise', 10000],
      // However the plan is written
      ['PRO', 100],
      ['Enterprise', 10000],
      // A plan nobody knows gets the smallest limit
      ['platinum', 10],
    ])('gives a user on the "%s" plan %i link creations an hour', async (plan, limit) => {
      const { app, asked } = withPlan(async () => plan);

      expect(await hit(app, newAddress(), ALICE)).toEqual({
        status: 200,
        limit,
        remaining: limit - 1,
      });
      expect(asked).toEqual(['alice']);
    });

    it('refuses the 11th link of a user on the free plan', async () => {
      const { app } = withPlan(async () => 'free');
      const address = newAddress();

      for (let used = 1; used <= 10; used++) {
        expect((await hit(app, address, ALICE)).status).toBe(200);
      }
      expect(await hit(app, address, ALICE)).toMatchObject({
        status: 429,
        code: 'FREE_PLAN_LIMIT_EXCEEDED',
      });
    });

    it.each([
      ['nobody is signed in', undefined],
      ['the session has no user ID', WITHOUT_ID],
    ])('applies the limit for guests without looking up a plan when %s', async (_case, caller) => {
      const { app, asked } = withPlan(async () => 'enterprise');
      const address = newAddress();

      for (let used = 1; used <= 10; used++) {
        expect(await hit(app, address, caller)).toEqual({
          status: 200,
          limit: 10,
          remaining: 10 - used,
        });
      }
      expect(await hit(app, address, caller)).toMatchObject({
        status: 429,
        code: 'GUEST_LINK_LIMIT_EXCEEDED',
      });
      expect(asked).toEqual([]);
    });

    it('applies the limit of the free plan when the plan cannot be looked up', async () => {
      const { app } = withPlan(async () => {
        throw new Error('database is down');
      });
      const address = newAddress();

      for (let used = 1; used <= 10; used++) {
        expect(await hit(app, address, ALICE)).toEqual({
          status: 200,
          limit: 10,
          remaining: 10 - used,
        });
      }
      expect(await hit(app, address, ALICE)).toMatchObject({
        status: 429,
        code: 'FREE_PLAN_LIMIT_EXCEEDED',
      });
    });
  });

  describe('conditionalRateLimit', () => {
    it('applies the first limiter to guests and the second to signed-in users', async () => {
      const app = buildApp(conditionalRateLimit(limiterOf(2), limiterOf(5)));
      const address = newAddress();

      expect(await hit(app, address)).toEqual({ status: 200, limit: 2, remaining: 1 });
      expect(await hit(app, address, ALICE)).toEqual({ status: 200, limit: 5, remaining: 4 });
      // A session without a user ID proves nothing
      expect(await hit(app, address, WITHOUT_ID)).toEqual({ status: 200, limit: 2, remaining: 0 });
      expect((await hit(app, address)).status).toBe(429);
      expect(await hit(app, address, ALICE)).toMatchObject({ status: 200, remaining: 3 });
    });
  });

  describe('getRateLimiterForRequest', () => {
    const requestOf = (user?: Caller): Request => ({ user }) as unknown as Request;

    it('answers the link creation limiter for users when somebody is signed in', () => {
      expect(getRateLimiterForRequest(requestOf(ALICE))).toBe(createLinkLimiterForAuthUsers);
    });

    it.each([
      ['nobody is signed in', undefined],
      ['the session has no user ID', WITHOUT_ID],
    ])('answers the one for guests when %s', (_case, user) => {
      expect(getRateLimiterForRequest(requestOf(user))).toBe(createLinkLimiterForGuests);
    });
  });

  describe('RateLimitStrategies', () => {
    it.each([
      // [strategy, limit of a guest, limit of a signed-in user]
      ['linkCreation', 10, 1000],
      ['generalApi', 1000, undefined],
      ['public', 1000, 1000],
    ] as const)('%s: %s for guests, %s for users', async (name, guestLimit, userLimit) => {
      const app = buildApp(smartRateLimiter(RateLimitStrategies[name]));

      expect((await hit(app, newAddress())).limit).toBe(guestLimit);
      expect((await hit(app, newAddress(), ALICE)).limit).toBe(userLimit);
    });

    it('public: users and guests at one address share one limit', async () => {
      const app = buildApp(smartRateLimiter(RateLimitStrategies.public));
      const address = newAddress();

      expect((await hit(app, address)).remaining).toBe(999);
      expect((await hit(app, address, ALICE)).remaining).toBe(998);
    });
  });
});
