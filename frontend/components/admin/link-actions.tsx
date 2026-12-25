'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { deleteLink, flagLink, unflagLink } from '@/lib/api/admin';
import {
  LINK_FLAG_REASONS,
  MAX_NOTE_LENGTH,
  type AdminLink,
  type LinkFlagReason,
} from '@/types/admin';
import { ConfirmDialog } from './ConfirmDialog';
import { useAdminMutation } from './hooks';
import { usePermissions } from './permissions';
import { SelectField, TextAreaField } from './ui';

interface DialogProps {
  link: AdminLink;
  onClose: () => void;
}

function FlagDialog({ link, onClose }: DialogProps) {
  const [reason, setReason] = useState<LinkFlagReason | ''>('');
  const [note, setNote] = useState('');
  const flag = useAdminMutation({
    mutationFn: (chosen: LinkFlagReason) =>
      flagLink(link._id, chosen, note.trim()),
    affects: ['links', 'stats', 'audit-logs'],
    success: () => `/${link.slug} has been flagged`,
  });

  return (
    <ConfirmDialog
      title="Flag this link?"
      description={
        <p>
          Visitors of <strong>/{link.slug}</strong> are blocked instead of being
          sent to its destination until the flag is removed.
        </p>
      }
      confirmLabel="Flag link"
      canConfirm={reason !== ''}
      isPending={flag.isPending}
      error={flag.error}
      onConfirm={() => {
        if (reason) flag.mutate(reason, { onSuccess: onClose });
      }}
      onClose={onClose}
    >
      <SelectField
        label="Reason"
        anyLabel="Choose a reason"
        options={LINK_FLAG_REASONS}
        value={reason}
        onChange={setReason}
      />
      <TextAreaField
        label="Note"
        value={note}
        onChange={setNote}
        maxLength={MAX_NOTE_LENGTH}
      />
    </ConfirmDialog>
  );
}

function UnflagDialog({ link, onClose }: DialogProps) {
  const unflag = useAdminMutation({
    mutationFn: () => unflagLink(link._id),
    affects: ['links', 'stats', 'audit-logs'],
    success: () => `The flag on /${link.slug} has been removed`,
  });

  return (
    <ConfirmDialog
      title="Remove this flag?"
      description={
        <p>
          <strong>/{link.slug}</strong> is no longer blocked and can send
          visitors to its destination again. The flag reason and note are
          cleared.
        </p>
      }
      confirmLabel="Remove flag"
      destructive={false}
      isPending={unflag.isPending}
      error={unflag.error}
      onConfirm={() => unflag.mutate(undefined, { onSuccess: onClose })}
      onClose={onClose}
    />
  );
}

function DeleteLinkDialog({ link, onClose }: DialogProps) {
  const remove = useAdminMutation({
    mutationFn: () => deleteLink(link._id),
    affects: ['links', 'users', 'user', 'stats', 'analytics', 'audit-logs'],
    success: () => `/${link.slug} has been deleted`,
  });

  return (
    <ConfirmDialog
      title="Delete this link permanently?"
      description={
        <p>
          <strong>/{link.slug}</strong> stops working, and its click statistics
          and shares are deleted. This cannot be undone. To only block visitors,
          flag the link instead.
        </p>
      }
      confirmLabel="Delete link"
      isPending={remove.isPending}
      error={remove.error}
      onConfirm={() => remove.mutate(undefined, { onSuccess: onClose })}
      onClose={onClose}
    />
  );
}

export function LinkActions({ link }: { link: AdminLink }) {
  const [dialog, setDialog] = useState<'flag' | 'unflag' | 'delete' | null>(
    null
  );
  const flagged = link.moderation?.isFlagged === true;
  const { can } = usePermissions();
  const props = { link, onClose: () => setDialog(null) };

  return (
    <div className="flex gap-2">
      {can(flagged ? 'links:unflag' : 'links:flag') && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => setDialog(flagged ? 'unflag' : 'flag')}
          aria-label={
            flagged ? `Remove flag from ${link.slug}` : `Flag ${link.slug}`
          }
        >
          {flagged ? 'Remove flag' : 'Flag'}
        </Button>
      )}
      {can('links:delete') && (
        <Button
          variant="outline"
          size="sm"
          className="text-red-600 dark:text-red-400"
          onClick={() => setDialog('delete')}
          aria-label={`Delete ${link.slug}`}
        >
          Delete
        </Button>
      )}
      {dialog === 'flag' && <FlagDialog {...props} />}
      {dialog === 'unflag' && <UnflagDialog {...props} />}
      {dialog === 'delete' && <DeleteLinkDialog {...props} />}
    </div>
  );
}
