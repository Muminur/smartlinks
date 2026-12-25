'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { QueryView } from '@/components/admin/ListView';
import { ActionError } from '@/components/admin/feedback';
import { formatDateTime, humanize } from '@/components/admin/format';
import { retryIfUnanswered } from '@/components/admin/hooks';
import { TICKET_STATUS_TONES } from '@/components/admin/ticket-status';
import {
  PageHeader,
  Section,
  StatusBadge,
  TextAreaField,
  textLinkClass,
} from '@/components/admin/ui';
import { toast } from '@/hooks/use-toast';
import { getMyTicket, replyToTicket } from '@/lib/api/tickets';
import type { ApiError } from '@/lib/axios';
import { formatWait } from '@/lib/utils/format-wait';
import { useAuthStore } from '@/stores/auth-store';
import {
  MAX_TICKET_MESSAGE_LENGTH,
  ticketReplySchema,
  type SupportTicket,
} from '@/types/tickets';
import { SUPPORT_KEY } from '../keys';

function describeReplyError(error: ApiError) {
  switch (error.status) {
    case 409:
      return { title: 'Your reply was not added', text: error.message };
    case 429:
      return {
        title: 'Too many replies',
        text: `Please try again ${
          error.retryAfterSeconds
            ? `in ${formatWait(error.retryAfterSeconds)}`
            : 'later'
        }. Your text stays here as long as this page is open.`,
      };
    default:
      return null;
  }
}

function Message({
  author,
  date,
  text,
  fromSupport = false,
}: {
  author: string;
  date: string;
  text: string;
  fromSupport?: boolean;
}) {
  return (
    <li className="rounded-md border border-border p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
        <span className="break-words font-medium">{author}</span>
        {fromSupport && <StatusBadge>Support</StatusBadge>}
        <span className="text-muted-foreground">{formatDateTime(date)}</span>
      </div>
      <p className="whitespace-pre-wrap break-words text-sm">{text}</p>
    </li>
  );
}

function ReplyForm({ ticket }: { ticket: SupportTicket }) {
  const queryClient = useQueryClient();
  const userId = useAuthStore(state => state.user?.id);
  const [text, setText] = useState('');
  const reply = useMutation<SupportTicket, ApiError, string>({
    mutationFn: message => replyToTicket(ticket.id, message),
    // A request that seems to have failed may have added the reply
    retry: false,
    onSuccess: updated => {
      setText('');
      toast({ title: 'Your reply has been added' });
      queryClient.setQueryData(
        [SUPPORT_KEY, userId, 'detail', ticket.id],
        updated
      );
    },
    // After an error too: "closed" means that this page is outdated
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: [SUPPORT_KEY] });
    },
  });

  const closed = ticket.status === 'closed';
  const message = ticketReplySchema.safeParse(text);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (message.success && !closed && !reply.isPending) {
      reply.mutate(message.data);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      {closed && (
        <p className="text-sm">
          This ticket is closed, so you cannot reply to it.{' '}
          <Link href="/dashboard/support" className={textLinkClass}>
            Open a new ticket
          </Link>{' '}
          if you still need help.
        </p>
      )}
      <TextAreaField
        label="Your reply"
        value={text}
        onChange={setText}
        maxLength={MAX_TICKET_MESSAGE_LENGTH}
        rows={5}
        required
        disabled={closed || reply.isPending}
        hint={
          ticket.status === 'resolved'
            ? 'Replying opens this ticket again.'
            : undefined
        }
      />
      <ActionError error={reply.error} describe={describeReplyError} />
      <Button
        type="submit"
        disabled={closed || !message.success}
        isLoading={reply.isPending}
      >
        Send reply
      </Button>
    </form>
  );
}

export default function SupportTicketPage() {
  const { id } = useParams<{ id: string }>();
  const userId = useAuthStore(state => state.user?.id);
  const query = useQuery<SupportTicket, ApiError>({
    queryKey: [SUPPORT_KEY, userId, 'detail', id],
    queryFn: ({ signal }) => getMyTicket(id, signal),
    staleTime: 15_000,
    retry: retryIfUnanswered,
  });

  return (
    <div className="space-y-6">
      <Link href="/dashboard/support" className={textLinkClass}>
        Back to support
      </Link>
      <QueryView query={query}>
        {ticket => (
          <div className="space-y-6">
            <PageHeader
              title={ticket.subject}
              description={`${humanize(ticket.category)}, ${ticket.priority} priority, opened ${formatDateTime(ticket.createdAt)}`}
            >
              <StatusBadge tone={TICKET_STATUS_TONES[ticket.status]}>
                {humanize(ticket.status)}
              </StatusBadge>
            </PageHeader>
            <Section title="Conversation">
              <ol className="space-y-3">
                <Message
                  author="You"
                  date={ticket.createdAt}
                  text={ticket.description}
                />
                {ticket.responses.map((response, index) => (
                  <Message
                    key={index}
                    author={response.isAdmin ? response.authorName : 'You'}
                    date={response.createdAt}
                    text={response.message}
                    fromSupport={response.isAdmin}
                  />
                ))}
              </ol>
            </Section>
            <Section title="Reply">
              <ReplyForm ticket={ticket} />
            </Section>
          </div>
        )}
      </QueryView>
    </div>
  );
}
