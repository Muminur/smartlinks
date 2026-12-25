import Joi from 'joi';
import {
  MAX_TICKET_MESSAGE_LENGTH,
  MAX_TICKET_SUBJECT_LENGTH,
  TICKET_CATEGORIES,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
} from '../models/ticket.model';

/**
 * Plain text: line breaks are normalised to "\n", and control characters other
 * than newline and tab are rejected.
 */
const plainText = (min: number, max: number): Joi.StringSchema =>
  Joi.string()
    .trim()
    .replace(/\r\n?/g, '\n')
    .min(min)
    .max(max)
    .pattern(/^[\t\n\P{Cc}]*$/u)
    .required()
    .messages({ 'string.pattern.base': '{{#label}} contains unsupported control characters' });

export const ticketIdParamSchema = Joi.object({ id: Joi.string().hex().length(24).required() });

export const createTicketSchema = Joi.object({
  subject: plainText(3, MAX_TICKET_SUBJECT_LENGTH),
  description: plainText(10, MAX_TICKET_MESSAGE_LENGTH),
  category: Joi.string().valid(...TICKET_CATEGORIES),
  priority: Joi.string().valid(...TICKET_PRIORITIES),
}).required();

export const addTicketResponseSchema = Joi.object({
  message: plainText(1, MAX_TICKET_MESSAGE_LENGTH),
}).required();

export const ticketsQuerySchema = Joi.object({
  page: Joi.number().integer().min(1).max(10000).default(1),
  limit: Joi.number().integer().min(1).max(50).default(10),
  status: Joi.string().valid(...TICKET_STATUSES),
});
