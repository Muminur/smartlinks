'use client';

import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { QueryView } from '@/components/admin/ListView';
import {
  formatBytes,
  formatDuration,
  formatNumber,
  formatPercent,
} from '@/components/admin/format';
import { useAdminQuery } from '@/components/admin/hooks';
import {
  Details,
  PageHeader,
  Section,
  StatusBadge,
} from '@/components/admin/ui';
import { getHealth } from '@/lib/api/admin';
import type { SystemHealth } from '@/types/admin';

const REFRESH_MS = 30_000;

const timeFormat = new Intl.DateTimeFormat('en-US', { timeStyle: 'medium' });

function Connection({ service }: { service: SystemHealth['database'] }) {
  return (
    <>
      <StatusBadge tone={service.connected ? 'good' : 'bad'}>
        {service.connected ? 'Connected' : 'Not connected'}
      </StatusBadge>
      {service.latencyMs !== null && (
        <span className="ml-2 font-normal text-muted-foreground">
          {formatNumber(service.latencyMs)} ms
        </span>
      )}
    </>
  );
}

export default function AdminHealthPage() {
  const query = useAdminQuery(['health'], getHealth, {
    refetchInterval: REFRESH_MS,
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Server status" description="Updates every 30 seconds.">
        {query.dataUpdatedAt > 0 && (
          <span className="text-sm text-muted-foreground">
            Checked at {timeFormat.format(query.dataUpdatedAt)}
          </span>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw aria-hidden="true" />
          Refresh
        </Button>
      </PageHeader>

      <QueryView query={query}>
        {health => (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Section title="Services">
              <Details
                items={[
                  [
                    'Overall',
                    <StatusBadge
                      key="overall"
                      tone={health.status === 'healthy' ? 'good' : 'warning'}
                    >
                      {health.status === 'healthy' ? 'Healthy' : 'Degraded'}
                    </StatusBadge>,
                  ],
                  ['Running for', formatDuration(health.uptimeSeconds)],
                  [
                    'Database',
                    <Connection key="database" service={health.database} />,
                  ],
                  [
                    'Redis cache',
                    <Connection key="redis" service={health.redis} />,
                  ],
                ]}
              />
              {!health.redis.connected && (
                <p className="mt-4 text-sm text-muted-foreground">
                  The app keeps working without Redis, only slower.
                </p>
              )}
            </Section>
            <Section title="Process">
              <Details
                items={[
                  ['Node.js', health.nodeVersion],
                  ['Memory (total)', formatBytes(health.memory.rssBytes)],
                  [
                    'Heap',
                    `${formatBytes(health.memory.heapUsedBytes)} of ${formatBytes(health.memory.heapTotalBytes)}`,
                  ],
                ]}
              />
            </Section>
            <Section title="Cache since the server started">
              <Details
                items={[
                  [
                    'Hit rate',
                    health.cache.hits + health.cache.misses > 0
                      ? formatPercent(health.cache.hitRatio)
                      : 'No requests yet',
                  ],
                  ['Hits', formatNumber(health.cache.hits)],
                  ['Misses', formatNumber(health.cache.misses)],
                  ['Evictions', formatNumber(health.cache.evictions)],
                  ['Stale reads', formatNumber(health.cache.staleFetches)],
                  [
                    'Background refreshes',
                    formatNumber(health.cache.backgroundRefreshes),
                  ],
                  ['Active locks', formatNumber(health.cache.activeLocks)],
                ]}
              />
            </Section>
          </div>
        )}
      </QueryView>
    </div>
  );
}
