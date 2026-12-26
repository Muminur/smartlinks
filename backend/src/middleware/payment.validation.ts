import net from 'net';
import { Request, Response, NextFunction } from 'express';
import { rateLimit } from 'express-rate-limit';
import Joi from 'joi';
import { config } from '../config/env';
import { hashIp } from '../utils/analytics.utils';
import { ForbiddenError } from '../utils/errorHandler';
import { logger } from '../utils/logger';
import { AuthRequest } from './auth.middleware';
import { createRateLimitStore } from './rateLimiter';

/**
 * Redirect targets must stay on our own frontend (no open redirects)
 */
const frontendUrlSchema = Joi.string()
  .uri({ scheme: ['http', 'https'] })
  .max(2048)
  .custom((value: string, helpers) =>
    new URL(value).origin === new URL(config.FRONTEND_URL).origin
      ? value
      : helpers.error('string.frontendUrl')
  )
  .messages({ 'string.frontendUrl': '{{#label}} must be a URL of this application' });

export const transactionIdSchema = Joi.string()
  .trim()
  .pattern(/^[A-Za-z0-9_-]{1,100}$/)
  .messages({ 'string.pattern.base': 'Invalid transaction ID format' });

const text = (max: number): Joi.StringSchema => Joi.string().trim().max(max).allow('');

export const paymentIdSchema = Joi.object({
  id: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({ 'string.pattern.base': 'Invalid payment ID format' }),
});

export const createCheckoutSchema = Joi.object({
  planId: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Invalid plan ID format',
      'any.required': 'Plan ID is required',
    }),
  billingDetails: Joi.object({
    name: text(100),
    email: Joi.string().trim().email().max(254),
    address: Joi.object({
      line1: text(200),
      line2: text(200),
      city: text(100),
      state: text(100),
      postalCode: text(20),
      country: Joi.string().trim().length(2).uppercase(),
    }),
  }),
  successUrl: frontendUrlSchema,
  cancelUrl: frontendUrlSchema,
});

export const verifyPaymentSchema = Joi.object({
  transactionId: transactionIdSchema.required(),
});

export const refundSchema = Joi.object({
  amount: Joi.number().positive().precision(2).max(1000000),
  reason: Joi.string().trim().min(3).max(500).required(),
});

export const paymentHistoryQuerySchema = Joi.object({
  page: Joi.number().integer().min(1).max(10000).default(1),
  limit: Joi.number().integer().min(1).max(100).default(10),
  status: Joi.string().valid('pending', 'completed', 'failed', 'refunded', 'cancelled'),
  startDate: Joi.date().iso(),
  endDate: Joi.date()
    .iso()
    .when('startDate', { is: Joi.exist(), then: Joi.date().min(Joi.ref('startDate')) }),
});

export const paymentStatsQuerySchema = Joi.object({
  startDate: Joi.date().iso(),
  endDate: Joi.date()
    .iso()
    .when('startDate', { is: Joi.exist(), then: Joi.date().min(Joi.ref('startDate')) }),
});

/**
 * Limits calls that reach the payment gateway, per user.
 * Must be used after authenticateToken middleware.
 */
export const gatewayLimiter = rateLimit({
  store: createRateLimitStore('payment-gateway'),
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyGenerator: (req: Request): string => (req as AuthRequest).user?.id || 'anonymous',
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'PAYMENT_LIMIT_EXCEEDED',
        message: 'Too many payment requests. Please try again later.',
      },
    });
  },
});

/**
 * Optional IP allow-list for the payment webhook.
 *
 * 2Checkout publishes no fixed list, so the addresses come from
 * WEBHOOK_ALLOWED_IPS (comma separated IPs or CIDR ranges). Without a list only
 * the signature protects the endpoint, which is sufficient on its own.
 */
export const checkWebhookIp = (req: Request, _res: Response, next: NextFunction): void => {
  const enabled = process.env.WEBHOOK_IP_CHECK_ENABLED?.toLowerCase() !== 'false';
  const entries = (process.env.WEBHOOK_ALLOWED_IPS || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  if (!enabled || entries.length === 0) {
    return next();
  }

  const allowed = new net.BlockList();
  for (const entry of entries) {
    const [address, prefix] = entry.split('/');
    const family = net.isIPv6(address) ? 'ipv6' : 'ipv4';
    try {
      if (prefix === undefined) {
        allowed.addAddress(address, family);
      } else {
        allowed.addSubnet(address, Number(prefix), family);
      }
    } catch {
      logger.error(`Ignoring invalid WEBHOOK_ALLOWED_IPS entry: ${entry}`);
    }
  }

  const ip = (req.ip || '').replace(/^::ffff:/i, '');
  if (net.isIP(ip) && allowed.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4')) {
    return next();
  }
  // The hash still tells whether rejected requests come from the same address
  logger.warn(`Rejected payment webhook from address hash ${hashIp(ip)}`);
  next(new ForbiddenError('Address not allowed'));
};
