'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { QueryView } from '@/components/admin/ListView';
import { ActionError, isPermissionError } from '@/components/admin/feedback';
import { formatDateTime, humanize } from '@/components/admin/format';
import { useAdminMutation, useAdminQuery } from '@/components/admin/hooks';
import {
  TICKET_PRIORITY_TONES,
  TICKET_STATUS_TONES,
} from '@/components/admin/ticket-status';
import {
  MissingPermissions,
  usePermissions,
} from '@/components/admin/permissions';
import {
  Details,
  PageHeader,
  Section,
  SelectField,
  StatusBadge,
  TextAreaField,
  UserCell,
  textLinkClass,
} from '@/components/admin/ui';
import { getTicket, getUsers, updateTicket } from '@/lib/api/admin';
import { useAuthStore } from '@/stores/auth-store';
import { type AdminTicketDetail, type TicketUpdate } from '@/types/admin';
import {
  MAX_TICKET_MESSAGE_LENGTH,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  type TicketPriority,
  type TicketStatus,
} from '@/types/tickets';

function useTicketUpdate(ticketId: string, message: string) {
  return useAdminMutation({
    mutationFn: (update: TicketUpdate) => updateTicket(ticketId, update),
    affects: ['ticket', 'tickets', 'stats', 'audit-logs'],
    success: () => message,
  });
}

function ReplyForm({ ticket }: { ticket: AdminTicketDetail }) {
  const [message, setMessage] = useState('');
  const reply = useTicketUpdate(ticket._id, 'Reply added');
  const text = message.trim();

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (text)
      reply.mutate(
        { adminResponse: text },
        { onSuccess: () => setMessage('') }
      );
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <TextAreaField
        label="Reply"
        value={message}
        onChange={setMessage}
        maxLength={MAX_TICKET_MESSAGE_LENGTH}
        rows={5}
        required
        disabled={reply.isPending}
        hint={
          ticket.assignedTo
            ? 'Replies cannot be edited or removed.'
            : 'Replies cannot be edited or removed. Replying assigns the ticket to you.'
        }
      />
      <ActionError error={reply.error} />
      <Button
        type="submit"
        disabled={!text || isPermissionError(reply.error)}
        isLoading={reply.isPending}
      >
        Add reply
      </Button>
    </form>
  );
}

function PropertiesForm({ ticket }: { ticket: AdminTicketDetail }) {
  const self = useAuthStore(state => state.user);
  // Only the fields changed here; the rest follows the ticket
  const [status, setStatus] = useState<TicketStatus | null>(null);
  const [priority, setPriority] = useState<TicketPriority | null>(null);
  const [assignee, setAssignee] = useState<string | null>(null);
  const save = useTicketUpdate(ticket._id, 'Ticket updated');

  const { can } = usePermissions();
  // Without users:read the ticket can still be assigned to oneself
  const admins = useAdminQuery(
    ['users', 'assignable'],
    signal =>
      getUsers(
        { page: 1, limit: 100, role: 'admin', isBanned: 'false' },
        signal
      ),
    { enabled: can('users:read') }
  );
  const names = new Map<string, string>();
  if (ticket.assignedTo) {
    names.set(
      ticket.assignedTo._id,
      `${ticket.assignedTo.name} (${ticket.assignedTo.email})`
    );
  }
  admins.data?.data.forEach(admin =>
    names.set(admin._id, `${admin.name} (${admin.email})`)
  );
  if (self) names.set(self.id, `Me (${self.email})`);

  const currentAssignee = ticket.assignedTo?._id ?? '';
  const update: TicketUpdate = {
    ...(status && status !== ticket.status && { status }),
    ...(priority && priority !== ticket.priority && { priority }),
    ...(assignee && assignee !== currentAssignee && { assignedTo: assignee }),
  };
  const changed = Object.keys(update).length > 0;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!changed) return;
    save.mutate(update, {
      onSuccess: () => {
        setStatus(null);
        setPriority(null);
        setAssignee(null);
      },
    });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <SelectField
        label="Status"
        options={TICKET_STATUSES}
        value={status ?? ticket.status}
        onChange={value => setStatus(value || null)}
        disabled={save.isPending}
      />
      <SelectField
        label="Priority"
        options={TICKET_PRIORITIES}
        value={priority ?? ticket.priority}
        onChange={value => setPriority(value || null)}
        disabled={save.isPending}
      />
      <SelectField
        label="Assigned to"
        // The API can reassign a ticket but not unassign it
        anyLabel={ticket.assignedTo ? undefined : 'No one'}
        options={[...names.keys()]}
        optionLabel={id => names.get(id) ?? id}
        value={assignee ?? currentAssignee}
        onChange={value => setAssignee(value || null)}
        disabled={save.isPending}
      />
      {!ticket.assignedTo && (
        <p className="text-xs text-muted-foreground">
          Saving assigns the ticket to you unless you choose someone else.
        </p>
      )}
      <ActionError error={save.error} />
      <Button
        type="submit"
        disabled={!changed || isPermissionError(save.error)}
        isLoading={save.isPending}
      >
        Save changes
      </Button>
    </form>
  );
}

function Message({
  author,
  date,
  text,
  fromAdmin = false,
}: {
  author: string;
  date?: string;
  text: string;
  fromAdmin?: boolean;
}) {
  return (
    <li className="rounded-md border border-border p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
        <span className="break-words font-medium">{author}</span>
        {fromAdmin && <StatusBadge>Support</StatusBadge>}
        <span className="text-muted-foreground">{formatDateTime(date)}</span>
      </div>
      <p className="whitespace-pre-wrap break-words text-sm">{text}</p>
    </li>
  );
}

export default function AdminTicketPage() {
  const canUpdate = usePermissions().can('tickets:update');
  const { id } = useParams<{ id: string }>();
  const query = useAdminQuery(['ticket', id], signal => getTicket(id, signal));

  return (
    <div className="space-y-6">
      <Link href="/admin/tickets" className={textLinkClass}>
        Back to tickets
      </Link>
      <QueryView query={query}>
        {ticket => (
          <div className="space-y-6">
            <PageHeader title={ticket.subject}>
              <StatusBadge tone={TICKET_STATUS_TONES[ticket.status]}>
                {humanize(ticket.status)}
              </StatusBadge>
              <StatusBadge tone={TICKET_PRIORITY_TONES[ticket.priority]}>
                {humanize(ticket.priority)} priority
              </StatusBadge>
            </PageHeader>
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
              <div className="space-y-6 lg:col-span-2">
                <Section title="Conversation">
                  <ol className="space-y-3">
                    <Message
                      author={ticket.userId?.name ?? 'Deleted account'}
                      date={ticket.createdAt}
                      text={ticket.description}
                    />
                    {ticket.responses.map((response, index) => (
                      <Message
                        key={index}
                        author={response.respondedBy?.name ?? 'Deleted account'}
                        date={response.createdAt}
                        text={response.message}
                        fromAdmin={response.isAdmin}
                      />
                    ))}
                  </ol>
                </Section>
                {canUpdate ? (
                  <Section title="Add a reply">
                    <ReplyForm ticket={ticket} />
                  </Section>
                ) : (
                  <MissingPermissions
                    actions={[['tickets:update', 'answer or change tickets']]}
                  />
                )}
              </div>
              <div className="space-y-6">
                {canUpdate && (
                  <Section title="Manage">
                    <PropertiesForm ticket={ticket} />
                  </Section>
                )}
                <Section title="Ticket">
                  <Details
                    items={[
                      ['From', <UserCell key="user" user={ticket.userId} />],
                      ['Category', humanize(ticket.category)],
                      ['Opened', formatDateTime(ticket.createdAt)],
                      ['Last change', formatDateTime(ticket.updatedAt)],
                      ['Resolved', formatDateTime(ticket.resolvedAt)],
                    ]}
                  />
                </Section>
              </div>
            </div>
          </div>
        )}
      </QueryView>
    </div>
  );
}
