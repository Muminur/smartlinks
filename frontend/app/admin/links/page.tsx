'use client';

import { TableCell, TableRow } from '@/components/ui/table';
import { DataTable, ListView } from '@/components/admin/ListView';
import { formatDate, formatNumber, humanize } from '@/components/admin/format';
import {
  isObjectId,
  isText,
  useAdminQuery,
  useListParams,
} from '@/components/admin/hooks';
import { LinkActions } from '@/components/admin/link-actions';
import {
  MissingPermissions,
  usePermissions,
} from '@/components/admin/permissions';
import {
  ExternalUrl,
  FilterChip,
  PageHeader,
  SearchField,
  SelectField,
  StatusBadge,
  Truncated,
  UserCell,
} from '@/components/admin/ui';
import { getLinks } from '@/lib/api/admin';
import { BOOLEAN_VALUES, LINK_FLAG_REASONS } from '@/types/admin';

const FILTERS = {
  search: isText(),
  isFlagged: BOOLEAN_VALUES,
  flagReason: LINK_FLAG_REASONS,
  isActive: BOOLEAN_VALUES,
  userId: isObjectId,
};

export default function AdminLinksPage() {
  const params = useListParams(FILTERS);
  const { page, limit, filters, setFilters } = params;
  const { can } = usePermissions();
  const hasActions =
    can('links:flag') || can('links:unflag') || can('links:delete');
  const query = useAdminQuery(
    ['links', page, limit, filters],
    signal => getLinks({ page, limit, ...filters }, signal),
    { keepPrevious: true }
  );

  return (
    <div className="space-y-6">
      <PageHeader title="All links" description="Links of every user." />
      <MissingPermissions
        actions={[
          ['links:flag', 'flag links'],
          ['links:unflag', 'remove flags'],
          ['links:delete', 'delete links'],
        ]}
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <SearchField
          label="Search"
          placeholder="Slug, destination or title"
          value={filters.search}
          onSearch={search => setFilters({ search }, 'replace')}
        />
        <SelectField
          label="Moderation"
          anyLabel="All links"
          options={BOOLEAN_VALUES}
          optionLabel={value => (value === 'true' ? 'Flagged' : 'Not flagged')}
          value={filters.isFlagged}
          onChange={isFlagged => setFilters({ isFlagged })}
        />
        <SelectField
          label="Flag reason"
          anyLabel="All reasons"
          options={LINK_FLAG_REASONS}
          value={filters.flagReason}
          onChange={flagReason => setFilters({ flagReason })}
        />
        <SelectField
          label="Status"
          anyLabel="All statuses"
          options={BOOLEAN_VALUES}
          optionLabel={value => (value === 'true' ? 'Active' : 'Inactive')}
          value={filters.isActive}
          onChange={isActive => setFilters({ isActive })}
        />
      </div>
      {filters.userId && (
        <FilterChip
          label={`Owner ${filters.userId}`}
          onRemove={() => setFilters({ userId: '' })}
        />
      )}

      <ListView query={query} params={params} noun="links">
        {links => (
          <DataTable
            caption="Links"
            columns={[
              'Short link',
              'Destination',
              'Owner',
              'Clicks',
              'Status',
              'Created',
              hasActions && 'Actions',
            ]}
          >
            {links.map(link => (
              <TableRow key={link._id}>
                <TableCell>
                  <ExternalUrl url={link.shortUrl} label={`/${link.slug}`} />
                  {link.title && (
                    <Truncated
                      text={link.title}
                      className="max-w-[12rem] text-xs text-muted-foreground"
                    />
                  )}
                </TableCell>
                <TableCell>
                  <ExternalUrl url={link.originalUrl} />
                </TableCell>
                <TableCell>
                  <UserCell user={link.userId} missing="No account" />
                </TableCell>
                <TableCell>{formatNumber(link.clicks)}</TableCell>
                <TableCell>
                  <div className="space-y-1">
                    <StatusBadge tone={link.isActive ? 'good' : 'neutral'}>
                      {link.isActive ? 'Active' : 'Inactive'}
                    </StatusBadge>
                    {link.moderation?.isFlagged && (
                      <>
                        <br />
                        <StatusBadge tone="bad">
                          Flagged
                          {link.moderation.flagReason &&
                            `: ${humanize(link.moderation.flagReason)}`}
                        </StatusBadge>
                        {link.moderation.flagNote && (
                          <Truncated
                            text={link.moderation.flagNote}
                            className="max-w-[12rem] text-xs text-muted-foreground"
                          />
                        )}
                      </>
                    )}
                  </div>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {formatDate(link.createdAt)}
                </TableCell>
                {hasActions && (
                  <TableCell>
                    <LinkActions link={link} />
                  </TableCell>
                )}
              </TableRow>
            ))}
          </DataTable>
        )}
      </ListView>
    </div>
  );
}
