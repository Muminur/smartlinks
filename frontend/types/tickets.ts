import { z } from 'zod';

/** Values and limits of backend/src/models/ticket.model.ts */
export const TICKET_STATUSES = [
  'open',
  'in_progress',
  'resolved',
  'closed',
] as const;
export const TICKET_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export const TICKET_CATEGORIES = [
  'technical',
  'billing',
  'account',
  'abuse',
  'feature_request',
  'other',
] as const;
export const MAX_TICKET_SUBJECT_LENGTH = 200;
/** Longest description and longest reply */
export const MAX_TICKET_MESSAGE_LENGTH = 5000;

export type TicketStatus = (typeof TICKET_STATUSES)[number];
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

export const newTicketSchema = z.object({
  subject: z
    .string()
    .trim()
    .min(3, 'Enter at least 3 characters.')
    .max(MAX_TICKET_SUBJECT_LENGTH, 'The subject is too long.'),
  description: z
    .string()
    .trim()
    .min(10, 'Describe the problem in at least 10 characters.')
    .max(MAX_TICKET_MESSAGE_LENGTH, 'The description is too long.'),
  category: z.enum(TICKET_CATEGORIES),
  priority: z.enum(TICKET_PRIORITIES),
});
export type NewTicket = z.infer<typeof newTicketSchema>;

export const ticketReplySchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_TICKET_MESSAGE_LENGTH);

/** A ticket as its owner sees it (/api/tickets) */
export interface SupportTicket {
  id: string;
  subject: string;
  description: string;
  status: TicketStatus;
  priority: TicketPriority;
  category: TicketCategory;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  responses: Array<{
    message: string;
    isAdmin: boolean;
    authorName: string;
    createdAt: string;
  }>;
}

export interface SupportTicketPage {
  tickets: SupportTicket[];
  pagination: { page: number; limit: number; total: number; pages: number };
}
