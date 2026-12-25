import Joi from 'joi';
import { WEB_VITAL_NAMES, WEB_VITAL_RATINGS } from '../services/metrics.service';

// Longest value worth keeping: 10 minutes, in milliseconds
const MAX_VALUE = 600000;

/**
 * Validation schema for a Web Vitals report.
 * Mirrors the payload built by frontend/lib/vitals.ts.
 */
export const vitalsSchema = Joi.object({
  name: Joi.string()
    .valid(...WEB_VITAL_NAMES)
    .required(),
  value: Joi.number().min(0).max(MAX_VALUE).required(),
  rating: Joi.string()
    .valid(...WEB_VITAL_RATINGS)
    .required(),
  delta: Joi.number().min(-MAX_VALUE).max(MAX_VALUE).optional(),
  id: Joi.string()
    .max(100)
    .pattern(/^[\w-]+$/)
    .optional(),
  navigationType: Joi.string()
    .valid('navigate', 'reload', 'back-forward', 'back-forward-cache', 'prerender', 'restore')
    .optional(),
  page: Joi.string().max(2048).allow('').optional(),
  userAgent: Joi.string().max(1024).allow('').optional(),
  timestamp: Joi.date().iso().optional(),
}).required();
