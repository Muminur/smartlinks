/**
 * The figures at the top of the dashboard: what is counted is clicks and the
 * visitors they came from, so no figure is presented as a rate of clicks.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import api from '@/lib/axios';
import DashboardPage from '@/app/dashboard/page';

jest.mock('@/components/dashboard/widgets/RecentLinks', () => ({ RecentLinks: () => null }));
jest.mock('@/components/dashboard/widgets/ClicksChart', () => ({ ClicksChart: () => null }));
jest.mock('@/components/dashboard/widgets/TopPerformingLinks', () => ({
  TopPerformingLinks: () => null,
}));

function open(summary: { totalClicks: number; uniqueVisitors: number }) {
  jest.spyOn(api, 'get').mockImplementation(((url: string) =>
    url === '/analytics/user'
      ? Promise.resolve({
          data: {
            success: true,
            data: { totalLinks: 4, topLinks: [], geoDistribution: [], ...summary },
          },
          headers: {},
        })
      : Promise.reject({ status: 404, message: `Unexpected GET ${url}` })) as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <DashboardPage />
    </QueryClientProvider>
  );
}

/** The figure shown under a title */
const figure = async (title: string) =>
  (await screen.findByText(title)).parentElement!.parentElement!.querySelector('.text-2xl')!
    .textContent;

beforeEach(() => jest.restoreAllMocks());

describe('dashboard figures', () => {
  it('shows how often a visitor clicked instead of a rate of clicks', async () => {
    open({ totalClicks: 30, uniqueVisitors: 12 });

    await screen.findByText('30');
    expect(await figure('Total Clicks')).toBe('30');
    expect(await figure('Unique Visitors')).toBe('12');
    expect(await figure('Clicks per Visitor')).toBe('2.5');
    expect(screen.queryByText(/click rate|click-through|\bCTR\b/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });

  it('has no figure per visitor while there are no visitors', async () => {
    open({ totalClicks: 0, uniqueVisitors: 0 });

    await screen.findAllByText('within your analytics history');
    expect(await figure('Clicks per Visitor')).toBe('—');
  });
});
