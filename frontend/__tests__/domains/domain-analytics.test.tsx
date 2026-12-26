/**
 * Analytics of a custom domain: where its visitors come from, and the download
 * of its clicks with what the file leaves out.
 */
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';
import api from '@/lib/axios';
import DomainAnalyticsPage from '@/app/dashboard/domains/[id]/analytics/page';
import { usePlanHistoryStore } from '@/lib/analytics-retention';

jest.mock('next/navigation', () => ({
  useParams: () => ({ id: 'd1' }),
  useRouter: () => ({ push: jest.fn() }),
}));

const EXPORT = /^\/domains\/d1\/analytics\/export\/(csv|json)$/;

const analytics = (overrides: Record<string, unknown> = {}) => ({
  totalClicks: 30,
  uniqueVisitors: 12,
  topLinks: [{ linkId: 'l1', clicks: 30, slug: 'abc' }],
  clickTrend: [],
  referrers: [
    { source: 'Direct', count: 14 },
    { source: 'news.example.org', count: 9 },
    { source: 't.co', count: 4 },
    { source: 'a.example', count: 1 },
    { source: 'b.example', count: 1 },
    { source: 'c.example', count: 1 },
  ],
  countries: [
    { country: 'DE', count: 20 },
    { country: 'Unknown', count: 10 },
  ],
  ...overrides,
});

/** Answers the page's reads; a download is answered by `file` */
function serve(data = analytics(), file: () => Promise<unknown> = () => Promise.reject(new Error('no file'))) {
  return jest.spyOn(api, 'get').mockImplementation(((url: string) => {
    if (url === '/domains/d1') {
      return Promise.resolve({
        data: {
          success: true,
          data: { domain: { _id: 'd1', domain: 'go.example.com', isVerified: true, isActive: true, createdAt: '2026-12-01T00:00:00.000Z' } },
        },
        headers: {},
      });
    }
    if (url === '/domains/d1/analytics') {
      return Promise.resolve({ data: { success: true, data }, headers: {} });
    }
    if (EXPORT.test(url)) return file();
    return Promise.reject({ status: 404, message: `Unexpected GET ${url}` });
  }) as never);
}

const file = (headers: Record<string, string> = {}) => () =>
  Promise.resolve({ data: new Blob(['a,b']), headers });

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <DomainAnalyticsPage />
    </QueryClientProvider>
  );
  return userEvent.setup();
}

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.URL.createObjectURL = jest.fn(() => 'blob:x');
  window.URL.revokeObjectURL = jest.fn();
});

beforeEach(() => {
  jest.restoreAllMocks();
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  usePlanHistoryStore.setState({ history: null, userId: null });
});

describe('figures above the charts', () => {
  /** The card that carries a label */
  const card = async (label: string) =>
    (await screen.findByText(label)).closest('[data-testid="stat"]') as HTMLElement;

  it('shows how often a visitor clicked, and claims no click-through rate', async () => {
    serve();
    open();

    expect(await card('Total Clicks')).toHaveTextContent('30');
    expect(await card('Unique Visitors')).toHaveTextContent('12');
    const perVisitor = await card('Clicks per visitor');
    expect(perVisitor).toHaveTextContent('2.5');
    expect(perVisitor).toHaveTextContent('Total clicks divided by unique visitors');
    expect(screen.queryByText(/\bCTR\b|click-through|%/i)).not.toBeInTheDocument();
  });

  it('has no figure per visitor while there are no visitors', async () => {
    serve(analytics({ totalClicks: 0, uniqueVisitors: 0, topLinks: [] }));
    open();

    expect(await card('Clicks per visitor')).toHaveTextContent('—');
  });
});

describe('traffic sources', () => {
  it('lists where visitors came from and their countries, with counts', async () => {
    serve();
    const user = open();

    await user.click(await screen.findByRole('tab', { name: 'Traffic Sources' }));

    const referrers = screen.getByRole('list', { name: 'Top Referrers' });
    expect(within(referrers).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Direct14',
      'news.example.org9',
      't.co4',
      'a.example1',
      'b.example1',
      'c.example1',
    ]);
    const countries = screen.getByRole('list', { name: 'Top Countries' });
    expect(within(countries).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Germany20',
      'Unknown10',
    ]);
    expect(screen.queryByText(/not available/i)).not.toBeInTheDocument();
  });

  it('says that there were no visits when the period has none', async () => {
    serve(analytics({ totalClicks: 0, uniqueVisitors: 0, topLinks: [], referrers: [], countries: [] }));
    const user = open();

    await user.click(await screen.findByRole('tab', { name: 'Traffic Sources' }));

    expect(screen.getByText('No visits in this period')).toBeInTheDocument();
    expect(screen.queryByText(/not available/i)).not.toBeInTheDocument();
  });
});

describe('export', () => {
  async function exportAs(user: ReturnType<typeof userEvent.setup>, format?: 'JSON') {
    await user.click(await screen.findByRole('button', { name: 'Export' }));
    const dialog = await screen.findByRole('dialog', { name: 'Export Analytics' });
    if (format) await user.click(within(dialog).getByRole('radio', { name: format }));
    await user.click(within(dialog).getByRole('button', { name: 'Export' }));
  }

  it('downloads the clicks of the chosen period as CSV', async () => {
    const get = serve(analytics(), file());
    const success = jest.spyOn(toast, 'success').mockImplementation(() => '');
    const user = open();

    await exportAs(user);

    await waitFor(() => expect(success).toHaveBeenCalledWith('Export downloaded'));
    const [url, config] = get.mock.calls.find(([path]) => EXPORT.test(path))!;
    expect(url).toBe('/domains/d1/analytics/export/csv');
    expect(config).toMatchObject({ responseType: 'blob' });
    const { startDate, endDate } = (config as { params: Record<string, string> }).params;
    const days = (Date.parse(endDate!) - Date.parse(startDate!)) / (24 * 60 * 60 * 1000);
    expect(Math.round(days)).toBe(30);
    expect(screen.queryByText(/coming soon/i)).not.toBeInTheDocument();
  });

  it('downloads JSON when that format is chosen', async () => {
    const get = serve(analytics(), file());
    jest.spyOn(toast, 'success').mockImplementation(() => '');
    const user = open();

    await exportAs(user, 'JSON');

    await waitFor(() =>
      expect(get.mock.calls.some(([path]) => path === '/domains/d1/analytics/export/json')).toBe(true)
    );
  });

  it('says so when the file holds only the newest clicks', async () => {
    serve(
      analytics(),
      file({ 'x-export-truncated': 'true', 'x-total-count': '120000', 'x-export-limit': '50000' })
    );
    const warning = jest.spyOn(toast, 'warning').mockImplementation(() => '');
    const user = open();

    await exportAs(user);

    await waitFor(() => expect(warning).toHaveBeenCalled());
    expect(warning.mock.calls[0]![0]).toBe(
      'Export is incomplete: it holds only 50,000 of 120,000 clicks (the newest ones).'
    );
  });

  it('says so when the file starts later than the period, because of the plan', async () => {
    const plan = { days: 30, earliestDate: '2026-11-26T00:00:00.000Z', limited: true };
    serve(analytics(), file({ 'x-analytics-retention': JSON.stringify(plan) }));
    const warning = jest.spyOn(toast, 'warning').mockImplementation(() => '');
    const user = open();

    await exportAs(user);

    await waitFor(() => expect(warning).toHaveBeenCalled());
    expect(warning.mock.calls[0]![0]).toMatch(
      /^Export downloaded\. It starts on Nov 26, 2026: your plan includes 30 days of analytics history\.$/
    );
  });

  it('reports a refused download with the time to wait', async () => {
    serve(analytics(), () =>
      Promise.reject({ status: 429, code: 'ANALYTICS_LIMIT_EXCEEDED', message: 'Too many exports', retryAfterSeconds: 120 })
    );
    const error = jest.spyOn(toast, 'error').mockImplementation(() => '');
    const user = open();

    await exportAs(user);

    await waitFor(() =>
      expect(error).toHaveBeenCalledWith('Too many attempts. Please wait 2 minutes, then try again.')
    );
  });
});
