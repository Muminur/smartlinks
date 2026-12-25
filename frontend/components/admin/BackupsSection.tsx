'use client';

import { useId, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { EmptyState } from '@/components/ui/EmptyState';
import { Label } from '@/components/ui/label';
import { TableCell, TableRow } from '@/components/ui/table';
import {
  createBackup,
  deleteBackup,
  getBackups,
  restoreBackup,
} from '@/lib/api/admin';
import {
  MAX_NOTE_LENGTH,
  type BackupCollection,
  type BackupInfo,
} from '@/types/admin';
import { ConfirmDialog, ResultDialog } from './ConfirmDialog';
import { DataTable, QueryView } from './ListView';
import {
  NO_VALUE,
  formatBytes,
  formatDateTime,
  formatNumber,
  humanize,
} from './format';
import { useAdminMutation, useAdminQuery } from './hooks';
import { MissingPermissions, usePermissions } from './permissions';
import { Section, TextAreaField, Truncated } from './ui';

const listNames = (collections: BackupCollection[]): string =>
  collections.map(humanize).join(', ');

function CreateDialog({ onClose }: { onClose: () => void }) {
  const [description, setDescription] = useState('');
  const create = useAdminMutation({
    mutationFn: () => createBackup(description.trim()),
    affects: ['backups', 'audit-logs'],
    success: () => 'Backup created',
  });

  return (
    <ConfirmDialog
      title="Create a backup?"
      description={
        <p>
          This saves users, links, statistics, payments, tickets, settings and
          the audit log on the server. Passwords and tokens are left out. It can
          take several minutes.
        </p>
      }
      confirmLabel="Create backup"
      destructive={false}
      isPending={create.isPending}
      error={create.error}
      onConfirm={() => create.mutate(undefined, { onSuccess: onClose })}
      onClose={onClose}
    >
      <TextAreaField
        label="Description"
        value={description}
        onChange={setDescription}
        maxLength={MAX_NOTE_LENGTH}
        rows={2}
      />
    </ConfirmDialog>
  );
}

function CheckboxField({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={value => onChange(value === true)}
      />
      <Label htmlFor={id} className="font-normal leading-snug">
        {label}
      </Label>
    </div>
  );
}

function RestoreDialog({
  backup,
  onClose,
}: {
  backup: BackupInfo;
  onClose: () => void;
}) {
  const [collections, setCollections] = useState(backup.collections);
  const [dropExisting, setDropExisting] = useState(false);
  const restore = useAdminMutation({
    mutationFn: () =>
      restoreBackup(backup.backupId, { collections, dropExisting }),
    affects: 'all',
    // The result dialog reports it: HTTP 200 does not mean that everything worked
    success: () => null,
  });

  if (restore.data) {
    const { status, collectionsRestored, collectionsFailed, totalDocuments } =
      restore.data;
    const titles = {
      completed: 'Backup restored',
      partial: 'Only part of the backup was restored',
      failed: 'The backup could not be restored',
    };
    return (
      <ResultDialog title={titles[status]} onClose={onClose}>
        <p>Records restored: {formatNumber(totalDocuments)}</p>
        {collectionsRestored.length > 0 && (
          <p>Restored: {listNames(collectionsRestored)}</p>
        )}
        {collectionsFailed.length > 0 && (
          <p>
            <strong>Failed: {listNames(collectionsFailed)}.</strong> The current
            data of these may have been partly changed. The server log has the
            reason.
          </p>
        )}
      </ResultDialog>
    );
  }

  return (
    <ConfirmDialog
      title="Restore this backup?"
      description={
        <p>
          Records are put back to their state of{' '}
          <strong>{formatDateTime(backup.createdAt)}</strong>, and every change
          made to them since is lost. This cannot be undone, so create a new
          backup first. Your own account, current passwords and existing audit
          log entries are kept.
        </p>
      }
      confirmLabel="Restore backup"
      typeToConfirm={backup.backupId}
      canConfirm={collections.length > 0}
      isPending={restore.isPending}
      error={restore.error}
      onConfirm={() => restore.mutate()}
      onClose={onClose}
    >
      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium">What to restore</legend>
        {backup.collections.map(collection => (
          <CheckboxField
            key={collection}
            label={humanize(collection)}
            checked={collections.includes(collection)}
            onChange={checked =>
              setCollections(current =>
                checked
                  ? [...current, collection]
                  : current.filter(name => name !== collection)
              )
            }
          />
        ))}
      </fieldset>
      <CheckboxField
        label="Also delete everything that was added after the backup, such as new users and links"
        checked={dropExisting}
        onChange={setDropExisting}
      />
    </ConfirmDialog>
  );
}

function DeleteDialog({
  backup,
  onClose,
}: {
  backup: BackupInfo;
  onClose: () => void;
}) {
  const remove = useAdminMutation({
    mutationFn: () => deleteBackup(backup.backupId),
    affects: ['backups', 'audit-logs'],
    success: () => 'Backup deleted',
  });

  return (
    <ConfirmDialog
      title="Delete this backup?"
      description={
        <p>
          The backup of <strong>{formatDateTime(backup.createdAt)}</strong> (
          {backup.backupId}) is removed from the server and can no longer be
          restored. Live data is not affected.
        </p>
      }
      confirmLabel="Delete backup"
      isPending={remove.isPending}
      error={remove.error}
      onConfirm={() => remove.mutate(undefined, { onSuccess: onClose })}
      onClose={onClose}
    />
  );
}

type OpenDialog =
  | { kind: 'create' }
  | { kind: 'restore' | 'delete'; backup: BackupInfo };

export function BackupsSection() {
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const canRestore = usePermissions().can('backup:restore');
  const query = useAdminQuery(['backups'], getBackups);
  const close = () => setDialog(null);

  return (
    <Section title="Backups">
      <QueryView query={query}>
        {backups => (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <MissingPermissions
                actions={[['backup:restore', 'restore or delete backups']]}
              />
              <Button
                variant="outline"
                onClick={() => setDialog({ kind: 'create' })}
              >
                Create backup
              </Button>
            </div>
            {backups.length === 0 ? (
              <EmptyState
                title="No backups"
                description="No backup has been created yet."
              />
            ) : (
              <DataTable
                caption="Backups"
                columns={[
                  'Created',
                  'Description',
                  'ID',
                  'Size',
                  canRestore && 'Actions',
                ]}
              >
                {backups.map(backup => (
                  <TableRow key={backup.backupId}>
                    <TableCell className="whitespace-nowrap">
                      {formatDateTime(backup.createdAt)}
                    </TableCell>
                    <TableCell>
                      <Truncated text={backup.description || NO_VALUE} />
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {backup.backupId}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {formatBytes(backup.size)}
                    </TableCell>
                    {canRestore && (
                      <TableCell>
                        <div className="flex gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              setDialog({ kind: 'restore', backup })
                            }
                            aria-label={`Restore ${backup.backupId}`}
                          >
                            Restore
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            className="text-red-600 dark:text-red-400"
                            onClick={() =>
                              setDialog({ kind: 'delete', backup })
                            }
                            aria-label={`Delete ${backup.backupId}`}
                          >
                            Delete
                          </Button>
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </DataTable>
            )}
          </div>
        )}
      </QueryView>
      {dialog?.kind === 'create' && <CreateDialog onClose={close} />}
      {dialog?.kind === 'restore' && (
        <RestoreDialog backup={dialog.backup} onClose={close} />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteDialog backup={dialog.backup} onClose={close} />
      )}
    </Section>
  );
}
