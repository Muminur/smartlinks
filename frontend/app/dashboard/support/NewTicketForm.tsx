'use client';

import { useId, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/label';
import { ActionError } from '@/components/admin/feedback';
import { Section, SelectField, TextAreaField } from '@/components/admin/ui';
import { toast } from '@/hooks/use-toast';
import { createTicket } from '@/lib/api/tickets';
import type { ApiError } from '@/lib/axios';
import { formatWait } from '@/lib/utils/format-wait';
import {
  MAX_TICKET_MESSAGE_LENGTH,
  MAX_TICKET_SUBJECT_LENGTH,
  TICKET_CATEGORIES,
  TICKET_PRIORITIES,
  newTicketSchema,
  type NewTicket,
  type SupportTicket,
} from '@/types/tickets';
import { SUPPORT_KEY } from './keys';

function describeCreateError(error: ApiError) {
  switch (error.status) {
    case 409:
      return {
        title: 'You have too many open tickets',
        text: 'You can have 10 open tickets at a time. Add your question to one of them, or wait until one has been resolved.',
      };
    case 429:
      return {
        title: 'Too many new tickets',
        text: `You can open 5 tickets per hour. Please try again ${
          error.retryAfterSeconds
            ? `in ${formatWait(error.retryAfterSeconds)}`
            : 'later'
        }. Your text stays here as long as this page is open.`,
      };
    default:
      return null;
  }
}

export function NewTicketForm({ onCancel }: { onCancel: () => void }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const subjectId = useId();
  const [draft, setDraft] = useState<NewTicket>({
    subject: '',
    description: '',
    category: 'other',
    priority: 'medium',
  });
  const [showErrors, setShowErrors] = useState(false);

  const create = useMutation<SupportTicket, ApiError, NewTicket>({
    mutationFn: createTicket,
    // A request that seems to have failed may have created the ticket
    retry: false,
    onSuccess: ticket => {
      toast({ title: 'Your ticket has been sent' });
      router.push(`/dashboard/support/${encodeURIComponent(ticket.id)}`);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: [SUPPORT_KEY] });
    },
  });
  // Stays busy after success, until the page of the new ticket opens
  const busy = create.isPending || create.isSuccess;

  const parsed = newTicketSchema.safeParse(draft);
  const errors =
    showErrors && !parsed.success ? parsed.error.flatten().fieldErrors : {};
  const subjectError = errors.subject?.[0];

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setShowErrors(true);
    if (parsed.success) create.mutate(parsed.data);
  };

  return (
    <Section title="New ticket">
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor={subjectId}>Subject</Label>
          <Input
            id={subjectId}
            value={draft.subject}
            maxLength={MAX_TICKET_SUBJECT_LENGTH}
            required
            disabled={busy}
            aria-invalid={subjectError !== undefined}
            aria-describedby={`${subjectId}-hint`}
            onChange={event =>
              setDraft({ ...draft, subject: event.target.value })
            }
          />
          <p id={`${subjectId}-hint`} className="text-xs text-muted-foreground">
            {subjectError && (
              <span className="text-red-600 dark:text-red-400">
                {subjectError}{' '}
              </span>
            )}
            {draft.subject.length}/{MAX_TICKET_SUBJECT_LENGTH} characters
          </p>
        </div>
        <TextAreaField
          label="Description"
          value={draft.description}
          onChange={description => setDraft({ ...draft, description })}
          maxLength={MAX_TICKET_MESSAGE_LENGTH}
          rows={6}
          required
          disabled={busy}
          error={errors.description?.[0]}
          hint="Do not include passwords or card numbers."
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <SelectField
            label="Category"
            options={TICKET_CATEGORIES}
            value={draft.category}
            onChange={category => category && setDraft({ ...draft, category })}
            disabled={busy}
          />
          <SelectField
            label="Priority"
            options={TICKET_PRIORITIES}
            value={draft.priority}
            onChange={priority => priority && setDraft({ ...draft, priority })}
            disabled={busy}
          />
        </div>
        <ActionError error={create.error} describe={describeCreateError} />
        <div className="flex gap-2">
          <Button type="submit" isLoading={busy}>
            Send ticket
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </Button>
        </div>
      </form>
    </Section>
  );
}
