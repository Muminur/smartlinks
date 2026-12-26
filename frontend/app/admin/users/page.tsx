'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { TableCell, TableRow } from '@/components/ui/table';
import { DataTable, ListView } from '@/components/admin/ListView';
import { formatDate, formatNumber, humanize } from '@/components/admin/format';
import { isText, useAdminQuery, useListParams } from '@/components/admin/hooks';
import {
  MissingPermissions,
  usePermissions,
} from '@/components/admin/permissions';
import {
  PageHeader,
  SearchField,
  SelectField,
  StatusBadge,
  Truncated,
  textLinkClass,
} from '@/components/admin/ui';
import {
  BulkBanDialog,
  UserActions,
  useCanModerate,
} from '@/components/admin/user-actions';
import { getUsers } from '@/lib/api/admin';
import { useAuthStore } from '@/stores/auth-store';
import {
  BOOLEAN_VALUES,
  PLAN_TYPES,
  USER_ROLES,
  type AdminUser,
} from '@/types/admin';

const FILTERS = {
  search: isText(),
  role: USER_ROLES,
  planType: PLAN_TYPES,
  isBanned: BOOLEAN_VALUES,
};

export default function AdminUsersPage() {
  const params = useListParams(FILTERS);
  const { page, limit, filters, setFilters } = params;
  const ownId = useAuthStore(state => state.user?.id);
  const canModerate = useCanModerate();
  const { can } = usePermissions();
  const canBan = can('users:ban');
  const hasActions = canBan || can('users:unban') || can('users:delete');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulkBanOpen, setBulkBanOpen] = useState(false);

  const query = useAdminQuery(
    ['users', page, limit, filters],
    signal => getUsers({ page, limit, ...filters }, signal),
    { keepPrevious: true }
  );

  const toggle = (users: AdminUser[], checked: boolean) =>
    setSelected(current => {
      const next = new Set(current);
      users.forEach(user =>
        checked ? next.add(user._id) : next.delete(user._id)
      );
      return next;
    });

  // Only what is on screen can be banned, never a selection the admin cannot see
  const bannable = (query.data?.data ?? []).filter(
    user => canBan && canModerate(user) && !user.isBanned
  );
  const chosen = bannable.filter(user => selected.has(user._id));

  return (
    <div className="space-y-6">
      <PageHeader
        title="User accounts"
        description="Search and manage accounts."
      />
      <MissingPermissions
        actions={[
          ['users:ban', 'ban users'],
          ['users:unban', 'lift bans'],
          ['users:delete', 'delete users'],
        ]}
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <SearchField
          label="Search"
          placeholder="Name or email"
          value={filters.search}
          onSearch={search => setFilters({ search }, 'replace')}
        />
        <SelectField
          label="Role"
          anyLabel="All roles"
          options={USER_ROLES}
          value={filters.role}
          onChange={role => setFilters({ role })}
        />
        <SelectField
          label="Plan"
          anyLabel="All plans"
          options={PLAN_TYPES}
          value={filters.planType}
          onChange={planType => setFilters({ planType })}
        />
        <SelectField
          label="Status"
          anyLabel="All statuses"
          options={BOOLEAN_VALUES}
          optionLabel={value => (value === 'true' ? 'Banned' : 'Not banned')}
          value={filters.isBanned}
          onChange={isBanned => setFilters({ isBanned })}
        />
      </div>

      {chosen.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted p-3 text-sm">
          <span role="status">{chosen.length} selected</span>
          <Button
            variant="destructive"
            size="sm"
            onClick={() => setBulkBanOpen(true)}
          >
            Ban selected
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setSelected(new Set())}
          >
            Clear selection
          </Button>
        </div>
      )}
      {bulkBanOpen && (
        <BulkBanDialog users={chosen} onClose={() => setBulkBanOpen(false)} />
      )}

      <ListView query={query} params={params} noun="users">
        {users => (
          <DataTable
            caption="User accounts"
            columns={[
              canBan && (
                <Checkbox
                  key="select"
                  aria-label="Select all users on this page that can be banned"
                  disabled={bannable.length === 0}
                  checked={
                    chosen.length === 0
                      ? false
                      : chosen.length === bannable.length || 'indeterminate'
                  }
                  onCheckedChange={checked =>
                    toggle(bannable, checked === true)
                  }
                />
              ),
              'User',
              'Role',
              'Plan',
              'Links',
              'Status',
              'Joined',
              hasActions && 'Actions',
            ]}
          >
            {users.map(user => (
              <TableRow key={user._id}>
                {canBan && (
                  <TableCell>
                    {bannable.includes(user) && (
                      <Checkbox
                        aria-label={`Select ${user.email}`}
                        checked={selected.has(user._id)}
                        onCheckedChange={checked =>
                          toggle([user], checked === true)
                        }
                      />
                    )}
                  </TableCell>
                )}
                <TableCell>
                  <Link
                    href={`/admin/users/${user._id}`}
                    className={textLinkClass}
                  >
                    <Truncated text={user.name} />
                  </Link>
                  <Truncated
                    text={user.email}
                    className="text-xs text-muted-foreground"
                  />
                </TableCell>
                <TableCell>
                  {humanize(user.role)}
                  {user._id === ownId && ' (you)'}
                </TableCell>
                {/* The plan in force, which is also what the filter and the overview go by */}
                <TableCell data-testid="plan">
                  {humanize(user.effectivePlan.type)}
                  {user.effectivePlan.isExpired && (
                    <span className="block whitespace-nowrap text-xs text-muted-foreground">
                      {humanize(user.plan.type)} plan ended
                    </span>
                  )}
                </TableCell>
                <TableCell>{formatNumber(user.quota.linksCreated)}</TableCell>
                <TableCell>
                  <StatusBadge tone={user.isBanned ? 'bad' : 'good'}>
                    {user.isBanned ? 'Banned' : 'Active'}
                  </StatusBadge>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {formatDate(user.createdAt)}
                </TableCell>
                {hasActions && (
                  <TableCell>
                    <div className="flex gap-2">
                      <UserActions user={user} />
                    </div>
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
