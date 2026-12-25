import { Request, Response } from 'express';
import { ticketService, TicketListOptions } from '../services/ticket.service';
import { ApiResponse } from '../types';
import { AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler } from '../middleware/errorMiddleware';
import { getRequiredParam } from '../utils/requestParams';
import { UnauthorizedError } from '../utils/errorHandler';

const getUserId = (req: Request): string => {
  const userId = (req as AuthRequest).user?.id;
  if (!userId) {
    throw new UnauthorizedError('User not authenticated');
  }
  return userId;
};

/**
 * Open a support ticket
 * POST /api/tickets
 */
export const createTicketController = asyncHandler(async (req: Request, res: Response) => {
  const ticket = await ticketService.createTicket(getUserId(req), req.body);
  const response: ApiResponse = {
    success: true,
    data: { ticket },
    message: 'Ticket created successfully',
  };
  res.status(201).json(response);
});

/**
 * Get the user's own tickets
 * GET /api/tickets
 */
export const getTicketsController = asyncHandler(async (req: Request, res: Response) => {
  // Converted and completed with defaults by validateRequest
  const options = req.query as unknown as TicketListOptions;
  const response: ApiResponse = {
    success: true,
    data: await ticketService.getTickets(getUserId(req), options),
  };
  res.status(200).json(response);
});

/**
 * Get one of the user's own tickets
 * GET /api/tickets/:id
 */
export const getTicketController = asyncHandler(async (req: Request, res: Response) => {
  const ticket = await ticketService.getTicket(getUserId(req), getRequiredParam(req, 'id'));
  const response: ApiResponse = { success: true, data: { ticket } };
  res.status(200).json(response);
});

/**
 * Reply to one of the user's own tickets
 * POST /api/tickets/:id/responses
 */
export const addTicketResponseController = asyncHandler(async (req: Request, res: Response) => {
  const ticket = await ticketService.addResponse(
    getUserId(req),
    getRequiredParam(req, 'id'),
    req.body.message
  );
  const response: ApiResponse = {
    success: true,
    data: { ticket },
    message: 'Reply added successfully',
  };
  res.status(200).json(response);
});
