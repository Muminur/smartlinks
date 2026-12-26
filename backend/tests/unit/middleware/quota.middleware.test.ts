import { Request, Response, NextFunction } from 'express';
import {
  checkLinksQuota,
  checkClicksQuota,
  checkDomainsQuota,
  quotaWarningHeaders,
  requireFeature,
  requireActiveSubscription,
  requirePlanTier,
} from '../../../src/middleware/quota.middleware';
import { subscriptionService } from '../../../src/services/subscription.service';
import { logger } from '../../../src/utils/logger';

jest.mock('../../../src/services/subscription.service');
jest.mock('../../../src/utils/logger');

// Mock dynamic imports for User and Plan models
jest.mock('../../../src/models/user.model', () => ({
  default: {
    findById: jest.fn(),
  },
}));
jest.mock('../../../src/models/plan.model', () => ({
  default: {
    findByTier: jest.fn(),
  },
}));

const mockRequest = (overrides: Partial<Request> = {}): Request => {
  return {
    headers: {},
    user: null,
    ...overrides,
  } as Request;
};

const mockResponse = (): Response => {
  const res = {} as Response;
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  res.setHeader = jest.fn().mockReturnValue(res);
  return res;
};

const mockNext = jest.fn() as NextFunction;

describe('Quota Middleware', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('checkLinksQuota', () => {
    it('should allow link creation under quota', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      (subscriptionService.canCreateLink as jest.Mock).mockResolvedValue({
        allowed: true,
      });

      await checkLinksQuota(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
      expect(res.status).not.toHaveBeenCalled();
    });

    it('should reject link creation over quota', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      (subscriptionService.canCreateLink as jest.Mock).mockResolvedValue({
        allowed: false,
        reason: 'Monthly link limit reached',
      });
      (subscriptionService.getUsageStatistics as jest.Mock).mockResolvedValue({
        links: { used: 10, limit: 10, percentage: 100 },
        clicks: { used: 0, limit: 1000, percentage: 0 },
        domains: { used: 0, limit: 1, percentage: 0 },
      });

      await checkLinksQuota(req, res, mockNext);

      expect(res.status).toHaveBeenCalledWith(402);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: {
          code: 'QUOTA_EXCEEDED',
          type: 'links',
          message: 'Monthly link limit reached',
          usage: {
            used: 10,
            limit: 10,
            percentage: 100,
          },
          upgradeUrl: '/pricing',
        },
      });
      expect(mockNext).not.toHaveBeenCalled();
    });

    it('should return quota info in response', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      (subscriptionService.canCreateLink as jest.Mock).mockResolvedValue({
        allowed: false,
        reason: 'Quota exceeded',
      });
      (subscriptionService.getUsageStatistics as jest.Mock).mockResolvedValue({
        links: { used: 100, limit: 100, percentage: 100 },
        clicks: { used: 0, limit: 10000, percentage: 0 },
        domains: { used: 0, limit: 5, percentage: 0 },
      });

      await checkLinksQuota(req, res, mockNext);

      const jsonCall = (res.json as jest.Mock).mock.calls[0][0];
      expect(jsonCall.error.usage).toEqual({
        used: 100,
        limit: 100,
        percentage: 100,
      });
    });

    it('should skip for unauthenticated users', async () => {
      const req = mockRequest();
      const res = mockResponse();

      await checkLinksQuota(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
      expect(subscriptionService.canCreateLink).not.toHaveBeenCalled();
    });
  });

  describe('checkClicksQuota', () => {
    it('should track clicks under quota', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      (subscriptionService.canTrackClick as jest.Mock).mockResolvedValue({
        allowed: true,
      });

      await checkClicksQuota(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
      expect((req as any).quotaExceeded).toBeUndefined();
    });

    it('should warn when approaching quota', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      (subscriptionService.canTrackClick as jest.Mock).mockResolvedValue({
        allowed: false,
        reason: 'Click tracking limit reached',
      });
      (subscriptionService.getUsageStatistics as jest.Mock).mockResolvedValue({
        links: { used: 5, limit: 10, percentage: 50 },
        clicks: { used: 1000, limit: 1000, percentage: 100 },
        domains: { used: 0, limit: 1, percentage: 0 },
      });

      await checkClicksQuota(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
      expect((req as any).quotaExceeded).toBe(true);
    });

    it('should skip for unauthenticated users', async () => {
      const req = mockRequest();
      const res = mockResponse();

      await checkClicksQuota(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
      expect(subscriptionService.canTrackClick).not.toHaveBeenCalled();
    });
  });

  describe('checkDomainsQuota', () => {
    it('should allow domain addition under quota', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      (subscriptionService.canAddDomain as jest.Mock).mockResolvedValue({
        allowed: true,
      });

      await checkDomainsQuota(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
    });

    it('should reject domain addition over quota', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      (subscriptionService.canAddDomain as jest.Mock).mockResolvedValue({
        allowed: false,
        reason: 'Domain limit reached',
      });
      (subscriptionService.getUsageStatistics as jest.Mock).mockResolvedValue({
        links: { used: 5, limit: 10, percentage: 50 },
        clicks: { used: 100, limit: 1000, percentage: 10 },
        domains: { used: 5, limit: 5, percentage: 100 },
      });

      await checkDomainsQuota(req, res, mockNext);

      expect(res.status).toHaveBeenCalledWith(402);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: {
          code: 'QUOTA_EXCEEDED',
          type: 'domains',
          message: 'Domain limit reached',
          usage: {
            used: 5,
            limit: 5,
            percentage: 100,
          },
          upgradeUrl: '/pricing',
        },
      });
    });

    it('should require authentication', async () => {
      const req = mockRequest();
      const res = mockResponse();

      await checkDomainsQuota(req, res, mockNext);

      expect(res.status).toHaveBeenCalledWith(401);
    });
  });

  describe('plan-based quotas', () => {
    it('should apply free plan limits', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      (subscriptionService.canCreateLink as jest.Mock).mockResolvedValue({
        allowed: false,
        reason: 'Free plan limit: 10 links per month',
      });
      (subscriptionService.getUsageStatistics as jest.Mock).mockResolvedValue({
        links: { used: 10, limit: 10, percentage: 100 },
        clicks: { used: 100, limit: 1000, percentage: 10 },
        domains: { used: 0, limit: 0, percentage: 0 },
      });

      await checkLinksQuota(req, res, mockNext);

      expect(res.status).toHaveBeenCalledWith(402);
    });

    it('should apply pro plan limits', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      (subscriptionService.canCreateLink as jest.Mock).mockResolvedValue({
        allowed: false,
        reason: 'Pro plan limit: 100 links per month',
      });
      (subscriptionService.getUsageStatistics as jest.Mock).mockResolvedValue({
        links: { used: 100, limit: 100, percentage: 100 },
        clicks: { used: 5000, limit: 10000, percentage: 50 },
        domains: { used: 3, limit: 5, percentage: 60 },
      });

      await checkLinksQuota(req, res, mockNext);

      expect(res.status).toHaveBeenCalledWith(402);
    });

    it('should apply business plan limits', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      (subscriptionService.canCreateLink as jest.Mock).mockResolvedValue({
        allowed: true,
      });

      await checkLinksQuota(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
    });
  });

  describe('quotaWarningHeaders', () => {
    it('should add warning headers when approaching limits', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      (subscriptionService.checkQuotaUsage as jest.Mock).mockResolvedValue({
        links: { used: 8, limit: 10, percentage: 80, warningLevel: 'warning' },
        clicks: { used: 500, limit: 1000, percentage: 50, warningLevel: 'normal' },
        domains: { used: 4, limit: 5, percentage: 80, warningLevel: 'warning' },
      });

      await quotaWarningHeaders(req, res, mockNext);

      expect(res.setHeader).toHaveBeenCalledWith('X-Quota-Links-Warning', 'warning');
      expect(res.setHeader).toHaveBeenCalledWith('X-Quota-Links-Used', '8');
      expect(res.setHeader).toHaveBeenCalledWith('X-Quota-Links-Limit', '10');
      expect(mockNext).toHaveBeenCalledWith();
    });

    it('should skip for unauthenticated users', async () => {
      const req = mockRequest();
      const res = mockResponse();

      await quotaWarningHeaders(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
      expect(res.setHeader).not.toHaveBeenCalled();
    });

    it('should not fail request if quota check fails', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      (subscriptionService.checkQuotaUsage as jest.Mock).mockRejectedValue(
        new Error('Service unavailable')
      );

      await quotaWarningHeaders(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe('requireFeature', () => {
    const DAY_MS = 24 * 60 * 60 * 1000;

    /** Runs the middleware for a user as stored; a plan document saying otherwise is ignored */
    const requireFor = async (
      feature: Parameters<typeof requireFeature>[0],
      user: object | null
    ): Promise<Response> => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();
      const User = (await import('../../../src/models/user.model')).default;
      const Plan = (await import('../../../src/models/plan.model')).default;
      (User.findById as jest.Mock) = jest.fn().mockResolvedValue(user);
      const storedPlan = { hasFeature: jest.fn().mockReturnValue(user === null) };
      (Plan.findByTier as jest.Mock) = jest.fn().mockResolvedValue(storedPlan);

      await requireFeature(feature)(req, res, mockNext);

      expect(Plan.findByTier).not.toHaveBeenCalled();
      return res;
    };

    const expectRefusal = (res: Response, feature: string): void => {
      expect(mockNext).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(402);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          error: expect.objectContaining({ code: 'FEATURE_NOT_AVAILABLE', feature }),
        })
      );
    };

    it('allows a feature that the plan table gives to the plan of the user', async () => {
      await requireFor('passwordProtection', { id: 'user123', plan: { type: 'pro' } });

      expect(mockNext).toHaveBeenCalledWith();
    });

    it('allows QR codes on the free plan', async () => {
      await requireFor('qrCodes', { id: 'user123', plan: { type: 'free' } });

      expect(mockNext).toHaveBeenCalledWith();
    });

    it('refuses a feature that the plan table does not give to the plan', async () => {
      const res = await requireFor('passwordProtection', { id: 'user123', plan: { type: 'free' } });

      expectRefusal(res, 'passwordProtection');
    });

    it('refuses the feature of a paid plan whose access has ended', async () => {
      const res = await requireFor('passwordProtection', {
        id: 'user123',
        plan: { type: 'pro', endDate: new Date(Date.now() - DAY_MS), autoRenew: false },
      });

      expectRefusal(res, 'passwordProtection');
    });

    it('refuses when the user no longer exists', async () => {
      const res = await requireFor('customSlugs', null);

      expectRefusal(res, 'customSlugs');
    });
  });

  describe('requireActiveSubscription', () => {
    it('should allow free plan users', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      (subscriptionService.getCurrentSubscription as jest.Mock).mockResolvedValue({
        plan: 'free',
        startDate: new Date(),
      });

      await requireActiveSubscription(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
    });

    it('should allow active paid subscriptions', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      const futureDate = new Date();
      futureDate.setMonth(futureDate.getMonth() + 1);

      (subscriptionService.getCurrentSubscription as jest.Mock).mockResolvedValue({
        plan: 'pro',
        startDate: new Date(),
        endDate: futureDate,
      });

      await requireActiveSubscription(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
    });

    it('should reject expired subscriptions', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      const pastDate = new Date();
      pastDate.setMonth(pastDate.getMonth() - 1);

      // As the service reports a paid plan whose access is over: the free plan applies,
      // and the plan that ended is named beside it
      (subscriptionService.getCurrentSubscription as jest.Mock).mockResolvedValue({
        plan: 'free',
        isActive: true,
        startDate: pastDate,
        endDate: null,
        endedPlan: { plan: 'pro', name: 'Pro', endedAt: pastDate, wasTrial: false },
      });

      await requireActiveSubscription(req, res, mockNext);

      expect(mockNext).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(402);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          error: expect.objectContaining({
            code: 'SUBSCRIPTION_EXPIRED',
          }),
        })
      );
    });
  });

  describe('requirePlanTier', () => {
    it('should allow users with exact required tier', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      (subscriptionService.getCurrentSubscription as jest.Mock).mockResolvedValue({
        plan: 'pro',
      });

      const middleware = requirePlanTier('pro');
      await middleware(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
    });

    it('should allow users with higher tier', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      (subscriptionService.getCurrentSubscription as jest.Mock).mockResolvedValue({
        plan: 'enterprise',
      });

      const middleware = requirePlanTier('pro');
      await middleware(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
    });

    it('should reject users with lower tier', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      (subscriptionService.getCurrentSubscription as jest.Mock).mockResolvedValue({
        plan: 'free',
      });

      const middleware = requirePlanTier('pro');
      await middleware(req, res, mockNext);

      expect(res.status).toHaveBeenCalledWith(402);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          error: expect.objectContaining({
            code: 'PLAN_TIER_REQUIRED',
            currentPlan: 'free',
            requiredPlan: 'pro',
          }),
        })
      );
    });
  });
});
