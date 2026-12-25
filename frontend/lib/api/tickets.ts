import api from '../axios';
import type { ApiResponse } from '@/types';
import type {
  NewTicket,
  SupportTicket,
  SupportTicketPage,
  TicketStatus,
} from '@/types/tickets';

/** The signed-in user's own support tickets (/api/tickets) */

function unwrap<T>(body: ApiResponse<T>): T {
  if (!body.success || body.data === undefined) {
    throw new Error(
      body.error?.message ||
        body.message ||
        'The server sent an invalid response'
    );
  }
  return body.data;
}

export async function getMyTickets(
  params: { page: number; limit: number; status: TicketStatus | '' },
  signal?: AbortSignal
): Promise<SupportTicketPage> {
  const response = await api.get<ApiResponse<SupportTicketPage>>('/tickets', {
    params: { ...params, status: params.status || undefined },
    signal,
  });
  return unwrap(response.data);
}

export async function getMyTicket(
  id: string,
  signal?: AbortSignal
): Promise<SupportTicket> {
  const response = await api.get<ApiResponse<{ ticket: SupportTicket }>>(
    `/tickets/${encodeURIComponent(id)}`,
    { signal }
  );
  return unwrap(response.data).ticket;
}

export async function createTicket(ticket: NewTicket): Promise<SupportTicket> {
  const response = await api.post<ApiResponse<{ ticket: SupportTicket }>>(
    '/tickets',
    ticket
  );
  return unwrap(response.data).ticket;
}

export async function replyToTicket(
  id: string,
  message: string
): Promise<SupportTicket> {
  const response = await api.post<ApiResponse<{ ticket: SupportTicket }>>(
    `/tickets/${encodeURIComponent(id)}/responses`,
    { message }
  );
  return unwrap(response.data).ticket;
}
