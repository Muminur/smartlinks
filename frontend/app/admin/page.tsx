'use client';

import { QueryView } from '@/components/admin/ListView';
import { formatNumber, humanize } from '@/components/admin/format';
import { useAdminQuery } from '@/components/admin/hooks';
import { PageHeader, StatTile } from '@/components/admin/ui';
import { SkeletonStat } from '@/components/ui/skeleton';
import { getStats } from '@/lib/api/admin';
import { PLAN_TYPES } from '@/types/admin';
import { TICKET_STATUSES } from '@/types/tickets';

function Group({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={title} className="space-y-3">
      <h3 className="font-semibold">{title}</h3>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">{children}</div>
    </section>
  );
}

const skeleton = (
  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
    {Array.from({ length: 8 }, (_, index) => (
      <SkeletonStat key={index} />
    ))}
  </div>
);

export default function AdminOverviewPage() {
  const query = useAdminQuery(['stats'], getStats);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Platform overview"
        description="Totals across all accounts."
      />
      <QueryView query={query} skeleton={skeleton}>
        {({ users, links, clicks, tickets }) => (
          <div className="space-y-8">
            <Group title="Users">
              <StatTile
                label="All users"
                value={formatNumber(users.total)}
                href="/admin/users"
              />
              <StatTile
                label="Not banned"
                value={formatNumber(users.active)}
                href="/admin/users?isBanned=false"
              />
              <StatTile
                label="Banned"
                value={formatNumber(users.banned)}
                href="/admin/users?isBanned=true"
              />
              <StatTile
                label="New in the last 30 days"
                value={formatNumber(users.newLast30Days)}
              />
            </Group>
            <Group title="Users by plan">
              {PLAN_TYPES.map(plan => (
                <StatTile
                  key={plan}
                  label={humanize(plan)}
                  value={formatNumber(users.byPlan[plan])}
                  href={`/admin/users?planType=${plan}`}
                />
              ))}
            </Group>
            <Group title="Links and clicks">
              <StatTile
                label="All links"
                value={formatNumber(links.total)}
                detail={`${formatNumber(links.newLast30Days)} new in the last 30 days`}
                href="/admin/links"
              />
              <StatTile
                label="Active links"
                value={formatNumber(links.active)}
                href="/admin/links?isActive=true"
              />
              <StatTile
                label="Flagged links"
                value={formatNumber(links.flagged)}
                href="/admin/links?isFlagged=true"
              />
              <StatTile
                label="All clicks"
                value={formatNumber(clicks.total)}
                detail={`${formatNumber(clicks.last30Days)} in the last 30 days`}
                href="/admin/analytics"
              />
            </Group>
            <Group title="Support tickets">
              {TICKET_STATUSES.map(status => (
                <StatTile
                  key={status}
                  label={humanize(status)}
                  value={formatNumber(tickets[status])}
                  href={`/admin/tickets?status=${status}`}
                />
              ))}
            </Group>
          </div>
        )}
      </QueryView>
    </div>
  );
}
