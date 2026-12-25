'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { QueryView } from '@/components/admin/ListView';
import {
  NO_VALUE,
  formatDate,
  formatDateTime,
  formatNumber,
  humanize,
} from '@/components/admin/format';
import { useAdminQuery } from '@/components/admin/hooks';
import { MissingPermissions, useCanOpen } from '@/components/admin/permissions';
import {
  Details,
  PageHeader,
  Section,
  StatusBadge,
  textLinkClass,
} from '@/components/admin/ui';
import { UserActions } from '@/components/admin/user-actions';
import { getUser } from '@/lib/api/admin';

const formatUsage = (used: number, limit: number): string =>
  `${formatNumber(used)} of ${formatNumber(limit)}`;

export default function AdminUserPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const canOpen = useCanOpen();
  const [deleted, setDeleted] = useState(false);
  const query = useAdminQuery(['user', id], signal => getUser(id, signal), {
    enabled: !deleted,
  });

  return (
    <div className="space-y-6">
      <Link href="/admin/users" className={textLinkClass}>
        Back to users
      </Link>
      <QueryView query={query}>
        {({ user, stats }) => (
          <div className="space-y-6">
            <PageHeader title={user.name} description={user.email}>
              {!deleted && (
                <UserActions
                  user={user}
                  onDeleted={() => {
                    setDeleted(true);
                    router.replace('/admin/users');
                  }}
                />
              )}
            </PageHeader>

            <MissingPermissions
              actions={[
                ['users:ban', 'ban users'],
                ['users:unban', 'lift bans'],
                ['users:delete', 'delete users'],
              ]}
            />

            {user.isBanned && (
              <Section title="Banned">
                <Details
                  items={[
                    ['Reason', user.banReason || NO_VALUE],
                    ['Since', formatDateTime(user.bannedAt)],
                    [
                      'Banned by',
                      user.bannedBy ? (
                        <Link
                          key="by"
                          href={`/admin/users/${encodeURIComponent(user.bannedBy)}`}
                          className={textLinkClass}
                        >
                          View admin
                        </Link>
                      ) : (
                        NO_VALUE
                      ),
                    ],
                  ]}
                />
              </Section>
            )}

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <Section title="Account">
                <Details
                  items={[
                    [
                      'Status',
                      <StatusBadge
                        key="status"
                        tone={user.isBanned ? 'bad' : 'good'}
                      >
                        {user.isBanned ? 'Banned' : 'Active'}
                      </StatusBadge>,
                    ],
                    [
                      'Role',
                      user.isSuperAdmin ? 'Super admin' : humanize(user.role),
                    ],
                    ['Email verified', user.emailVerified ? 'Yes' : 'No'],
                    ['Joined', formatDateTime(user.createdAt)],
                    ['Last sign-in', formatDateTime(user.lastLogin)],
                    [
                      'User ID',
                      <span key="id" className="font-mono text-xs">
                        {user._id}
                      </span>,
                    ],
                  ]}
                />
              </Section>
              <Section title="Plan and usage">
                <Details
                  items={[
                    ['Plan', humanize(user.plan.type)],
                    ['Plan ends', formatDate(user.plan.endDate)],
                    [
                      'Renews automatically',
                      user.plan.autoRenew ? 'Yes' : 'No',
                    ],
                    [
                      'Links',
                      formatUsage(
                        user.quota.linksCreated,
                        user.quota.linksLimit
                      ),
                    ],
                    [
                      'Clicks',
                      formatUsage(
                        user.quota.clicksTracked,
                        user.quota.clicksLimit
                      ),
                    ],
                    [
                      'Domains',
                      formatUsage(
                        user.quota.domainsUsed,
                        user.quota.domainsLimit
                      ),
                    ],
                    [
                      'All links, inactive ones included',
                      formatNumber(stats.links),
                    ],
                    ['All clicks on those links', formatNumber(stats.clicks)],
                  ]}
                />
              </Section>
            </div>

            <nav
              aria-label="Related records"
              className="flex flex-wrap gap-4 text-sm"
            >
              {[
                ['Links of this user', `/admin/links?userId=${user._id}`],
                ['Payments of this user', `/admin/payments?userId=${user._id}`],
                [
                  'Admin actions on this account',
                  `/admin/audit-logs?targetId=${user._id}`,
                ],
                ...(user.role === 'admin'
                  ? [
                      [
                        'Actions by this admin',
                        `/admin/audit-logs?performedBy=${user._id}`,
                      ],
                    ]
                  : []),
              ].map(
                ([label, href]) =>
                  href &&
                  canOpen(href) && (
                    <Link key={label} href={href} className={textLinkClass}>
                      {label}
                    </Link>
                  )
              )}
            </nav>
          </div>
        )}
      </QueryView>
    </div>
  );
}
