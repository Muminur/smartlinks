import { Request, Response, NextFunction } from 'express';
import { rateLimit } from 'express-rate-limit';
import Joi from 'joi';
import { getRetentionWindow } from '../services/analytics.service';
import { ValidationError } from '../utils/errorHandler';
import { AuthRequest } from './auth.middleware';
import { createRateLimitStore } from './rateLimiter';
import { setValidatedQuery } from './validateRequest';

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const DEFAULT_DAYS = 30;

/** Longest range in days: the same limits as for a single link */
const MAX_DAYS = 2 * 365;
const TIMELINE_MAX_DAYS: Record<string, number> = {
  hour: 7,
  day: 365,
  week: 2 * 365,
  month: 5 * 365,
};

/**
 * What an analytics answer says about the history that the plan of the user includes.
 * JSON answers carry it as `retention` next to `data`, every answer in RETENTION_HEADER.
 */
export interface AnalyticsRetention {
  /** Days of history in the plan */
  days: number;
  /** The first moment that the plan includes: no figure counts a click from before it */
  earliestDate: Date;
  /** Whether the answer starts later than the request asked for, because of the plan */
  limited: boolean;
}

/** Carries the retention as JSON, for answers that are files */
export const RETENTION_HEADER = 'X-Analytics-Retention';

const getRetention = (res: Response): AnalyticsRetention | undefined =>
  res.locals.analyticsRetention as AnalyticsRetention | undefined;

const setRetention = (res: Response, retention: AnalyticsRetention): void => {
  res.locals.analyticsRetention = retention;
  res.setHeader(RETENTION_HEADER, JSON.stringify(retention));
};

/**
 * Looks up how much history the plan of the user includes, and makes every answer of
 * the routes behind it say so. The start of each query is limited with limitHistory.
 * Must run after authenticateToken.
 */
export const loadAnalyticsRetention = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = (req as AuthRequest).user?.id;
    if (!userId) {
      next();
      return;
    }

    setRetention(res, { ...(await getRetentionWindow(userId)), limited: false });
    // Keep what the CORS middleware exposes already
    res.setHeader(
      'Access-Control-Expose-Headers',
      [res.getHeader('Access-Control-Expose-Headers'), RETENTION_HEADER]
        .flat()
        .filter(Boolean)
        .join(', ')
    );

    const sendJson = res.json.bind(res);
    res.json = (body?: unknown) => {
      const isSuccess = typeof body === 'object' && (body as { success?: unknown })?.success === true;
      return sendJson(isSuccess ? { ...body, retention: getRetention(res) } : body);
    };
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Where the history of a query starts: at `start`, or where the plan of the user starts
 * if that is later. Without `start` the query asks for all history. The answer is marked
 * as limited when the start was moved. Outside loadAnalyticsRetention, nothing is limited.
 */
export const limitHistory = (res: Response, start?: Date): Date | undefined => {
  const retention = getRetention(res);
  if (!retention || (start && start >= retention.earliestDate)) {
    return start;
  }
  setRetention(res, { ...retention, limited: true });
  return retention.earliestDate;
};

/** A range that starts no earlier than the plan allows. A range that ends before that becomes empty. */
export const withinRetention = <T extends { startDate?: Date; endDate?: Date }>(
  res: Response,
  range: T
): T => {
  const startDate = limitHistory(res, range.startDate);
  if (startDate === range.startDate) {
    return range;
  }
  const endDate = range.endDate && startDate && range.endDate < startDate ? startDate : range.endDate;
  return { ...range, startDate, endDate };
};

const dateSchema = Joi.date().iso().messages({
  'date.base': '{{#label}} must be a date in ISO 8601 format',
  'date.format': '{{#label}} must be a date in ISO 8601 format',
});

const rangeSchema = Joi.object({ startDate: dateSchema, endDate: dateSchema });

const timelineSchema = rangeSchema.keys({
  period: Joi.string().valid('hour', 'day', 'week', 'month').default('day'),
});

/**
 * Fill in a missing end (now) or start (30 days before the end, or less if the
 * longest range is shorter). "Now" is rounded up to the minute so that repeated
 * requests can share a cached result.
 */
export const completeDateRange = (
  range: { startDate?: Date; endDate?: Date },
  maxDays: number
): { startDate: Date; endDate: Date } => {
  const endDate = range.endDate ?? new Date(Math.ceil(Date.now() / MINUTE_MS) * MINUTE_MS);
  const startDate =
    range.startDate ??
    new Date(endDate.getTime() - Math.min(DEFAULT_DAYS, maxDays) * DAY_MS);
  return { startDate, endDate };
};

/**
 * Validate the query and fill in the date range. The limit applies to the
 * completed range, so leaving out one end does not get around it.
 */
const validateRange =
  (schema: Joi.ObjectSchema) =>
  (req: Request, res: Response, next: NextFunction): void => {
    const { error, value } = schema.validate(req.query, { stripUnknown: true });
    if (error) {
      next(new ValidationError(error.details[0].message));
      return;
    }

    const maxDays = value.period ? TIMELINE_MAX_DAYS[value.period] : MAX_DAYS;
    const { startDate, endDate } = completeDateRange(value, maxDays);

    if (startDate >= endDate) {
      next(new ValidationError('startDate must be before endDate'));
      return;
    }
    if (endDate.getTime() - startDate.getTime() > maxDays * DAY_MS) {
      next(
        new ValidationError(
          value.period
            ? `Date range cannot exceed ${maxDays} days for period '${value.period}'`
            : `Date range cannot exceed ${maxDays} days`
        )
      );
      return;
    }

    setValidatedQuery(req, withinRetention(res, { ...value, startDate, endDate }));
    next();
  };

export const validateUserRangeQuery = validateRange(rangeSchema);
export const validateUserTimelineQuery = validateRange(timelineSchema);

const perUserLimiter = (name: string, max: number) =>
  rateLimit({
    store: createRateLimitStore(name),
    windowMs: 60 * 1000, // 1 minute
    max,
    keyGenerator: (req: Request) => String((req as AuthRequest).user?.id),
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      error: {
        code: 'ANALYTICS_LIMIT_EXCEEDED',
        message: 'Too many analytics requests. Please try again later.',
      },
    },
  });

/**
 * Limits for signed-in users. The first covers all analytics endpoints together,
 * exports included; the second covers all exports, for one link or all of them.
 */
export const userAnalyticsLimiter = perUserLimiter('analytics-user', 120);
export const userAnalyticsExportLimiter = perUserLimiter('analytics-export', 10);
