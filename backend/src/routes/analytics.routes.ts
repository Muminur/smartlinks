import { Router } from 'express';
import {
  getAnalyticsByLinkController,
  getAnalyticsSummaryController,
  getGeographicAnalyticsController,
  getDeviceAnalyticsController,
  getReferrerAnalyticsController,
  getTimeBasedAnalyticsController,
  getUserAnalyticsController,
  compareLinksController,
  exportAnalyticsCSVController,
  exportAnalyticsJSONController,
  getTrendingLinksController,
  getPerformanceMetricsController,
  generateCustomReportController,
  getAnalyticsAlertsController,
} from '../controllers/analytics.controller';
import {
  getUserTimelineController,
  getUserReferrersController,
  getUserDevicesController,
  getUserGeographicController,
  getUserPerformanceController,
  exportUserAnalyticsCSVController,
  exportUserAnalyticsJSONController,
} from '../controllers/userAnalytics.controller';
import { authenticateToken } from '../middleware/auth.middleware';
import {
  validateLinkIdParam,
  validateDateRangeQuery,
  validateTimelineQuery,
  validateCompareLinksQuery,
  validateLinkAnalyticsQuery,
} from '../middleware/analytics.validation';
import {
  validateUserRangeQuery,
  validateUserTimelineQuery,
  userAnalyticsLimiter,
  userAnalyticsExportLimiter,
  loadAnalyticsRetention,
} from '../middleware/userAnalytics.validation';
import { conditionalRateLimit } from '../middleware/smartRateLimiter';
import { createRateLimitStore } from '../middleware/rateLimiter';
import { rateLimit } from 'express-rate-limit';

const router = Router();

/**
 * Rate limiter for anonymous callers
 * 100 requests per minute per IP
 */
const analyticsRateLimiter = rateLimit({
  store: createRateLimitStore('analytics-anonymous'),
  windowMs: 60 * 1000, // 1 minute
  max: 100, // 100 requests per window
  message: {
    success: false,
    error: {
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many analytics requests. Please try again later.',
    },
  },
  standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
});

/**
 * All analytics routes require authentication
 */
router.use(authenticateToken);

/**
 * Limit requests per user (120 per minute). Must stay after authenticateToken,
 * which provides the user. Exports have a stricter limit on top.
 */
router.use(conditionalRateLimit(analyticsRateLimiter, userAnalyticsLimiter));

/**
 * Every query below reaches back only as far as the plan of the user includes, and
 * every answer says how far that is. The validators limit the ranges they are given;
 * controllers of queries without a range ask for the limit themselves.
 */
router.use(loadAnalyticsRetention);

/**
 * GET /api/analytics/link/:linkId
 * Get all analytics events for a specific link with pagination
 *
 * Query params:
 * - startDate: ISO date string (optional)
 * - endDate: ISO date string (optional)
 * - page: number (default: 1)
 * - limit: number (default: 100, max: 1000)
 *
 * Response:
 * {
 *   success: true,
 *   data: {
 *     data: [...analytics events],
 *     total: number,
 *     page: number,
 *     limit: number,
 *     totalPages: number
 *   }
 * }
 */
router.get(
  '/link/:linkId',
  validateLinkIdParam,
  validateDateRangeQuery,
  getAnalyticsByLinkController
);

/**
 * GET /api/analytics/link/:linkId/summary
 * Get aggregated analytics summary for a link
 *
 * Query params:
 * - startDate: ISO date string (optional)
 * - endDate: ISO date string (optional)
 *
 * Response:
 * {
 *   success: true,
 *   data: {
 *     totalClicks: number,
 *     uniqueVisitors: number,
 *     clicksByDate: [...],
 *     topCountries: [...],
 *     topDevices: [...],
 *     topBrowsers: [...],
 *     topOS: [...],
 *     topReferrers: [...],
 *     referrerTypeBreakdown: [...]
 *   }
 * }
 */
router.get(
  '/link/:linkId/summary',
  validateLinkIdParam,
  validateLinkAnalyticsQuery,
  getAnalyticsSummaryController
);

/**
 * GET /api/analytics/link/:linkId/geographic
 * Get geographic analytics for a link
 *
 * Query params:
 * - startDate: ISO date string (optional)
 * - endDate: ISO date string (optional)
 *
 * Response:
 * {
 *   success: true,
 *   data: {
 *     totalClicks: number,
 *     clicksByCountry: [...],
 *     clicksByRegion: [...],
 *     clicksByCity: [...]
 *   }
 * }
 */
router.get(
  '/link/:linkId/geographic',
  validateLinkIdParam,
  validateLinkAnalyticsQuery,
  getGeographicAnalyticsController
);

/**
 * GET /api/analytics/link/:linkId/devices
 * Get device analytics for a link
 *
 * Query params:
 * - startDate: ISO date string (optional)
 * - endDate: ISO date string (optional)
 *
 * Response:
 * {
 *   success: true,
 *   data: {
 *     totalClicks: number,
 *     deviceTypeBreakdown: [...],
 *     topDeviceBrands: [...],
 *     topDeviceModels: [...],
 *     osDistribution: [...],
 *     browserDistribution: [...]
 *   }
 * }
 */
router.get(
  '/link/:linkId/devices',
  validateLinkIdParam,
  validateLinkAnalyticsQuery,
  getDeviceAnalyticsController
);

/**
 * GET /api/analytics/link/:linkId/referrers
 * Get referrer analytics for a link
 *
 * Query params:
 * - startDate: ISO date string (optional)
 * - endDate: ISO date string (optional)
 *
 * Response:
 * {
 *   success: true,
 *   data: {
 *     totalClicks: number,
 *     topReferrers: [...],
 *     referrerTypeBreakdown: [...],
 *     utmCampaigns: [...]
 *   }
 * }
 */
router.get(
  '/link/:linkId/referrers',
  validateLinkIdParam,
  validateLinkAnalyticsQuery,
  getReferrerAnalyticsController
);

/**
 * GET /api/analytics/link/:linkId/timeline
 * Get time-based analytics for a link
 *
 * Query params:
 * - period: 'hour' | 'day' | 'week' | 'month' | 'year' (default: 'day')
 * - startDate: ISO date string (optional)
 * - endDate: ISO date string (optional)
 *
 * Response:
 * {
 *   success: true,
 *   data: {
 *     period: string,
 *     timeline: [{ period: string, clicks: number }, ...],
 *     dateRange: { startDate: Date | null, endDate: Date | null }
 *   }
 * }
 */
router.get(
  '/link/:linkId/timeline',
  validateLinkIdParam,
  validateTimelineQuery,
  getTimeBasedAnalyticsController
);

/**
 * GET /api/analytics/user
 * Get analytics summary for all user's links
 *
 * Response:
 * {
 *   success: true,
 *   data: {
 *     totalClicks: number,
 *     uniqueVisitors: number,
 *     totalLinks: number,
 *     topLinks: [...],
 *     geoDistribution: [...],
 *     deviceStats: [...],
 *     browserStats: [...]
 *   }
 * }
 */
router.get('/user', getUserAnalyticsController);

/**
 * GET /api/analytics/user/{timeline,referrers,devices,geographic,performance}
 * The same data as /link/:linkId/..., over all links the user owns
 *
 * Query params:
 * - startDate, endDate: ISO date strings (default: the last 30 days, max: 730 days)
 * - period (timeline only): 'hour' | 'day' | 'week' | 'month' (default: 'day').
 *   Maximum range: 7, 365, 730 and 1825 days. 'hour' defaults to the last 7 days.
 */
router.get(
  '/user/timeline',
  validateUserTimelineQuery,
  getUserTimelineController
);
router.get(
  '/user/referrers',
  validateUserRangeQuery,
  getUserReferrersController
);
router.get(
  '/user/devices',
  validateUserRangeQuery,
  getUserDevicesController
);
router.get(
  '/user/geographic',
  validateUserRangeQuery,
  getUserGeographicController
);
router.get(
  '/user/performance',
  validateUserRangeQuery,
  getUserPerformanceController
);

/**
 * GET /api/analytics/user/export/{csv,json}
 * Download the clicks on all links the user owns, newest first, at most 50,000.
 * X-Export-Truncated tells whether there were more.
 *
 * Query params: startDate, endDate (as above)
 */
router.get(
  '/user/export/csv',
  userAnalyticsExportLimiter,
  validateUserRangeQuery,
  exportUserAnalyticsCSVController
);
router.get(
  '/user/export/json',
  userAnalyticsExportLimiter,
  validateUserRangeQuery,
  exportUserAnalyticsJSONController
);

/**
 * GET /api/analytics/compare
 * Compare performance of multiple links side-by-side
 *
 * Query params:
 * - linkIds: Array of link IDs or comma-separated string (max 10)
 * - startDate: ISO date string (optional)
 * - endDate: ISO date string (optional)
 *
 * Response:
 * {
 *   success: true,
 *   data: {
 *     comparison: [
 *       {
 *         linkId: string,
 *         slug: string,
 *         shortUrl: string,
 *         title: string,
 *         clicks: number,
 *         uniqueVisitors: number,
 *         uniqueCountries: number,
 *         deviceTypes: [...],
 *         topCountries: [...]
 *       },
 *       ...
 *     ],
 *     dateRange: { startDate: Date | null, endDate: Date | null }
 *   }
 * }
 */
router.get('/compare', validateCompareLinksQuery, compareLinksController);

/**
 * GET /api/analytics/link/:linkId/export/csv
 * Export analytics to CSV file
 *
 * Query params:
 * - startDate: ISO date string (optional)
 * - endDate: ISO date string (optional)
 *
 * Response: CSV file download
 */
router.get(
  '/link/:linkId/export/csv',
  userAnalyticsExportLimiter,
  validateLinkIdParam,
  validateDateRangeQuery,
  exportAnalyticsCSVController
);

/**
 * GET /api/analytics/link/:linkId/export/json
 * Export analytics to JSON file
 *
 * Query params:
 * - startDate: ISO date string (optional)
 * - endDate: ISO date string (optional)
 *
 * Response: JSON file download
 */
router.get(
  '/link/:linkId/export/json',
  userAnalyticsExportLimiter,
  validateLinkIdParam,
  validateDateRangeQuery,
  exportAnalyticsJSONController
);

/**
 * GET /api/analytics/trending
 * Get trending links based on recent growth
 *
 * Query params:
 * - period: 'day' | 'week' | 'month' (default: 'week')
 * - limit: number (default: 10, max: 50)
 *
 * Response:
 * {
 *   success: true,
 *   data: [
 *     {
 *       linkId: string,
 *       slug: string,
 *       shortUrl: string,
 *       title: string,
 *       currentClicks: number,
 *       previousClicks: number,
 *       growthRate: number,
 *       growthPercentage: number
 *     },
 *     ...
 *   ]
 * }
 */
router.get('/trending', getTrendingLinksController);

/**
 * GET /api/analytics/link/:linkId/performance
 * Get performance metrics for a link
 *
 * Response:
 * {
 *   success: true,
 *   data: {
 *     totalClicks: number,
 *     uniqueVisitors: number,
 *     engagementRate: number,
 *     peakHour: number,
 *     hourlyDistribution: [...],
 *     dayOfWeekDistribution: [...],
 *     geographicDiversity: {...}
 *   }
 * }
 */
router.get(
  '/link/:linkId/performance',
  validateLinkIdParam,
  getPerformanceMetricsController
);

/**
 * POST /api/analytics/custom-report
 * Generate custom analytics report
 *
 * Body:
 * {
 *   linkIds: string[],
 *   metrics?: string[],
 *   startDate?: string,
 *   endDate?: string,
 *   groupBy?: 'day' | 'week' | 'month',
 *   includeGeo?: boolean,
 *   includeDevices?: boolean,
 *   includeReferrers?: boolean
 * }
 *
 * Response:
 * {
 *   success: true,
 *   data: {
 *     generatedAt: string,
 *     config: {...},
 *     links: [...]
 *   }
 * }
 */
router.post('/custom-report', generateCustomReportController);

/**
 * GET /api/analytics/alerts
 * Get analytics alerts for unusual activity
 *
 * Response:
 * {
 *   success: true,
 *   data: [
 *     {
 *       linkId: string,
 *       slug: string,
 *       type: 'traffic_spike' | 'traffic_drop' | 'new_countries' | 'new_referrers',
 *       severity: 'info' | 'warning' | 'critical',
 *       message: string,
 *       data: {...}
 *     },
 *     ...
 *   ]
 * }
 */
router.get('/alerts', getAnalyticsAlertsController);

export default router;
