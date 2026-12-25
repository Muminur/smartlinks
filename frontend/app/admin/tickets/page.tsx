'use client';

import Link from 'next/link';
import { TableCell, TableRow } from '@/components/ui/table';
import { DataTable, ListView } from '@/components/admin/ListView';
import { formatDateTime, humanize } from '@/components/admin/format';
import {
  isObjectId,
  useAdminQuery,
  useListParams,
} from '@/components/admin/hooks';
import {
  TICKET_PRIORITY_TONES,
  TICKET_STATUS_TONES,
} from '@/components/admin/ticket-status';
import {
  FilterChip,
  PageHeader,
  SelectField,
  StatusBadge,
  Truncated,
  UserCell,
  textLinkClass,
} from '@/components/admin/ui';
import { getTickets } from '@/lib/api/admin';
import { useAuthStore } from '@/stores/auth-store';
import {
  TICKET_CATEGORIES,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
} from '@/types/tickets';

const FILTERS = {
  status: TICKET_STATUSES,
  priority: TICKET_PRIORITIES,
  category: TICKET_CATEGORIES,
  assignedTo: isObjectId,
};

export default function AdminTicketsPage() {
  const params = useListParams(FILTERS);
  const { page, limit, filters, setFilters } = params;
  const ownId = useAuthStore(state => state.user?.id) ?? '';
  const query = useAdminQuery(
    ['tickets', page, limit, filters],
    signal => getTickets({ page, limit, ...filters }, signal),
    { keepPrevious: true }
  );
  const assignedToOther =
    filters.assignedTo !== '' && filters.assignedTo !== ownId;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Support tickets"
        description="Requests from users, newest first."
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <SelectField
          label="Status"
          anyLabel="All statuses"
          options={TICKET_STATUSES}
          value={filters.status}
          onChange={status => setFilters({ status })}
        />
        <SelectField
          label="Priority"
          anyLabel="All priorities"
          options={TICKET_PRIORITIES}
          value={filters.priority}
          onChange={priority => setFilters({ priority })}
        />
        <SelectField
          label="Category"
          anyLabel="All categories"
          options={TICKET_CATEGORIES}
          value={filters.category}
          onChange={category => setFilters({ category })}
        />
        <SelectField
          label="Assigned to"
          anyLabel="Anyone or no one"
          options={ownId ? [ownId] : []}
          optionLabel={() => 'Me'}
          value={assignedToOther ? '' : filters.assignedTo}
          onChange={assignedTo => setFilters({ assignedTo })}
        />
      </div>
      {assignedToOther && (
        <FilterChip
          label={`Assigned to ${filters.assignedTo}`}
          onRemove={() => setFilters({ assignedTo: '' })}
        />
      )}

      <ListView query={query} params={params} noun="tickets">
        {tickets => (
          <DataTable
            caption="Support tickets"
            columns={[
              'Subject',
              'From',
              'Category',
              'Priority',
              'Status',
              'Assigned to',
              'Opened',
            ]}
          >
            {tickets.map(ticket => (
              <TableRow key={ticket._id}>
                <TableCell>
                  <Link
                    href={`/admin/tickets/${ticket._id}`}
                    className={textLinkClass}
                  >
                    <Truncated text={ticket.subject} />
                  </Link>
                </TableCell>
                <TableCell>
                  <UserCell user={ticket.userId} />
                </TableCell>
                <TableCell>{humanize(ticket.category)}</TableCell>
                <TableCell>
                  <StatusBadge tone={TICKET_PRIORITY_TONES[ticket.priority]}>
                    {humanize(ticket.priority)}
                  </StatusBadge>
                </TableCell>
                <TableCell>
                  <StatusBadge tone={TICKET_STATUS_TONES[ticket.status]}>
                    {humanize(ticket.status)}
                  </StatusBadge>
                </TableCell>
                <TableCell>
                  <UserCell user={ticket.assignedTo} missing="No one" />
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {formatDateTime(ticket.createdAt)}
                </TableCell>
              </TableRow>
            ))}
          </DataTable>
        )}
      </ListView>
    </div>
  );
}
