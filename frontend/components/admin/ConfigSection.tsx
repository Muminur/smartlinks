'use client';

import { useId, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Switch } from '@/components/ui/switch';
import { TableCell, TableRow } from '@/components/ui/table';
import { deleteConfig, getConfig, updateConfig } from '@/lib/api/admin';
import type { ApiError } from '@/lib/axios';
import { useSiteSettingsStore } from '@/stores/site-settings-store';
import type { SettingEntry } from '@/types/admin';
import { ConfirmDialog } from './ConfirmDialog';
import { DataTable, QueryView } from './ListView';
import { ActionError, type DescribeError } from './feedback';
import { formatDateTime, humanize, isSecretName, toSafeJson } from './format';
import { ADMIN_KEY, useAdminMutation, useAdminQuery } from './hooks';
import { MissingPermissions, usePermissions } from './permissions';
import { Section, Truncated, textareaClass } from './ui';

/** Longest announcement the server stores */
const MAX_ANNOUNCEMENT_LENGTH = 500;
/** Most webhooks the server lets one account have */
const MAX_WEBHOOKS_PER_USER = 100;

/** The settings the server applies, in the order they are shown */
const SETTING_LABELS: Record<string, string> = {
  maintenance_mode: 'Maintenance mode',
  registration_enabled: 'Registration',
  announcement: 'Announcement',
  max_webhooks_per_user: 'Webhooks per account',
};
const SETTING_ORDER = Object.keys(SETTING_LABELS);

const labelOf = (entry: SettingEntry): string =>
  SETTING_LABELS[entry.key] ?? humanize(entry.key);

const byOrder = (a: SettingEntry, b: SettingEntry): number => {
  const position = (entry: SettingEntry) => {
    const index = SETTING_ORDER.indexOf(entry.key);
    return index === -1 ? SETTING_ORDER.length : index;
  };
  return position(a) - position(b) || a.key.localeCompare(b.key);
};

/** A setting's value in words */
const describeValue = (value: unknown): string => {
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (value === '' || value === null || value === undefined) return 'none';
  return typeof value === 'object' ? toSafeJson(value) : String(value);
};

const HIDDEN_VALUE = 'Hidden: the name suggests a credential';

/** What a row the server ignores holds; never something that looks like a credential */
const storedValue = (entry: SettingEntry): string => {
  if (isSecretName(entry.key)) return HIDDEN_VALUE;
  return typeof entry.value === 'string' ? entry.value : toSafeJson(entry.value);
};

/** The API's message says what is wrong with the value, or that the key is unknown */
const describeSettingError: DescribeError = error =>
  error.code === 'INVALID_SETTING_VALUE' || error.code === 'UNKNOWN_SETTING'
    ? { title: 'The setting was not changed', text: error.message }
    : null;

const describeResetError: DescribeError = error =>
  error.code === 'CONFIG_NOT_FOUND'
    ? {
        title: 'Nothing to reset',
        text: 'This setting is at its default already.',
      }
    : null;

/** Everyone sees these three: the page's own copy must not wait for its next reading */
const PUBLIC_SETTINGS = ['maintenance_mode', 'registration_enabled', 'announcement'];

const noteChange = (key: string) => {
  if (PUBLIC_SETTINGS.includes(key)) {
    useSiteSettingsStore.getState().requestRefresh();
  }
};

/**
 * Puts the server's answer into the list at once, so that a control shows the
 * new value without waiting for the list to be read again.
 */
function useShowEntry() {
  const queryClient = useQueryClient();
  return (key: string, entry: SettingEntry | null) =>
    queryClient.setQueryData<SettingEntry[]>([ADMIN_KEY, 'config'], list =>
      list?.flatMap(existing =>
        existing.key === key ? (entry ? [entry] : []) : [existing]
      )
    );
}

function useSaveSetting(entry: SettingEntry) {
  const showEntry = useShowEntry();
  return useAdminMutation({
    mutationFn: (value: unknown) => updateConfig(entry.key, value),
    affects: ['config', 'audit-logs'],
    success: saved => {
      showEntry(entry.key, saved);
      noteChange(entry.key);
      const label = labelOf(entry);
      return typeof saved.value === 'boolean'
        ? `${label} is ${saved.value ? 'on' : 'off'}`
        : `${label} has been saved`;
    },
  });
}

/** The parts every setting has around its control */
function SettingFrame({
  entry,
  labelId,
  descriptionId,
  error,
  onReset,
  children,
}: {
  entry: SettingEntry;
  labelId: string;
  descriptionId: string;
  error: ApiError | null;
  /** Absent when nothing is stored or the admin may not change settings */
  onReset?: () => void;
  children: ReactNode;
}) {
  const label = labelOf(entry);
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className="space-y-3 rounded-md border border-border p-4"
    >
      <div className="space-y-1">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span id={labelId} className="font-medium">
            {label}
          </span>
          <code className="break-all font-mono text-xs text-muted-foreground">
            {entry.key}
          </code>
        </p>
        {entry.description && (
          <p id={descriptionId} className="text-sm text-muted-foreground">
            {entry.description}
          </p>
        )}
      </div>

      {children}

      {entry.storedValueIgnored && (
        <p className="text-sm text-amber-800 dark:text-amber-200">
          The stored value of this setting cannot be used, so the default
          applies. Save a value or reset the setting to remove it.
        </p>
      )}
      <ActionError error={error} describe={describeSettingError} />

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs text-muted-foreground">
        <p>
          <span>Default: {describeValue(entry.defaultValue)}</span>
          {entry.updatedAt && (
            <span> · Last changed {formatDateTime(entry.updatedAt)}</span>
          )}
        </p>
        {onReset && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onReset}
            aria-label={`Reset ${label} to its default`}
          >
            Reset to default
          </Button>
        )}
      </div>
    </div>
  );
}

interface SettingProps {
  entry: SettingEntry;
  canUpdate: boolean;
  onReset?: () => void;
}

function SwitchSetting({ entry, canUpdate, onReset }: SettingProps) {
  const id = useId();
  const save = useSaveSetting(entry);
  const [confirming, setConfirming] = useState(false);
  const isOn = entry.value === true;
  const label = labelOf(entry);

  const change = (value: boolean) => {
    // Switching maintenance on locks everyone else out: ask first
    if (entry.key === 'maintenance_mode' && value) setConfirming(true);
    else save.mutate(value);
  };

  return (
    <SettingFrame
      entry={entry}
      labelId={`${id}-label`}
      descriptionId={`${id}-description`}
      error={confirming ? null : save.error}
      onReset={onReset}
    >
      <div className="flex items-center gap-3">
        <Switch
          checked={isOn}
          onCheckedChange={change}
          disabled={!canUpdate || save.isPending}
          aria-labelledby={`${id}-label`}
          aria-describedby={entry.description ? `${id}-description` : undefined}
        />
        <span className="text-sm" aria-hidden="true">
          {isOn ? 'On' : 'Off'}
        </span>
      </div>
      {confirming && (
        <ConfirmDialog
          title="Switch maintenance mode on?"
          description={
            <>
              <p>
                Everyone outside the admin console sees a maintenance page and
                cannot use their dashboard, create links or register until you
                switch it off. Short links keep redirecting.
              </p>
              <p>
                The admin console keeps working and administrators can still
                sign in, so you can switch maintenance mode off here. Refunds
                are not possible while it is on.
              </p>
            </>
          }
          confirmLabel={`Switch ${label.toLowerCase()} on`}
          isPending={save.isPending}
          error={save.error}
          describeError={describeSettingError}
          onConfirm={() =>
            save.mutate(true, { onSuccess: () => setConfirming(false) })
          }
          onClose={() => {
            setConfirming(false);
            save.reset();
          }}
        />
      )}
    </SettingFrame>
  );
}

function TextSetting({ entry, canUpdate, onReset }: SettingProps) {
  const id = useId();
  const save = useSaveSetting(entry);
  const stored = typeof entry.value === 'string' ? entry.value : '';
  // What is being typed; null while the field shows the value in force
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? stored;
  const label = labelOf(entry);

  return (
    <SettingFrame
      entry={entry}
      labelId={`${id}-label`}
      descriptionId={`${id}-description`}
      error={save.error}
      onReset={onReset}
    >
      <div className="space-y-1.5">
        <textarea
          rows={3}
          value={text}
          maxLength={MAX_ANNOUNCEMENT_LENGTH}
          readOnly={!canUpdate}
          disabled={save.isPending}
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-description ${id}-count`}
          onChange={event => setDraft(event.target.value)}
          className={textareaClass}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p id={`${id}-count`} className="text-xs text-muted-foreground">
            {text.length}/{MAX_ANNOUNCEMENT_LENGTH} characters
          </p>
          {canUpdate && (
            <Button
              type="button"
              size="sm"
              disabled={text.trim() === stored}
              isLoading={save.isPending}
              aria-label={`Save ${label.toLowerCase()}`}
              onClick={() =>
                save.mutate(text.trim(), { onSuccess: () => setDraft(null) })
              }
            >
              Save
            </Button>
          )}
        </div>
      </div>
    </SettingFrame>
  );
}

/** A whole number from 0 to the most the server accepts, otherwise null */
const parseCount = (text: string): number | null => {
  const count = Number(text);
  return /^\d+$/.test(text.trim()) && count <= MAX_WEBHOOKS_PER_USER
    ? count
    : null;
};

function NumberSetting({ entry, canUpdate, onReset }: SettingProps) {
  const id = useId();
  const save = useSaveSetting(entry);
  const stored = typeof entry.value === 'number' ? entry.value : 0;
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? String(stored);
  const count = parseCount(text);
  const label = labelOf(entry);

  return (
    <SettingFrame
      entry={entry}
      labelId={`${id}-label`}
      descriptionId={`${id}-description`}
      error={save.error}
      onReset={onReset}
    >
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="number"
            inputMode="numeric"
            min={0}
            max={MAX_WEBHOOKS_PER_USER}
            step={1}
            value={text}
            readOnly={!canUpdate}
            disabled={save.isPending}
            autoComplete="off"
            aria-labelledby={`${id}-label`}
            aria-describedby={`${id}-description ${id}-error`}
            aria-invalid={count === null}
            onChange={event => setDraft(event.target.value)}
            className="w-28"
          />
          {canUpdate && (
            <Button
              type="button"
              size="sm"
              disabled={count === null || count === stored}
              isLoading={save.isPending}
              aria-label={`Save ${label.toLowerCase()}`}
              onClick={() =>
                count !== null &&
                save.mutate(count, { onSuccess: () => setDraft(null) })
              }
            >
              Save
            </Button>
          )}
        </div>
        <p id={`${id}-error`} className="text-xs text-red-600 dark:text-red-400">
          {count === null &&
            `Enter a whole number from 0 to ${MAX_WEBHOOKS_PER_USER}.`}
        </p>
      </div>
    </SettingFrame>
  );
}

const CONTROLS: Partial<
  Record<SettingEntry['type'], (props: SettingProps) => ReactNode>
> = {
  boolean: SwitchSetting,
  string: TextSetting,
  number: NumberSetting,
};

/** Puts a setting back to its default by removing what is stored for it */
function ResetDialog({
  entry,
  onClose,
}: {
  entry: SettingEntry;
  onClose: () => void;
}) {
  const label = labelOf(entry);
  const showEntry = useShowEntry();
  const reset = useAdminMutation({
    mutationFn: () => deleteConfig(entry.key),
    affects: ['config', 'audit-logs'],
    success: atDefault => {
      showEntry(entry.key, atDefault);
      noteChange(entry.key);
      return `${label} is back at its default`;
    },
  });

  return (
    <ConfirmDialog
      title={`Reset ${label} to its default?`}
      description={
        <p>
          The stored value is removed and the default applies:{' '}
          {describeValue(entry.defaultValue)}. This takes effect at once and is
          recorded in the audit log.
        </p>
      }
      confirmLabel="Reset to default"
      destructive={false}
      isPending={reset.isPending}
      error={reset.error}
      describeError={describeResetError}
      onConfirm={() => reset.mutate(undefined, { onSuccess: onClose })}
      onClose={onClose}
    />
  );
}

/** Removes a row that the server does not read */
function DeleteDialog({
  entry,
  onClose,
}: {
  entry: SettingEntry;
  onClose: () => void;
}) {
  const remove = useAdminMutation({
    mutationFn: () => deleteConfig(entry.key),
    affects: ['config', 'audit-logs'],
    success: () => `${entry.key} has been deleted`,
  });

  return (
    <ConfirmDialog
      title="Delete this stored value?"
      description={
        <p>
          The server does not read{' '}
          <strong className="break-all">{entry.key}</strong>, so deleting it
          changes nothing about how the service behaves. It cannot be brought
          back here; the audit log keeps the value it had.
        </p>
      }
      confirmLabel="Delete stored value"
      isPending={remove.isPending}
      error={remove.error}
      onConfirm={() => remove.mutate(undefined, { onSuccess: onClose })}
      onClose={onClose}
    />
  );
}

/** The rows an earlier version stored, which have no effect */
function IgnoredValues({
  entries,
  canUpdate,
  onDelete,
}: {
  entries: SettingEntry[];
  canUpdate: boolean;
  onDelete: (entry: SettingEntry) => void;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-3">
      <h4 id={id} className="font-medium">
        Stored values the server ignores
      </h4>
      <p className="text-sm text-muted-foreground">
        These were stored by an earlier version of the admin console. The server
        reads none of them, so they have no effect, whatever their names say.
        {canUpdate && ' You can delete them.'}
      </p>
      <DataTable
        caption="Stored values the server ignores"
        columns={['Name', 'Value', 'Last change', canUpdate && 'Actions']}
      >
        {entries.map(entry => (
          <TableRow key={entry.key}>
            <TableCell>
              <span className="break-all font-mono text-xs">{entry.key}</span>
              {entry.description && (
                <Truncated
                  text={entry.description}
                  className="text-xs text-muted-foreground"
                />
              )}
            </TableCell>
            <TableCell>
              <Truncated text={storedValue(entry)} className="font-mono text-xs" />
            </TableCell>
            <TableCell className="whitespace-nowrap">
              {formatDateTime(entry.updatedAt)}
            </TableCell>
            {canUpdate && (
              <TableCell>
                <Button
                  variant="outline"
                  size="sm"
                  className="text-red-600 dark:text-red-400"
                  onClick={() => onDelete(entry)}
                  aria-label={`Delete ${entry.key}`}
                >
                  Delete
                </Button>
              </TableCell>
            )}
          </TableRow>
        ))}
      </DataTable>
    </section>
  );
}

export function ConfigSection() {
  const canUpdate = usePermissions().can('config:update');
  const [resetting, setResetting] = useState<SettingEntry | null>(null);
  const [deleting, setDeleting] = useState<SettingEntry | null>(null);
  const query = useAdminQuery(['config'], signal => getConfig(signal));

  return (
    <Section title="System settings">
      <QueryView query={query}>
        {configs => {
          const applied = configs.filter(entry => entry.applied).sort(byOrder);
          const ignored = configs.filter(entry => !entry.applied);
          return (
            <div className="space-y-6">
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  A change takes effect at once on the server that handles it
                  and within 10 seconds on any other. Every change is recorded
                  in the audit log.
                </p>
                <MissingPermissions
                  actions={[['config:update', 'change settings']]}
                />
              </div>
              <div className="space-y-4">
                {applied.map(entry => {
                  const Control = CONTROLS[entry.type];
                  // Something is stored: the value in force, or one that cannot be used
                  const hasStored =
                    entry.isDefault === false || entry.storedValueIgnored === true;
                  return (
                    Control && (
                      <Control
                        key={entry.key}
                        entry={entry}
                        canUpdate={canUpdate}
                        onReset={
                          canUpdate && hasStored
                            ? () => setResetting(entry)
                            : undefined
                        }
                      />
                    )
                  );
                })}
              </div>
              {ignored.length > 0 && (
                <IgnoredValues
                  entries={ignored}
                  canUpdate={canUpdate}
                  onDelete={setDeleting}
                />
              )}
            </div>
          );
        }}
      </QueryView>
      {resetting && (
        <ResetDialog entry={resetting} onClose={() => setResetting(null)} />
      )}
      {deleting && (
        <DeleteDialog entry={deleting} onClose={() => setDeleting(null)} />
      )}
    </Section>
  );
}
