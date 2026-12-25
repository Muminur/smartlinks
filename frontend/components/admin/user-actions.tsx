'use client';

import { useState } from 'react';
import type { AdminUser } from '@/types/admin';
import { MAX_NOTE_LENGTH } from '@/types/admin';
import { banUser, bulkBanUsers, deleteUser, unbanUser } from '@/lib/api/admin';
import { Button } from '@/components/ui/Button';
import { useAuthStore } from '@/stores/auth-store';
import { ConfirmDialog, ResultDialog } from './ConfirmDialog';
import { useAdminMutation } from './hooks';
import { usePermissions } from './permissions';
import { TextAreaField } from './ui';

/** The API refuses to ban or delete admins, the caller included */
export function useCanModerate(): (user: AdminUser) => boolean {
  const ownId = useAuthStore(state => state.user?.id);
  return user => user._id !== ownId && user.role !== 'admin';
}

function ReasonField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <TextAreaField
      label="Reason"
      value={value}
      onChange={onChange}
      maxLength={MAX_NOTE_LENGTH}
      required
      hint="Saved with the account and in the audit log."
    />
  );
}

function BanDialog({
  user,
  onClose,
}: {
  user: AdminUser;
  onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const ban = useAdminMutation({
    mutationFn: () => banUser(user._id, reason.trim()),
    affects: ['users', 'user', 'stats', 'audit-logs'],
    success: () => `${user.email} has been banned`,
  });

  return (
    <ConfirmDialog
      title="Ban this user?"
      description={
        <p>
          <strong>{user.email}</strong> is signed out and can no longer use
          their account until the ban is lifted. Their short links stop
          redirecting too and show visitors that they are disabled. No data is
          deleted.
        </p>
      }
      confirmLabel="Ban user"
      canConfirm={reason.trim() !== ''}
      isPending={ban.isPending}
      error={ban.error}
      onConfirm={() => ban.mutate(undefined, { onSuccess: onClose })}
      onClose={onClose}
    >
      <ReasonField value={reason} onChange={setReason} />
    </ConfirmDialog>
  );
}

function UnbanDialog({
  user,
  onClose,
}: {
  user: AdminUser;
  onClose: () => void;
}) {
  const unban = useAdminMutation({
    mutationFn: () => unbanUser(user._id),
    affects: ['users', 'user', 'stats', 'audit-logs'],
    success: () => `The ban of ${user.email} has been lifted`,
  });

  return (
    <ConfirmDialog
      title="Lift this ban?"
      description={
        <p>
          <strong>{user.email}</strong> can sign in and use their account again,
          and their short links redirect again.
        </p>
      }
      confirmLabel="Lift ban"
      destructive={false}
      isPending={unban.isPending}
      error={unban.error}
      onConfirm={() => unban.mutate(undefined, { onSuccess: onClose })}
      onClose={onClose}
    />
  );
}

function DeleteUserDialog({
  user,
  onClose,
  onDeleted,
}: {
  user: AdminUser;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const remove = useAdminMutation({
    mutationFn: () => deleteUser(user._id),
    // Not 'user': the open detail page would load the deleted account again
    affects: [
      'users',
      'links',
      'tickets',
      'payments',
      'analytics',
      'stats',
      'audit-logs',
    ],
    success: () => `${user.email} has been deleted`,
  });

  return (
    <ConfirmDialog
      title="Delete this user permanently?"
      description={
        <p>
          This deletes the account of <strong>{user.email}</strong> together
          with all of its links, click statistics, folders, domains, webhooks
          and support tickets. Their short links stop working. Payment records
          are kept. This cannot be undone.
        </p>
      }
      confirmLabel="Delete user"
      typeToConfirm={user.email}
      isPending={remove.isPending}
      error={remove.error}
      onConfirm={() =>
        remove.mutate(undefined, {
          onSuccess: () => {
            onClose();
            onDeleted?.();
          },
        })
      }
      onClose={onClose}
    />
  );
}

/** Ban or unban, and delete. Nothing for accounts the API protects. */
export function UserActions({
  user,
  onDeleted,
}: {
  user: AdminUser;
  onDeleted?: () => void;
}) {
  const canModerate = useCanModerate();
  const [dialog, setDialog] = useState<'ban' | 'unban' | 'delete' | null>(null);
  const close = () => setDialog(null);
  const { can } = usePermissions();
  const moderatable = canModerate(user);

  return (
    <>
      {user.isBanned && can('users:unban') && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => setDialog('unban')}
          aria-label={`Lift ban of ${user.email}`}
        >
          Lift ban
        </Button>
      )}
      {!user.isBanned && moderatable && can('users:ban') && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => setDialog('ban')}
          aria-label={`Ban ${user.email}`}
        >
          Ban
        </Button>
      )}
      {moderatable && can('users:delete') && (
        <Button
          variant="outline"
          size="sm"
          className="text-red-600 dark:text-red-400"
          onClick={() => setDialog('delete')}
          aria-label={`Delete ${user.email}`}
        >
          Delete
        </Button>
      )}
      {dialog === 'ban' && <BanDialog user={user} onClose={close} />}
      {dialog === 'unban' && <UnbanDialog user={user} onClose={close} />}
      {dialog === 'delete' && (
        <DeleteUserDialog user={user} onClose={close} onDeleted={onDeleted} />
      )}
    </>
  );
}

export function BulkBanDialog({
  users,
  onClose,
}: {
  users: AdminUser[];
  onClose: () => void;
}) {
  // The list reloads after the ban, which changes `users`; keep what was confirmed
  const [targets] = useState(users);
  const [reason, setReason] = useState('');
  const ban = useAdminMutation({
    mutationFn: () =>
      bulkBanUsers(
        targets.map(user => user._id),
        reason.trim()
      ),
    affects: ['users', 'user', 'stats', 'audit-logs'],
    success: result =>
      result.failedCount === 0 ? `Banned users: ${result.successCount}` : null,
  });

  // HTTP 200 even when some users could not be banned
  if (ban.data && ban.data.failedCount > 0) {
    return (
      <ResultDialog title="Some users were not banned" onClose={onClose}>
        <p>
          Banned: {ban.data.successCount}. Not banned: {ban.data.failedCount}.
        </p>
        <ul className="list-disc space-y-1 pl-5">
          {ban.data.errors.map(({ userId, message }) => (
            <li key={userId}>
              {targets.find(user => user._id === userId)?.email ?? userId}:{' '}
              {message}
            </li>
          ))}
        </ul>
      </ResultDialog>
    );
  }

  return (
    <ConfirmDialog
      title={`Ban ${targets.length} ${targets.length === 1 ? 'user' : 'users'}?`}
      description={
        <>
          <p>
            These users are signed out and can no longer use their accounts
            until each ban is lifted. Their short links stop redirecting too and
            show visitors that they are disabled. No data is deleted.
          </p>
          <ul className="max-h-40 list-disc overflow-y-auto pl-5">
            {targets.map(user => (
              <li key={user._id}>{user.email}</li>
            ))}
          </ul>
        </>
      }
      confirmLabel="Ban users"
      canConfirm={reason.trim() !== ''}
      isPending={ban.isPending}
      error={ban.error}
      onConfirm={() =>
        ban.mutate(undefined, {
          onSuccess: result => {
            if (result.failedCount === 0) onClose();
          },
        })
      }
      onClose={onClose}
    >
      <ReasonField value={reason} onChange={setReason} />
    </ConfirmDialog>
  );
}
