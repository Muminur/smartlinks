import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import api from '@/lib/axios';
import { getGeographicAnalytics } from '@/lib/api/analytics';
import GeographicView from '@/components/analytics/GeographicView';
import AnalyticsPage from '@/app/dashboard/analytics/page';

const range = { start: new Date('2026-01-01T00:00:00Z'), end: new Date('2026-03-01T00:00:00Z') };

const country = (
  code: string,
  clicks: number,
  percentage: number,
  latitude: number | null = null,
  longitude: number | null = null
) => ({ country: code, countryCode: code, coordinates: { latitude, longitude }, clicks, percentage });

/** 200 clicks: 194 with a country, 6 without */
const geography = {
  totalClicks: 200,
  clicksByCountry: [
    country('US', 120, 60, 37.75, -97.82),
    country('BD', 50, 25, 23.7, 90.4),
    // Kenya has no hand-placed spot on the map; Fiji has no coordinates either
    country('KE', 20, 10, -1.28, 36.82),
    country('FJ', 4, 2),
  ],
  clicksByRegion: [
    { country: 'US', region: 'CA', clicks: 80, percentage: 40 },
    { country: 'BD', region: 'C', clicks: 50, percentage: 25 },
  ],
  clicksByCity: [
    { country: 'US', region: 'CA', city: 'San Francisco', clicks: 60, percentage: 30 },
    { country: 'BD', region: 'C', city: 'Dhaka', clicks: 50, percentage: 25 },
  ],
};

const nothing = { totalClicks: 0, clicksByCountry: [], clicksByRegion: [], clicksByCity: [] };

const reply = (data: unknown) => ({ data: { success: true, data } }) as never;

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

/** The text of every body row of a table, cell by cell */
const rowsOf = (table: HTMLElement) =>
  within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => Array.from(row.children, (cell) => cell.textContent));

beforeAll(() => {
  // Radix measures its controls; jsdom has no ResizeObserver
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(() => jest.restoreAllMocks());

describe('geographic analytics request', () => {
  it('asks for all links or for one, within the range', async () => {
    const get = jest.spyOn(api, 'get').mockResolvedValue(reply(geography));
    const params = {
      startDate: '2026-01-01T00:00:00.000Z',
      endDate: '2026-03-01T00:00:00.000Z',
    };

    await expect(getGeographicAnalytics('all', range)).resolves.toEqual(geography);
    expect(get).toHaveBeenLastCalledWith('/analytics/user/geographic', { params });

    await getGeographicAnalytics('abc123', range);
    expect(get).toHaveBeenLastCalledWith('/analytics/link/abc123/geographic', { params });
  });
});

describe('geographic view', () => {
  it('lists every country by name with its clicks and share', async () => {
    jest.spyOn(api, 'get').mockResolvedValue(reply(geography));
    renderWithQuery(<GeographicView linkId="all" dateRange={range} />);

    const table = await screen.findByRole('table', { name: 'Clicks by country' });
    expect(rowsOf(table)).toEqual([
      ['United States', '120', '60.0%'],
      ['Bangladesh', '50', '25.0%'],
      ['Kenya', '20', '10.0%'],
      ['Fiji', '4', '2.0%'],
    ]);
    expect(screen.getByText('200 clicks from 4 countries on all of your links')).toBeVisible();
    expect(screen.getByText('6 clicks (3.0%) have no known location.')).toBeVisible();
  });

  it('draws the countries it can place and names the ones it cannot', async () => {
    jest.spyOn(api, 'get').mockResolvedValue(reply(geography));
    renderWithQuery(<GeographicView linkId="all" dateRange={range} />);

    const map = await screen.findByRole('img', { name: 'Map of clicks by country' });
    // Each marker carries its figures as a title
    expect(Array.from(map.querySelectorAll('title'), (title) => title.textContent)).toEqual([
      'United States: 120 clicks (60.0%)',
      'Bangladesh: 50 clicks (25.0%)',
      'Kenya: 20 clicks (10.0%)',
    ]);
    expect(screen.getByText('Not drawn on the map: Fiji.')).toBeVisible();
  });

  it('lists the top regions and cities with their country', async () => {
    jest.spyOn(api, 'get').mockResolvedValue(reply(geography));
    renderWithQuery(<GeographicView linkId="all" dateRange={range} />);

    expect(rowsOf(await screen.findByRole('table', { name: 'Top regions' }))).toEqual([
      ['CAUnited States', '80', '40.0%'],
      ['CBangladesh', '50', '25.0%'],
    ]);
    expect(rowsOf(screen.getByRole('table', { name: 'Top cities' }))).toEqual([
      ['San FranciscoCA, United States', '60', '30.0%'],
      ['DhakaC, Bangladesh', '50', '25.0%'],
    ]);
  });

  it('shows ten countries until asked for all of them', async () => {
    const codes = ['US', 'BD', 'KE', 'FJ', 'DE', 'FR', 'IN', 'JP', 'BR', 'CA', 'AU', 'NG'];
    jest.spyOn(api, 'get').mockResolvedValue(
      reply({
        ...geography,
        totalClicks: 1200,
        clicksByCountry: codes.map((code, index) => country(code, 100 - index, 8)),
      })
    );
    const user = userEvent.setup();
    renderWithQuery(<GeographicView linkId="all" dateRange={range} />);

    const table = await screen.findByRole('table', { name: 'Clicks by country' });
    expect(rowsOf(table)).toHaveLength(10);

    const more = screen.getByRole('button', { name: 'Show all 12 countries' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await user.click(more);

    expect(rowsOf(table)).toHaveLength(12);
    expect(screen.getByRole('button', { name: 'Show the top 10 only' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
  });

  it('says so while it is loading', () => {
    jest.spyOn(api, 'get').mockReturnValue(new Promise(() => {}));
    renderWithQuery(<GeographicView linkId="all" dateRange={range} />);

    expect(screen.getByRole('status', { name: 'Loading clicks by country' })).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('says when there are no clicks in the period', async () => {
    jest.spyOn(api, 'get').mockResolvedValue(reply(nothing));
    renderWithQuery(<GeographicView linkId="abc123" dateRange={range} />);

    expect(await screen.findByText('No clicks in this period')).toBeVisible();
    expect(screen.getByText(/Countries appear here once this link is clicked/)).toBeVisible();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('says when no click could be located', async () => {
    jest.spyOn(api, 'get').mockResolvedValue(reply({ ...nothing, totalClicks: 3 }));
    renderWithQuery(<GeographicView linkId="all" dateRange={range} />);

    expect(await screen.findByText('No known locations')).toBeVisible();
    expect(screen.getByText(/None of the 3 clicks in this period could be located/)).toBeVisible();
  });

  it('shows why it failed and loads again on request', async () => {
    const get = jest.spyOn(api, 'get').mockRejectedValueOnce({
      status: 503,
      url: '/analytics/user/geographic',
      message: 'This took too long.',
    });
    const user = userEvent.setup();
    renderWithQuery(<GeographicView linkId="all" dateRange={range} />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This took too long. Choose a shorter date range and try again.'
    );

    get.mockResolvedValue(reply(geography));
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByRole('table', { name: 'Clicks by country' })).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('answers the server refuses', () => {
  it('points to a single link when the account has too many links to analyse together', async () => {
    jest.spyOn(api, 'get').mockRejectedValue({
      status: 422,
      url: '/analytics/user/geographic',
      message: 'Too many links to analyse together',
    });
    renderWithQuery(<GeographicView linkId="all" dateRange={range} />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many links to analyse together. Choose a single link above to see its countries.'
    );
  });

  it('spells out the wait when the analytics limit is reached', async () => {
    jest.spyOn(api, 'get').mockRejectedValue({
      status: 429,
      code: 'ANALYTICS_LIMIT_EXCEEDED',
      retryAfterSeconds: 45,
      url: '/analytics/user/geographic',
      message: 'Too many analytics requests',
    });
    renderWithQuery(<GeographicView linkId="all" dateRange={range} />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many attempts. Please wait 45 seconds, then try again.'
    );
  });
});

describe('analytics page', () => {
  it('shows clicks by country for the whole account on the Geographic tab', async () => {
    // Everything but the geographic request stays loading: only that tab is under test
    const get = jest
      .spyOn(api, 'get')
      .mockImplementation((url: string) =>
        url === '/analytics/user/geographic'
          ? Promise.resolve(reply(geography))
          : new Promise(() => {})
      );
    const user = userEvent.setup();
    renderWithQuery(<AnalyticsPage />);

    await user.click(screen.getByRole('tab', { name: 'Geographic' }));

    const table = await screen.findByRole('table', { name: 'Clicks by country' }, { timeout: 5000 });
    expect(within(table).getByRole('rowheader', { name: 'United States' })).toBeVisible();
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/analytics/user/geographic', expect.anything())
    );
    expect(screen.queryByText(/will be added in future update/i)).not.toBeInTheDocument();
  });
});
