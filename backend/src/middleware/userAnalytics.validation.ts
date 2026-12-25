import { Request, Response, NextFunction } from 'express';
import { rateLimit } from 'express-rate-limit';
import Joi from 'joi';
import { ValidationError } from '../utils/errorHandler';
import { AuthRequest } from './auth.middleware';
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
  (req: Request, _res: Response, next: NextFunction): void => {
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

    setValidatedQuery(req, { ...value, startDate, endDate });
    next();
  };

export const validateUserRangeQuery = validateRange(rangeSchema);
export const validateUserTimelineQuery = validateRange(timelineSchema);

const perUserLimiter = (max: number) =>
  rateLimit({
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
export const userAnalyticsLimiter = perUserLimiter(120);
export const userAnalyticsExportLimiter = perUserLimiter(10);
