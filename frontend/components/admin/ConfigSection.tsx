'use client';

import { useId, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/label';
import { TableCell, TableRow } from '@/components/ui/table';
import { getConfig, updateConfig } from '@/lib/api/admin';
import {
  BOOLEAN_VALUES,
  CONFIG_CATEGORIES,
  CONFIG_KEY_PATTERN,
  CONFIG_VALUE_TYPES,
  MAX_NOTE_LENGTH,
  type ConfigUpdate,
  type ConfigValueType,
  type SystemConfigEntry,
} from '@/types/admin';
import { ConfirmDialog } from './ConfirmDialog';
import { DataTable, QueryView } from './ListView';
import { formatDateTime, humanize, isSecretName, toSafeJson } from './format';
import { useAdminMutation, useAdminQuery, useListParams } from './hooks';
import { MissingPermissions, usePermissions } from './permissions';
import {
  Section,
  SelectField,
  TextAreaField,
  Truncated,
  textareaClass,
} from './ui';

/** Nothing in the backend reads these values; change this once something does */
const NOT_APPLIED =
  'Settings are stored and recorded in the audit log, but the server does not use them yet, so a change has no effect on the platform.';

const FILTERS = { category: CONFIG_CATEGORIES };

const TYPE_LABELS: Record<ConfigValueType, string> = {
  string: 'Text',
  number: 'Number',
  boolean: 'Yes or no',
  json: 'JSON object or list',
};

const HIDDEN_VALUE = 'Hidden: the name suggests a credential';

const displayValue = (entry: SystemConfigEntry): string => {
  if (isSecretName(entry.key)) return HIDDEN_VALUE;
  return typeof entry.value === 'string'
    ? entry.value
    : toSafeJson(entry.value);
};

/** The text to start editing with; values that are hidden start empty */
const toDraft = (entry: SystemConfigEntry): string => {
  const { key, value } = entry;
  if (isSecretName(key)) return '';
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
};

type Parsed = { ok: true; value: unknown } | { ok: false; message: string };

/** Same rules as the backend's getConfigValueError, for immediate feedback */
export function parseConfigValue(draft: string, type: ConfigValueType): Parsed {
  switch (type) {
    case 'string':
      return { ok: true, value: draft };
    case 'boolean':
      return draft === 'true' || draft === 'false'
        ? { ok: true, value: draft === 'true' }
        : { ok: false, message: 'Choose a value.' };
    case 'number': {
      const value = Number(draft);
      return draft.trim() !== '' && Number.isFinite(value)
        ? { ok: true, value }
        : { ok: false, message: 'Enter a number.' };
    }
    case 'json':
      try {
        const value: unknown = JSON.parse(draft);
        return value !== null && typeof value === 'object'
          ? { ok: true, value }
          : { ok: false, message: 'Enter a JSON object or list.' };
      } catch {
        return { ok: false, message: 'This is not valid JSON.' };
      }
  }
}

function ValueField({
  type,
  draft,
  onChange,
  error,
}: {
  type: ConfigValueType;
  draft: string;
  onChange: (draft: string) => void;
  error?: string;
}) {
  const id = useId();
  if (type === 'boolean') {
    return (
      <SelectField
        label="New value"
        anyLabel="Choose a value"
        options={BOOLEAN_VALUES}
        optionLabel={value => (value === 'true' ? 'Yes (true)' : 'No (false)')}
        value={draft === 'true' || draft === 'false' ? draft : ''}
        onChange={onChange}
      />
    );
  }
  const showError = draft !== '' && error !== undefined;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>New value</Label>
      {type === 'number' ? (
        <Input
          id={id}
          inputMode="decimal"
          value={draft}
          autoComplete="off"
          aria-invalid={showError}
          aria-describedby={`${id}-error`}
          onChange={event => onChange(event.target.value)}
        />
      ) : (
        <textarea
          id={id}
          rows={type === 'json' ? 8 : 3}
          value={draft}
          maxLength={10000}
          spellCheck={false}
          aria-invalid={showError}
          aria-describedby={`${id}-error`}
          onChange={event => onChange(event.target.value)}
          className={`${textareaClass} ${type === 'json' ? 'font-mono' : ''}`}
        />
      )}
      <p id={`${id}-error`} className="text-xs text-red-600 dark:text-red-400">
        {showError && error}
      </p>
    </div>
  );
}

/** Changes `entry`, or adds a setting when there is none */
function ConfigDialog({
  entry,
  onClose,
}: {
  entry?: SystemConfigEntry;
  onClose: () => void;
}) {
  const keyId = useId();
  const [key, setKey] = useState(entry?.key ?? '');
  const [type, setType] = useState<ConfigValueType>(entry?.type ?? 'string');
  const [draft, setDraft] = useState(entry ? toDraft(entry) : '');
  const [description, setDescription] = useState(entry?.description ?? '');
  const [category, setCategory] = useState(entry?.category ?? 'general');

  const parsed = parseConfigValue(draft, type);
  const keyValid = CONFIG_KEY_PATTERN.test(key);
  // A hidden value starts out empty, and saving that by accident would erase it
  const blankSecret = isSecretName(key) && draft === '';

  const save = useAdminMutation({
    mutationFn: async (update: ConfigUpdate) => {
      // The API overwrites an existing key, and the list may be filtered
      if (
        !entry &&
        (await getConfig()).some(existing => existing.key === key)
      ) {
        throw {
          status: 409,
          message: `A setting named ${key} already exists. Edit it instead.`,
        };
      }
      await updateConfig(key, update);
    },
    affects: ['config', 'audit-logs'],
    success: () =>
      entry ? `${key} has been changed` : `${key} has been added`,
  });

  return (
    <ConfirmDialog
      title={entry ? 'Change this setting?' : 'Add a setting'}
      description={
        entry ? (
          <>
            <p>
              This replaces the stored value of{' '}
              <strong className="break-all">{entry.key}</strong>. {NOT_APPLIED}{' '}
              The old and new values are kept in the audit log.
            </p>
            <p>Current value:</p>
            <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 text-xs">
              {displayValue(entry)}
            </pre>
          </>
        ) : (
          <p>
            {NOT_APPLIED} Its name and type cannot be changed later, and
            settings cannot be deleted. Do not store passwords or API keys here:
            every admin who can read settings can see them.
          </p>
        )
      }
      confirmLabel={entry ? 'Change setting' : 'Add setting'}
      destructive={false}
      canConfirm={keyValid && parsed.ok && !blankSecret}
      isPending={save.isPending}
      error={save.error}
      onConfirm={() => {
        if (!parsed.ok) return;
        save.mutate(
          {
            value: parsed.value,
            type,
            description: description.trim(),
            category,
          },
          { onSuccess: onClose }
        );
      }}
      onClose={onClose}
    >
      {!entry && (
        <>
          <div className="space-y-1.5">
            <Label htmlFor={keyId}>Name</Label>
            <Input
              id={keyId}
              value={key}
              maxLength={100}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-describedby={`${keyId}-hint`}
              onChange={event => setKey(event.target.value)}
            />
            <p id={`${keyId}-hint`} className="text-xs text-muted-foreground">
              Lowercase letters, numbers, dots, dashes and underscores, starting
              with a letter.
            </p>
          </div>
          <SelectField
            label="Type"
            options={CONFIG_VALUE_TYPES}
            optionLabel={value => TYPE_LABELS[value]}
            value={type}
            onChange={value => {
              if (!value) return;
              setType(value);
              setDraft('');
            }}
          />
        </>
      )}
      <ValueField
        type={type}
        draft={draft}
        onChange={setDraft}
        error={parsed.ok ? undefined : parsed.message}
      />
      <SelectField
        label="Category"
        options={CONFIG_CATEGORIES}
        value={category}
        onChange={value => value && setCategory(value)}
      />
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

export function ConfigSection() {
  const { filters, setFilters } = useListParams(FILTERS);
  const { category } = filters;
  const canUpdate = usePermissions().can('config:update');
  const [editing, setEditing] = useState<SystemConfigEntry | 'new' | null>(
    null
  );
  const query = useAdminQuery(
    ['config', category],
    signal => getConfig(category, signal),
    { keepPrevious: true }
  );

  return (
    <Section title="System settings">
      <p
        role="note"
        className="mb-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
      >
        {NOT_APPLIED}
      </p>
      <QueryView query={query}>
        {configs => (
          <div className="space-y-4" aria-busy={query.isPlaceholderData}>
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="w-56">
                <SelectField
                  label="Category"
                  anyLabel="All categories"
                  options={CONFIG_CATEGORIES}
                  value={category}
                  onChange={value => setFilters({ category: value })}
                />
              </div>
              {canUpdate && (
                <Button variant="outline" onClick={() => setEditing('new')}>
                  Add setting
                </Button>
              )}
            </div>
            <MissingPermissions
              actions={[['config:update', 'change settings']]}
            />
            {configs.length === 0 ? (
              <EmptyState
                title="No settings found"
                description={
                  category
                    ? 'There are no settings in this category.'
                    : 'Nothing is configured yet.'
                }
              />
            ) : (
              <DataTable
                caption="System settings"
                columns={[
                  'Name',
                  'Value',
                  'Category',
                  'Last change',
                  canUpdate && 'Actions',
                ]}
              >
                {configs.map(entry => (
                  <TableRow key={entry.key}>
                    <TableCell>
                      <span className="break-all font-mono text-xs">
                        {entry.key}
                      </span>
                      {entry.description && (
                        <Truncated
                          text={entry.description}
                          className="text-xs text-muted-foreground"
                        />
                      )}
                    </TableCell>
                    <TableCell>
                      <Truncated
                        text={displayValue(entry)}
                        className="font-mono text-xs"
                      />
                    </TableCell>
                    <TableCell>{humanize(entry.category)}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      {formatDateTime(entry.updatedAt)}
                    </TableCell>
                    {canUpdate && (
                      <TableCell>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setEditing(entry)}
                          aria-label={`Change ${entry.key}`}
                        >
                          Change
                        </Button>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </DataTable>
            )}
          </div>
        )}
      </QueryView>
      {editing && (
        <ConfigDialog
          entry={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </Section>
  );
}
