import type { TicketPriority, TicketStatus } from '@/types/tickets';
import type { Tone } from './ui';

export const TICKET_STATUS_TONES: Record<TicketStatus, Tone> = {
  open: 'warning',
  in_progress: 'neutral',
  resolved: 'good',
  closed: 'neutral',
};

export const TICKET_PRIORITY_TONES: Record<TicketPriority, Tone> = {
  low: 'neutral',
  medium: 'neutral',
  high: 'warning',
  urgent: 'bad',
};
