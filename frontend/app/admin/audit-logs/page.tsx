'use client';

import { TableCell, TableRow } from '@/components/ui/table';
import { DataTable, ListView } from '@/components/admin/ListView';
import {
  NO_VALUE,
  formatDateTime,
  humanize,
  isSecretName,
  toSafeJson,
} from '@/components/admin/format';
import {
  isDate,
  isObjectId,
  isText,
  useAdminQuery,
  useListParams,
} from '@/components/admin/hooks';
import {
  DateField,
  FilterChip,
  PageHeader,
  SearchField,
  SelectField,
  Truncated,
  UserCell,
} from '@/components/admin/ui';
import { getAuditLogs } from '@/lib/api/admin';
import {
  AUDIT_EVENT_TYPES,
  AUDIT_TARGET_TYPES,
  type AuditLogEntry,
} from '@/types/admin';

const MAX_TARGET_ID_LENGTH = 200;

const FILTERS = {
  event: AUDIT_EVENT_TYPES,
  targetType: AUDIT_TARGET_TYPES,
  targetId: isText(MAX_TARGET_ID_LENGTH),
  performedBy: isObjectId,
  startDate: isDate,
  endDate: isDate,
};

function EntryDetails({ entry }: { entry: AuditLogEntry }) {
  const details = entry.details ?? {};
  // Config changes record the old and new value of the setting
  const secret =
    entry.targetType === 'config' && isSecretName(entry.targetId ?? '');
  const hasDetails = Object.keys(details).length > 0;
  if (!hasDetails && !entry.userAgent) return <>{NO_VALUE}</>;

  return (
    <details className="max-w-md text-xs">
      <summary className="cursor-pointer">
        Show<span className="sr-only"> details of {humanize(entry.event ?? NO_VALUE)}</span>
      </summary>
      {hasDetails && (
        <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2">
          {secret
            ? 'Hidden: the name of this setting suggests a credential.'
            : toSafeJson(details)}
        </pre>
      )}
      {entry.userAgent && (
        <p className="mt-2 break-words text-muted-foreground">
          Browser: {entry.userAgent}
        </p>
      )}
    </details>
  );
}

export default function AdminAuditLogsPage() {
  const params = useListParams(FILTERS);
  const { page, limit, filters, setFilters } = params;
  const query = useAdminQuery(
    ['audit-logs', page, limit, filters],
    signal => getAuditLogs({ page, limit, ...filters }, signal),
    { keepPrevious: true }
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Admin actions"
        description="Every change made by an admin, newest first."
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <SelectField
          label="Action"
          anyLabel="All actions"
          options={AUDIT_EVENT_TYPES}
          value={filters.event}
          onChange={event => setFilters({ event })}
        />
        <SelectField
          label="Target"
          anyLabel="All targets"
          options={AUDIT_TARGET_TYPES}
          value={filters.targetType}
          onChange={targetType => setFilters({ targetType })}
        />
        <SearchField
          label="Target ID"
          placeholder="Exact ID or setting name"
          maxLength={MAX_TARGET_ID_LENGTH}
          value={filters.targetId}
          onSearch={targetId => setFilters({ targetId }, 'replace')}
        />
        <DateField
          label="From"
          value={filters.startDate}
          max={filters.endDate}
          onChange={startDate => setFilters({ startDate })}
        />
        <DateField
          label="To"
          value={filters.endDate}
          min={filters.startDate}
          onChange={endDate => setFilters({ endDate })}
        />
      </div>
      {filters.performedBy && (
        <FilterChip
          label={`Actions by admin ${filters.performedBy}`}
          onRemove={() => setFilters({ performedBy: '' })}
        />
      )}

      <ListView query={query} params={params} noun="audit log entries">
        {entries => (
          <DataTable
            caption="Audit log"
            columns={[
              'Time',
              'Action',
              'Admin',
              'Target',
              'IP address',
              'Details',
            ]}
          >
            {entries.map(entry => (
              <TableRow key={entry._id} className="align-top">
                <TableCell className="whitespace-nowrap">
                  {formatDateTime(entry.createdAt)}
                </TableCell>
                <TableCell className="whitespace-nowrap font-medium">
                  {humanize(entry.event ?? NO_VALUE)}
                </TableCell>
                <TableCell>
                  <UserCell user={entry.performedBy} />
                </TableCell>
                <TableCell>
                  {humanize(entry.targetType ?? NO_VALUE)}
                  <Truncated
                    text={entry.targetId ?? NO_VALUE}
                    className="max-w-[14rem] font-mono text-xs text-muted-foreground"
                  />
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {entry.ipAddress ?? NO_VALUE}
                </TableCell>
                <TableCell>
                  <EntryDetails entry={entry} />
                </TableCell>
              </TableRow>
            ))}
          </DataTable>
        )}
      </ListView>
    </div>
  );
}
