import { FilterQuery, Types } from 'mongoose';
import Ticket, {
  ITicketDocument,
  MAX_TICKET_RESPONSES,
  TicketCategory,
  TicketPriority,
  TicketStatus,
} from '../models/ticket.model';
import User from '../models/user.model';
import { ConflictError, NotFoundError } from '../utils/errorHandler';
import { logger } from '../utils/logger';

/** Tickets that still need work count towards the cap; resolved and closed ones do not */
const ACTIVE_STATUSES: TicketStatus[] = ['open', 'in_progress'];
const MAX_ACTIVE_TICKETS = 10;

/** Users see who answered only as this label, never which admin it was */
const SUPPORT_NAME = 'Support';

export interface CreateTicketData {
  subject: string;
  description: string;
  category?: TicketCategory;
  priority?: TicketPriority;
}

export interface TicketListOptions {
  page: number;
  limit: number;
  status?: TicketStatus;
}

/** A ticket as its owner sees it */
export interface PublicTicket {
  id: string;
  subject: string;
  description: string;
  status: TicketStatus;
  priority: TicketPriority;
  category: TicketCategory;
  createdAt?: Date;
  updatedAt?: Date;
  resolvedAt: Date | null;
  responses: Array<{ message: string; isAdmin: boolean; authorName: string; createdAt: Date }>;
}

/** Fields are picked one by one, so new model fields stay private by default */
const toPublicTicket = (ticket: ITicketDocument, ownerName: string): PublicTicket => ({
  id: String(ticket._id),
  subject: ticket.subject,
  description: ticket.description,
  status: ticket.status,
  priority: ticket.priority,
  category: ticket.category,
  createdAt: ticket.createdAt,
  updatedAt: ticket.updatedAt,
  resolvedAt: ticket.resolvedAt ?? null,
  responses: ticket.responses.map(({ message, isAdmin, createdAt }) => ({
    message,
    isAdmin,
    // Only the owner and admins can reply
    authorName: isAdmin ? SUPPORT_NAME : ownerName,
    createdAt,
  })),
});

/**
 * Ticket Service
 * The user side of support tickets. Every query is limited to the caller's own
 * tickets; admins work on them through AdminService.
 */
class TicketService {
  /**
   * Open a ticket
   */
  async createTicket(userId: string, data: CreateTicketData): Promise<PublicTicket> {
    const { subject, description, category, priority } = data;
    const ownerId = new Types.ObjectId(userId);
    const ownerName = await this.getUserName(userId);
    const ticket = await Ticket.create({ userId: ownerId, subject, description, category, priority });

    // Counted after the insert, so that simultaneous requests cannot all pass
    const active = await Ticket.countDocuments({
      userId: ownerId,
      status: { $in: ACTIVE_STATUSES },
    });
    if (active > MAX_ACTIVE_TICKETS) {
      await Ticket.deleteOne({ _id: ticket._id });
      throw new ConflictError(
        `You already have ${MAX_ACTIVE_TICKETS} open tickets. Please wait until one is resolved, or reply to an existing ticket.`
      );
    }

    logger.info(`Ticket ${ticket._id} opened by user ${userId}`);
    return toPublicTicket(ticket, ownerName);
  }

  /**
   * Get the user's own tickets, newest first
   */
  async getTickets(
    userId: string,
    { page, limit, status }: TicketListOptions
  ): Promise<{
    tickets: PublicTicket[];
    pagination: { page: number; limit: number; total: number; pages: number };
  }> {
    const query: FilterQuery<ITicketDocument> = { userId: new Types.ObjectId(userId) };
    if (status) query.status = status;

    const [ownerName, tickets, total] = await Promise.all([
      this.getUserName(userId),
      Ticket.find(query)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      Ticket.countDocuments(query),
    ]);

    return {
      tickets: tickets.map((ticket) => toPublicTicket(ticket, ownerName)),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    };
  }

  /**
   * Get one of the user's own tickets
   */
  async getTicket(userId: string, ticketId: string): Promise<PublicTicket> {
    const [ownerName, ticket] = await Promise.all([
      this.getUserName(userId),
      Ticket.findOne({ _id: ticketId, userId }),
    ]);
    if (!ticket) {
      throw new NotFoundError('Ticket not found');
    }
    return toPublicTicket(ticket, ownerName);
  }

  /**
   * Reply to a ticket. Replying to a resolved ticket sets it back to open; a
   * closed ticket takes no more replies.
   */
  async addResponse(userId: string, ticketId: string, message: string): Promise<PublicTicket> {
    const ownerName = await this.getUserName(userId);
    const roomLeft = { [`responses.${MAX_TICKET_RESPONSES - 1}`]: { $exists: false } };
    const push = {
      $push: {
        responses: {
          message,
          respondedBy: new Types.ObjectId(userId),
          isAdmin: false,
          createdAt: new Date(),
        },
      },
    };

    // Each update checks the status itself, so an admin resolving or closing the
    // ticket at the same moment cannot be overwritten
    const ticket =
      (await Ticket.findOneAndUpdate(
        { _id: ticketId, userId, status: { $in: ACTIVE_STATUSES }, ...roomLeft },
        push,
        { new: true }
      )) ??
      (await Ticket.findOneAndUpdate(
        { _id: ticketId, userId, status: 'resolved', ...roomLeft },
        { ...push, $set: { status: 'open' }, $unset: { resolvedAt: 1 } },
        { new: true }
      ));

    if (!ticket) {
      const current = await this.getTicket(userId, ticketId);
      if (current.status === 'closed') {
        throw new ConflictError('This ticket is closed. Please open a new ticket.');
      }
      if (current.responses.length >= MAX_TICKET_RESPONSES) {
        throw new ConflictError(
          'This ticket has reached its maximum number of replies. Please open a new ticket.'
        );
      }
      throw new ConflictError('This ticket was just updated. Please try again.');
    }

    return toPublicTicket(ticket, ownerName);
  }

  private async getUserName(userId: string): Promise<string> {
    const user = await User.findById(userId).select('name').lean();
    if (!user) {
      throw new NotFoundError('User not found');
    }
    return user.name;
  }
}

export const ticketService = new TicketService();
