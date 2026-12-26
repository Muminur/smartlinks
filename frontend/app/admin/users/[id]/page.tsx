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
import type { AdminUserDetail, UsageMetric } from '@/types/admin';

/** "8 of 50"; a plan without that limit has -1 for it */
const formatUsage = ({ used, limit }: UsageMetric): string =>
  limit < 0
    ? `${formatNumber(used)}, no limit`
    : `${formatNumber(used)} of ${formatNumber(limit)}`;

/**
 * The plan in force. The dates on the account's record belong to the paid plan
 * it names, so they are shown only while that plan runs; once it has ended the
 * account is on the Free plan, and the ended plan is named beside it.
 */
function planRows({
  type,
  storedType,
  isExpired,
  endDate,
  autoRenew,
}: AdminUserDetail['plan']): Array<[string, string]> {
  if (isExpired) {
    return [
      ['Plan', humanize(type)],
      ['Ended plan', `${humanize(storedType)}, paid until ${formatDate(endDate)}`],
    ];
  }
  if (type === 'free' || !endDate) return [['Plan', humanize(type)]];
  return [
    ['Plan', humanize(type)],
    ['Plan ends', formatDate(endDate)],
    ['Renews automatically', autoRenew ? 'Yes' : 'No'],
  ];
}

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
        {({ user, stats, plan, usage }) => (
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
                    ...planRows(plan),
                    ['Active links', formatUsage(usage.links)],
                    [
                      `Tracked clicks since ${formatDate(usage.periodStart)}`,
                      formatUsage(usage.clicks),
                    ],
                    ['Custom domains', formatUsage(usage.domains)],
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
