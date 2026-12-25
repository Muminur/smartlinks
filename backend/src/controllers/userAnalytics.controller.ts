import { Request, Response, NextFunction } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import {
  DateRange,
  TimelinePeriod,
  getUserClickExport,
  getUserDeviceStats,
  getUserGeographicStats,
  getUserPerformance,
  getUserReferrerStats,
  getUserTimeline,
} from '../services/userAnalytics.service';
import { ApiResponse } from '../types';
import { UnauthorizedError } from '../utils/errorHandler';
import {
  DownloadFormat,
  MAX_EXPORT_EVENTS,
  datedFilename,
  sendDownload,
  toAnalyticsCsvChunks,
  toJsonChunks,
} from '../utils/exportUtils';

/**
 * Build a controller for a validated date range
 */
const forUser =
  (handler: (userId: string, range: DateRange, req: Request, res: Response) => Promise<void>) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = (req as AuthRequest).user?.id;
      if (!userId) {
        throw new UnauthorizedError('User not authenticated');
      }

      // Validation has filled in both dates
      const { startDate, endDate } = req.query as unknown as DateRange;
      await handler(userId, { startDate, endDate }, req, res);
    } catch (error) {
      next(error);
    }
  };

const forUserStats = (
  getStats: (userId: string, range: DateRange) => Promise<unknown>
) =>
  forUser(async (userId, range, _req, res) => {
    const response: ApiResponse = { success: true, data: await getStats(userId, range) };
    res.status(200).json(response);
  });

/** GET /api/analytics/user/referrers */
export const getUserReferrersController = forUserStats(getUserReferrerStats);

/** GET /api/analytics/user/devices */
export const getUserDevicesController = forUserStats(getUserDeviceStats);

/** GET /api/analytics/user/geographic */
export const getUserGeographicController = forUserStats(getUserGeographicStats);

/** GET /api/analytics/user/performance */
export const getUserPerformanceController = forUserStats(getUserPerformance);

/** GET /api/analytics/user/timeline */
export const getUserTimelineController = forUser(async (userId, range, req, res) => {
  const period = req.query.period as TimelinePeriod;
  const response: ApiResponse = {
    success: true,
    data: { period, timeline: await getUserTimeline(userId, period, range), dateRange: range },
  };
  res.status(200).json(response);
});

const exportController = (format: DownloadFormat) =>
  forUser(async (userId, range, _req, res) => {
    const { total, rows } = await getUserClickExport(userId, range);
    await sendDownload(
      res,
      {
        filename: datedFilename('analytics-all-links', format, total > MAX_EXPORT_EVENTS),
        format,
        total,
        limit: MAX_EXPORT_EVENTS,
      },
      format === 'csv'
        ? toAnalyticsCsvChunks(rows)
        : toJsonChunks(rows, total, { slug: null, dateRange: range })
    );
  });

/** GET /api/analytics/user/export/csv */
export const exportUserAnalyticsCSVController = exportController('csv');

/** GET /api/analytics/user/export/json */
export const exportUserAnalyticsJSONController = exportController('json');
