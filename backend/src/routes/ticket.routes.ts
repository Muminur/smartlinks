import { Router, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  addTicketResponseController,
  createTicketController,
  getTicketController,
  getTicketsController,
} from '../controllers/ticket.controller';
import { authenticateToken, AuthRequest } from '../middleware/auth.middleware';
import {
  addTicketResponseSchema,
  createTicketSchema,
  ticketIdParamSchema,
  ticketsQuerySchema,
} from '../middleware/ticket.validation';
import { validateRequest } from '../middleware/validateRequest';
import { createRateLimitStore } from '../middleware/rateLimiter';

const router = Router();

/**
 * Hourly limit per user. Placed after validation, so that correcting a rejected
 * form does not use up the allowance.
 */
const hourlyLimiter = (name: string, max: number, code: string, message: string) =>
  rateLimit({
    windowMs: 60 * 60 * 1000, // 1 hour
    max,
    store: createRateLimitStore(name),
    keyGenerator: (req: Request) => `user:${(req as AuthRequest).user?.id}`,
    handler: (_req: Request, res: Response): void => {
      res.status(429).json({ success: false, error: { code, message } });
    },
  });

const createTicketLimiter = hourlyLimiter(
  'ticket-create',
  5,
  'TICKET_LIMIT_EXCEEDED',
  'You can open up to 5 tickets per hour. Please try again later.'
);

const ticketResponseLimiter = hourlyLimiter(
  'ticket-reply',
  20,
  'TICKET_RESPONSE_LIMIT_EXCEEDED',
  'You can send up to 20 replies per hour. Please try again later.'
);

// All ticket routes require authentication and only ever touch the caller's own tickets
router.use(authenticateToken);

/**
 * @route   POST /api/tickets
 * @desc    Open a support ticket
 * @access  Private
 * @body    subject, description, category (optional), priority (optional)
 */
router.post(
  '/',
  validateRequest({ body: createTicketSchema }),
  createTicketLimiter,
  createTicketController
);

/**
 * @route   GET /api/tickets
 * @desc    Get own tickets, newest first
 * @access  Private
 * @query   page, limit (max 50), status
 */
router.get('/', validateRequest({ query: ticketsQuerySchema }), getTicketsController);

/**
 * @route   GET /api/tickets/:id
 * @desc    Get one own ticket with its conversation
 * @access  Private
 */
router.get('/:id', validateRequest({ params: ticketIdParamSchema }), getTicketController);

/**
 * @route   POST /api/tickets/:id/responses
 * @desc    Reply to an own ticket; reopens it if it was resolved
 * @access  Private
 * @body    message
 */
router.post(
  '/:id/responses',
  validateRequest({ params: ticketIdParamSchema, body: addTicketResponseSchema }),
  ticketResponseLimiter,
  addTicketResponseController
);

export default router;
