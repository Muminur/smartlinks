import Joi from 'joi';
import { transactionIdSchema } from './payment.validation';

const TIERS = ['free', 'pro', 'business', 'enterprise'];
const PAID_TIERS = TIERS.slice(1);

export const prorationQuerySchema = Joi.object({
  targetTier: Joi.string()
    .valid(...PAID_TIERS)
    .required(),
});

export const upgradeSchema = Joi.object({
  targetTier: Joi.string()
    .valid(...PAID_TIERS)
    .required(),
  transactionId: transactionIdSchema,
});

export const downgradeSchema = Joi.object({
  targetTier: Joi.string()
    .valid(...TIERS)
    .required(),
});

export const cancelSchema = Joi.object({
  reason: Joi.string().trim().max(500).allow('').default(''),
  immediate: Joi.boolean().default(false),
});

/** Full card data must never reach this server */
const cardData = Joi.any().forbidden().messages({
  'any.unknown': 'Card numbers and security codes must not be sent to this API; send last4 only',
});

export const paymentMethodSchema = Joi.object({
  type: Joi.string().valid('credit_card', 'debit_card').default('credit_card'),
  last4: Joi.string()
    .pattern(/^\d{4}$/)
    .required()
    .messages({ 'string.pattern.base': 'last4 must be exactly 4 digits' }),
  expiryMonth: Joi.number().integer().min(1).max(12).required(),
  expiryYear: Joi.number().integer().min(2000).max(2100).required(),
  brand: Joi.string().trim().max(30),
  cardNumber: cardData,
  cvv: cardData,
  cvc: cardData,
});
