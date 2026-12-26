import Joi from 'joi';
import { Request, Response, NextFunction } from 'express';
import { ValidationError } from '../utils/errorHandler';
import { completeDateRange, withinRetention } from './userAnalytics.validation';
import { setValidatedQuery } from './validateRequest';

/**
 * Joi schema for MongoDB ObjectId validation
 */
const objectIdSchema = Joi.string()
  .pattern(/^[0-9a-fA-F]{24}$/)
  .required()
  .messages({
    'string.pattern.base': 'Invalid link ID format',
    'any.required': 'Link ID is required',
  });

/**
 * Joi schema for array of MongoDB ObjectIds
 */
const objectIdArraySchema = Joi.array()
  .items(
    Joi.string()
      .pattern(/^[0-9a-fA-F]{24}$/)
      .messages({
        'string.pattern.base': 'Invalid link ID format',
      })
  )
  .min(1)
  .max(10)
  .required()
  .messages({
    'array.min': 'At least one link ID is required',
    'array.max': 'Cannot compare more than 10 links at once',
    'any.required': 'Link IDs are required',
  });

/**
 * Joi schema for date validation
 */
const dateSchema = Joi.date().iso().messages({
  'date.base': 'Invalid date format. Use ISO 8601 format (e.g., 2025-11-13T00:00:00Z)',
  'date.format': 'Date must be in ISO 8601 format',
});

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 2 * 365;

/** Longest range per timeline period, in days */
const TIMELINE_MAX_DAYS: Record<string, number> = {
  hour: 7,
  day: 365,
  week: 2 * 365,
  month: 5 * 365,
  year: 10 * 365,
};

/**
 * Fill in missing dates, then check the range. In this order, leaving out a
 * date does not get around the limit.
 */
const checkDateRange = (
  value: { startDate?: Date; endDate?: Date },
  helpers: Joi.CustomHelpers,
  maxDays: number,
  tooLong: string
): unknown => {
  const range = completeDateRange(value, maxDays);
  if (range.startDate >= range.endDate) {
    return helpers.message({ custom: 'Start date must be before end date' });
  }
  if (range.endDate.getTime() - range.startDate.getTime() > maxDays * DAY_MS) {
    return helpers.message({ custom: tooLong });
  }
  return { ...value, ...range };
};

/**
 * Joi schema for pagination parameters
 */
const paginationSchema = Joi.object({
  page: Joi.number().integer().min(1).default(1).messages({
    'number.base': 'Page must be a number',
    'number.integer': 'Page must be an integer',
    'number.min': 'Page must be at least 1',
  }),
  limit: Joi.number().integer().min(1).max(1000).default(100).messages({
    'number.base': 'Limit must be a number',
    'number.integer': 'Limit must be an integer',
    'number.min': 'Limit must be at least 1',
    'number.max': 'Limit cannot exceed 1000',
  }),
});

/**
 * Joi schema for date range query parameters
 */
const dateRangeSchema = Joi.object({
  startDate: dateSchema.optional().messages({
    'any.required': 'Start date is required',
  }),
  endDate: dateSchema.optional().messages({
    'any.required': 'End date is required',
  }),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(1000).default(100),
}).custom((value, helpers) =>
  checkDateRange(value, helpers, MAX_RANGE_DAYS, 'Date range cannot exceed 2 years')
);

/**
 * Joi schema for timeline period parameter
 */
const timelinePeriodSchema = Joi.object({
  period: Joi.string()
    .valid('hour', 'day', 'week', 'month', 'year')
    .default('day')
    .messages({
      'any.only': 'Period must be one of: hour, day, week, month, year',
    }),
  startDate: dateSchema.optional(),
  endDate: dateSchema.optional(),
}).custom((value, helpers) => {
  const maxDays = TIMELINE_MAX_DAYS[value.period];
  return checkDateRange(
    value,
    helpers,
    maxDays,
    `Date range for '${value.period}' period cannot exceed ${maxDays} days`
  );
});

/**
 * Joi schema for compare links query parameters
 */
const compareLinksSchema = Joi.object({
  linkIds: Joi.alternatives()
    .try(
      // Accept comma-separated string
      Joi.string().custom((value, helpers) => {
        const ids = value.split(',').map((id: string) => id.trim());
        if (ids.length < 1 || ids.length > 10) {
          return helpers.message({
            custom: 'Must provide between 1 and 10 link IDs',
          });
        }
        // Validate each ID
        for (const id of ids) {
          if (!/^[0-9a-fA-F]{24}$/.test(id)) {
            return helpers.message({
              custom: `Invalid link ID format: ${id}`,
            });
          }
        }
        return ids;
      }),
      // Accept array
      objectIdArraySchema
    )
    .required()
    .messages({
      'any.required': 'linkIds parameter is required',
    }),
  startDate: dateSchema.optional(),
  endDate: dateSchema.optional(),
}).custom((value, helpers) =>
  // Without any dates, links are compared over all time
  value.startDate || value.endDate
    ? checkDateRange(value, helpers, MAX_RANGE_DAYS, 'Date range cannot exceed 2 years')
    : value
);

/**
 * Middleware to validate link ID parameter
 */
export const validateLinkIdParam = (
  req: Request,
  _res: Response,
  next: NextFunction
): void => {
  try {
    const schema = Joi.object({
      linkId: objectIdSchema,
    });

    const { error, value } = schema.validate(req.params);

    if (error) {
      throw new ValidationError(error.details[0].message);
    }

    req.params = value;
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Middleware to validate date range query parameters
 */
export const validateDateRangeQuery = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  try {
    const { error, value } = dateRangeSchema.validate(req.query, {
      stripUnknown: true,
    });

    if (error) {
      throw new ValidationError(error.details[0].message);
    }

    setValidatedQuery(req, withinRetention(res, value));
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Middleware to validate timeline query parameters
 */
export const validateTimelineQuery = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  try {
    const { error, value } = timelinePeriodSchema.validate(req.query, {
      stripUnknown: true,
    });

    if (error) {
      throw new ValidationError(error.details[0].message);
    }

    setValidatedQuery(req, withinRetention(res, value));
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Middleware to validate compare links query parameters
 */
export const validateCompareLinksQuery = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  try {
    const { error, value } = compareLinksSchema.validate(req.query, {
      stripUnknown: true,
    });

    if (error) {
      throw new ValidationError(error.details[0].message);
    }

    // Convert comma-separated string to array if needed
    if (typeof value.linkIds === 'string') {
      value.linkIds = value.linkIds.split(',').map((id: string) => id.trim());
    }

    setValidatedQuery(req, withinRetention(res, value));
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Middleware to validate pagination query parameters
 */
export const validatePaginationQuery = (
  req: Request,
  _res: Response,
  next: NextFunction
): void => {
  try {
    const { error, value } = paginationSchema.validate(req.query, {
      stripUnknown: true,
    });

    if (error) {
      throw new ValidationError(error.details[0].message);
    }

    setValidatedQuery(req, value);
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Combined middleware for link analytics with date range and pagination
 */
export const validateLinkAnalyticsQuery = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  try {
    const combinedSchema = dateRangeSchema.concat(
      Joi.object({
        // Allow additional query parameters that might be needed
      })
    );

    const { error, value } = combinedSchema.validate(req.query, {
      stripUnknown: true,
    });

    if (error) {
      throw new ValidationError(error.details[0].message);
    }

    setValidatedQuery(req, withinRetention(res, value));
    next();
  } catch (error) {
    next(error);
  }
};
