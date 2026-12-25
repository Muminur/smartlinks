'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { TableCell, TableRow } from '@/components/ui/table';
import { DataTable, QueryView } from '@/components/admin/ListView';
import {
  formatMoney,
  formatNumber,
  formatUtcDate,
  humanize,
} from '@/components/admin/format';
import { isDate, useAdminQuery, useListParams } from '@/components/admin/hooks';
import {
  RequirePermission,
  usePermissions,
} from '@/components/admin/permissions';
import {
  DateField,
  PageHeader,
  Section,
  SelectField,
  StatTile,
} from '@/components/admin/ui';
import { getAnalytics, getRevenue } from '@/lib/api/admin';
import type { CountByKey, PlatformAnalytics } from '@/types/admin';

const DailyClicksChart = dynamic(
  () => import('@/components/admin/DailyClicksChart'),
  {
    ssr: false,
    loading: () => <div className="h-72" />,
  }
);

const DAY_MS = 24 * 60 * 60 * 1000;

const FILTERS = {
  startDate: isDate,
  endDate: isDate,
  currency: (value: string) => /^[A-Z]{3}$/.test(value),
};

const toDay = (time: number): string =>
  new Date(time).toISOString().slice(0, 10);

/** The last 30 days, today included */
const getDefaultRange = () => {
  const now = Date.now();
  return { startDate: toDay(now - 29 * DAY_MS), endDate: toDay(now) };
};

/** The API leaves out days without clicks */
function fillDays({ startDate, endDate, clicksByDate }: PlatformAnalytics) {
  const counts = new Map(clicksByDate.map(({ date, count }) => [date, count]));
  const days: Array<{ date: string; count: number }> = [];
  for (
    let time = Date.parse(startDate);
    time <= Date.parse(endDate);
    time += DAY_MS
  ) {
    const date = toDay(time);
    days.push({ date, count: counts.get(date) ?? 0 });
  }
  return days;
}

function Ranking({
  title,
  rows,
}: {
  title: string;
  rows: Array<{ id: string; label: string; count: number }>;
}) {
  const highest = Math.max(1, ...rows.map(row => row.count));
  return (
    <Section title={title}>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No clicks in this period.
        </p>
      ) : (
        <ol className="space-y-3 text-sm">
          {rows.map(row => (
            <li key={row.id}>
              <div className="flex justify-between gap-4">
                <span className="truncate" title={row.label}>
                  {row.label}
                </span>
                <span className="font-medium">{formatNumber(row.count)}</span>
              </div>
              <div aria-hidden="true" className="mt-1 h-1.5 rounded bg-muted">
                <div
                  className="h-full rounded bg-orange-600"
                  style={{ width: `${(row.count / highest) * 100}%` }}
                />
              </div>
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}

const toRows = (
  counts: CountByKey[],
  label: (key: string) => string = humanize
) => counts.map(({ key, count }) => ({ id: key, label: label(key), count }));

export default function AdminAnalyticsPage() {
  const [defaults] = useState(getDefaultRange);
  const { filters, setFilters } = useListParams(FILTERS);
  const startDate = filters.startDate || defaults.startDate;
  const endDate = filters.endDate || defaults.endDate;
  const currency = filters.currency || 'USD';

  const analytics = useAdminQuery(
    ['analytics', startDate, endDate],
    signal => getAnalytics({ startDate, endDate }, signal),
    { keepPrevious: true }
  );
  const { can } = usePermissions();
  const revenue = useAdminQuery(
    ['revenue', startDate, endDate, currency],
    signal => getRevenue({ startDate, endDate, currency }, signal),
    { keepPrevious: true, enabled: can('audit:read') }
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Platform analytics"
        description="Clicks and revenue across all accounts. Days are in UTC; a period can cover up to 366 days."
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <DateField
          label="From"
          value={startDate}
          max={endDate}
          onChange={value => setFilters({ startDate: value })}
        />
        <DateField
          label="To"
          value={endDate}
          min={startDate}
          onChange={value => setFilters({ endDate: value })}
        />
      </div>

      <QueryView query={analytics}>
        {data => {
          const days = fillDays(data);
          return (
            <div className="space-y-6" aria-busy={analytics.isPlaceholderData}>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <StatTile
                  label="Clicks"
                  value={formatNumber(data.totalClicks)}
                />
                <StatTile
                  label="New users"
                  value={formatNumber(data.newUsers)}
                />
                <StatTile
                  label="New links"
                  value={formatNumber(data.newLinks)}
                />
              </div>
              <Section title="Clicks per day">
                {data.totalClicks === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No clicks in this period.
                  </p>
                ) : (
                  <>
                    <DailyClicksChart days={days} />
                    <details className="mt-4 text-sm">
                      <summary className="cursor-pointer text-muted-foreground">
                        Show as table
                      </summary>
                      <div className="mt-2 max-h-80 overflow-y-auto">
                        <DataTable
                          caption="Clicks per day"
                          columns={['Day', 'Clicks']}
                        >
                          {days.map(({ date, count }) => (
                            <TableRow key={date}>
                              <TableCell className="py-2">
                                {formatUtcDate(date)}
                              </TableCell>
                              <TableCell className="py-2">
                                {formatNumber(count)}
                              </TableCell>
                            </TableRow>
                          ))}
                        </DataTable>
                      </div>
                    </details>
                  </>
                )}
              </Section>
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <Ranking
                  title="Top links"
                  rows={data.topLinks.map(({ linkId, slug, count }) => ({
                    id: linkId,
                    label: slug === null ? 'Deleted link' : `/${slug}`,
                    count,
                  }))}
                />
                <Ranking
                  title="Top countries"
                  rows={toRows(data.topCountries, key =>
                    key === 'unknown' ? 'Unknown' : key
                  )}
                />
                <Ranking title="Devices" rows={toRows(data.devices)} />
                <Ranking title="Referrers" rows={toRows(data.referrers)} />
              </div>
            </div>
          );
        }}
      </QueryView>

      <Section title="Revenue from completed payments">
        <RequirePermission permission="audit:read">
          <QueryView query={revenue}>
            {data => {
              const currencies = [
                ...new Set([
                  currency,
                  ...data.byCurrency.map(entry => entry.currency),
                ]),
              ].sort();
              return (
                <div
                  className="space-y-4"
                  aria-busy={revenue.isPlaceholderData}
                >
                  <div className="max-w-xs">
                    <SelectField
                      label="Currency"
                      options={currencies}
                      optionLabel={value => value}
                      value={currency}
                      onChange={value => setFilters({ currency: value })}
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <StatTile
                      label="Revenue"
                      value={formatMoney(data.totalRevenue, data.currency)}
                    />
                    <StatTile
                      label="Payments"
                      value={formatNumber(data.transactionCount)}
                    />
                    <StatTile
                      label="Average payment"
                      value={formatMoney(
                        data.averageTransaction,
                        data.currency
                      )}
                    />
                  </div>
                  {data.byCurrency.length > 1 && (
                    <DataTable
                      caption="Revenue by currency"
                      columns={['Currency', 'Revenue', 'Payments']}
                    >
                      {data.byCurrency.map(entry => (
                        <TableRow key={entry.currency}>
                          <TableCell>{entry.currency}</TableCell>
                          <TableCell>
                            {formatMoney(entry.totalRevenue, entry.currency)}
                          </TableCell>
                          <TableCell>
                            {formatNumber(entry.transactionCount)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </DataTable>
                  )}
                </div>
              );
            }}
          </QueryView>
        </RequirePermission>
      </Section>
    </div>
  );
}
