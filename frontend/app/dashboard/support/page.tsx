'use client';

import { useState } from 'react';
import Link from 'next/link';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { TableCell, TableRow } from '@/components/ui/table';
import { DataTable, QueryView } from '@/components/admin/ListView';
import { formatDateTime, humanize } from '@/components/admin/format';
import { retryIfUnanswered, useListParams } from '@/components/admin/hooks';
import { TICKET_STATUS_TONES } from '@/components/admin/ticket-status';
import {
  PageHeader,
  SelectField,
  StatusBadge,
  Truncated,
  textLinkClass,
} from '@/components/admin/ui';
import { getMyTickets } from '@/lib/api/tickets';
import type { ApiError } from '@/lib/axios';
import { useAuthStore } from '@/stores/auth-store';
import { TICKET_STATUSES, type SupportTicketPage } from '@/types/tickets';
import { NewTicketForm } from './NewTicketForm';
import { SUPPORT_KEY } from './keys';

const PAGE_SIZE = 10;
const FILTERS = { status: TICKET_STATUSES };

export default function SupportPage() {
  const { page, filters, setFilters, setPage } = useListParams(FILTERS);
  const { status } = filters;
  const userId = useAuthStore(state => state.user?.id);
  const [formOpen, setFormOpen] = useState(false);

  const query = useQuery<SupportTicketPage, ApiError>({
    queryKey: [SUPPORT_KEY, userId, 'list', page, status],
    queryFn: ({ signal }) =>
      getMyTickets({ page, limit: PAGE_SIZE, status }, signal),
    staleTime: 15_000,
    retry: retryIfUnanswered,
    placeholderData: keepPreviousData,
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Support"
        description="Ask us a question and follow our answers."
      >
        {!formOpen && (
          <Button onClick={() => setFormOpen(true)}>New ticket</Button>
        )}
      </PageHeader>

      {formOpen && <NewTicketForm onCancel={() => setFormOpen(false)} />}

      <div className="max-w-xs">
        <SelectField
          label="Status"
          anyLabel="All tickets"
          options={TICKET_STATUSES}
          value={status}
          onChange={value => setFilters({ status: value })}
        />
      </div>

      <QueryView query={query}>
        {({ tickets, pagination }) => {
          if (tickets.length === 0 && pagination.total > 0) {
            return (
              <EmptyState
                title="Nothing on this page"
                description="You have fewer pages of tickets than this one."
                action={{
                  label: 'Go to the first page',
                  onClick: () => setPage(1),
                }}
              />
            );
          }
          if (tickets.length === 0) {
            return status ? (
              <EmptyState
                title="No tickets found"
                description="You have no tickets with this status."
                action={{
                  label: 'Show all tickets',
                  onClick: () => setFilters({ status: '' }),
                }}
              />
            ) : (
              <EmptyState
                title="No tickets yet"
                description="When you need help, open a ticket and we will answer here."
              />
            );
          }
          return (
            <div
              className={
                query.isPlaceholderData ? 'space-y-4 opacity-60' : 'space-y-4'
              }
              aria-busy={query.isPlaceholderData}
            >
              <div className="rounded-lg border border-border bg-card">
                <DataTable
                  caption="Your support tickets"
                  columns={[
                    'Subject',
                    'Category',
                    'Status',
                    'Opened',
                    'Last change',
                  ]}
                >
                  {tickets.map(ticket => (
                    <TableRow key={ticket.id}>
                      <TableCell>
                        <Link
                          href={`/dashboard/support/${encodeURIComponent(ticket.id)}`}
                          className={textLinkClass}
                        >
                          <Truncated text={ticket.subject} />
                        </Link>
                      </TableCell>
                      <TableCell>{humanize(ticket.category)}</TableCell>
                      <TableCell>
                        <StatusBadge tone={TICKET_STATUS_TONES[ticket.status]}>
                          {humanize(ticket.status)}
                        </StatusBadge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {formatDateTime(ticket.createdAt)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {formatDateTime(ticket.updatedAt)}
                      </TableCell>
                    </TableRow>
                  ))}
                </DataTable>
              </div>
              {pagination.pages > 1 && (
                <nav
                  aria-label="Pagination"
                  className="flex items-center justify-end gap-3 text-sm text-muted-foreground"
                >
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pagination.page <= 1}
                    onClick={() => setPage(pagination.page - 1)}
                  >
                    Previous
                  </Button>
                  <span role="status">
                    Page {pagination.page} of {pagination.pages}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pagination.page >= pagination.pages}
                    onClick={() => setPage(pagination.page + 1)}
                  >
                    Next
                  </Button>
                </nav>
              )}
            </div>
          );
        }}
      </QueryView>
    </div>
  );
}
