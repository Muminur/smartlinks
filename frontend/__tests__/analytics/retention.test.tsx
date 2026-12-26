/**
 * Every analytics answer says how far back the caller's plan reaches. The
 * interface repeats it plainly, offers no range that would come back shorter,
 * and words figures that have no range as what they are.
 */
import React from 'react';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { InternalAxiosRequestConfig } from 'axios';
import { endOfDay, format, startOfDay, subDays } from 'date-fns';
import { toast } from 'sonner';
import api from '@/lib/axios';
import {
  historyLabel,
  parseRetention,
  usePlanHistoryStore,
  type AnalyticsRetention,
} from '@/lib/analytics-retention';
import { exportAnalytics, getTrending } from '@/lib/api/analytics';
import { usePlanHistory } from '@/hooks/usePlanHistory';
import { useAuthStore } from '@/stores/auth-store';
import DateRangePicker from '@/components/analytics/DateRangePicker';
import ExportDialog from '@/components/analytics/ExportDialog';
import OverviewCards from '@/components/analytics/OverviewCards';
import PerformanceMetrics from '@/components/analytics/PerformanceMetrics';
import TopLinksWidget from '@/components/analytics/TopLinksWidget';
import { HistoryCut, HistoryReach } from '@/components/analytics/HistoryReach';
import { StatsCard } from '@/components/dashboard/widgets/StatsCard';
import DomainAnalyticsPage from '@/app/dashboard/domains/[id]/analytics/page';
import { MousePointerClick } from 'lucide-react';

jest.mock('next/navigation', () => ({
  useParams: () => ({ id: 'd1' }),
  useRouter: () => ({ push: jest.fn() }),
}));

// The page around the range buttons is under test, not the charts
jest.mock('@/components/domains/DomainAnalytics', () => ({ DomainAnalytics: () => null }));
jest.mock('@/hooks/useDomains', () => ({
  ...jest.requireActual('@/hooks/useDomains'),
  useDomain: () => ({
    data: { _id: 'd1', domain: 'go.example.com' },
    isLoading: false,
    error: null,
    refetch: jest.fn(),
  }),
}));

const DAY = 24 * 60 * 60 * 1000;
/** A fixed "now": only the clock is replaced, timers keep running */
const NOW = new Date('2026-12-26T10:00:00.000Z');

/** What the server says for a plan with this many days, as it computes it */
const retention = (days: number, limited = false): AnalyticsRetention => ({
  days,
  earliestDate: new Date(Math.floor(NOW.getTime() / DAY) * DAY - days * DAY).toISOString(),
  limited,
});

const FREE = retention(30);
const ENTERPRISE = retention(730);
const day = (iso: string) => format(new Date(iso), 'MMM d, yyyy');

/** As if an analytics answer to the account in use (here: nobody is signed in) had said so */
const known = (plan: AnalyticsRetention | null) =>
  usePlanHistoryStore.setState({
    history: plan && { days: plan.days, earliestDate: plan.earliestDate },
    userId: null,
  });

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const reply = (data: unknown, extra: object = {}) =>
  ({ data: { success: true, data, ...extra }, headers: {} }) as never;

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => {
  jest.useFakeTimers({
    now: NOW,
    doNotFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'setImmediate',
      'clearImmediate',
      'nextTick',
      'queueMicrotask',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'requestIdleCallback',
      'cancelIdleCallback',
      'performance',
      'hrtime',
    ],
  });
  known(null);
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('what an answer says about the plan', () => {
  const adapter = api.defaults.adapter;
  afterEach(() => {
    api.defaults.adapter = adapter;
  });

  const answerWith = (data: unknown, headers: Record<string, string> = {}) => {
    api.defaults.adapter = async (config: InternalAxiosRequestConfig) => ({
      data,
      status: 200,
      statusText: 'OK',
      headers,
      config,
    });
  };

  it('is remembered from the body of an analytics answer', async () => {
    answerWith({ success: true, data: { deviceTypeBreakdown: [] }, retention: FREE });

    await api.get('/analytics/user/devices');

    expect(usePlanHistoryStore.getState().history).toEqual({
      days: 30,
      earliestDate: FREE.earliestDate,
    });
  });

  it('is remembered from the header of a download, which has no other place for it', async () => {
    answerWith(new Blob(['a,b']), { 'x-analytics-retention': JSON.stringify(retention(90)) });

    await api.get('/analytics/user/export/csv', { responseType: 'blob' });

    expect(usePlanHistoryStore.getState().history?.days).toBe(90);
  });

  it('is left as it was by an answer that says nothing', async () => {
    known(FREE);
    answerWith({ success: true, data: { links: [] } });

    await api.get('/links');

    expect(usePlanHistoryStore.getState().history?.days).toBe(30);
  });

  it('is not taken for the plan of another account that signs in afterwards', async () => {
    answerWith({ success: true, data: {}, retention: ENTERPRISE });
    await api.get('/analytics/user/devices');
    const { result, rerender } = renderHook(() => usePlanHistory());
    expect(result.current?.days).toBe(730);

    act(() => useAuthStore.getState().setUser({ id: 'someone-else', email: 'x@example.com' } as never));
    rerender();

    expect(result.current).toBeNull();
    act(() => useAuthStore.getState().logout());
  });

  it('is read only when it is well formed', () => {
    expect(parseRetention(FREE)).toEqual(FREE);
    expect(parseRetention(JSON.stringify(FREE))).toEqual(FREE);
    expect(parseRetention({ days: 30, earliestDate: 'soon', limited: false })).toBeNull();
    expect(parseRetention('not json')).toBeNull();
    expect(parseRetention(undefined)).toBeNull();
  });

  it('names the period of a figure that has no range of its own', () => {
    expect(historyLabel({ days: 30 })).toBe('last 30 days');
    expect(historyLabel({ days: null })).toBe('within your analytics history');
    expect(historyLabel(null)).toBe('within your analytics history');
  });
});

describe('how far back the plan reaches', () => {
  it('is stated with the first day, and with a way to the plans while a longer history exists', () => {
    known(FREE);
    render(<HistoryReach />);

    expect(
      screen.getByText(
        `Your plan includes 30 days of analytics history, back to ${day(FREE.earliestDate)}.`
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See plans' })).toHaveAttribute(
      'href',
      '/dashboard/subscription?tab=plans'
    );
  });

  it('comes without a hint to upgrade on the plan with the longest history', () => {
    known(ENTERPRISE);
    render(<HistoryReach />);

    expect(screen.getByText(/Your plan includes 730 days of analytics history/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'See plans' })).not.toBeInTheDocument();
  });

  it('is not guessed before an answer has said it', () => {
    const { container } = render(<HistoryReach />);
    expect(container).toBeEmptyDOMElement();
  });

  it('is pointed out when a range starts before it', () => {
    known(FREE);
    const before = new Date(Date.parse(FREE.earliestDate) - 3 * DAY);
    const { rerender } = render(<HistoryCut start={before} />);

    expect(screen.getByRole('status')).toHaveTextContent(
      `Figures begin on ${day(FREE.earliestDate)}: the chosen range starts before the analytics history in your plan.`
    );

    rerender(<HistoryCut start={new Date(FREE.earliestDate)} />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});

describe('date range picker', () => {
  const lastWeek = { start: subDays(NOW, 7), end: NOW, preset: 'last_7_days' as const };
  const dayButton = (date: Date) =>
    screen.getByRole('button', { name: new RegExp(format(date, 'MMMM do, yyyy')) });
  /** The button that opens the picker shows the range in use */
  const trigger = () =>
    screen.getByRole('button', { name: new RegExp(format(NOW, 'MMM dd, yyyy'), 'i') });

  it('says how far back the plan reaches', async () => {
    known(FREE);
    const user = userEvent.setup();
    render(<DateRangePicker value={lastWeek} onChange={() => {}} />);

    await user.click(trigger());

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(
      `Your plan includes 30 days of analytics history, back to ${day(FREE.earliestDate)}.`
    );
    expect(within(dialog).getByRole('link', { name: 'See plans' })).toBeInTheDocument();
  });

  it('offers no day before the first one of the plan, nor a month without such days', async () => {
    known(FREE);
    const user = userEvent.setup();
    render(<DateRangePicker value={lastWeek} onChange={() => {}} />);
    await user.click(trigger());

    const first = startOfDay(new Date(FREE.earliestDate));
    expect(dayButton(first)).toBeEnabled();
    expect(dayButton(subDays(first, 1))).toBeDisabled();
    expect(screen.getByRole('button', { name: /previous month/i })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
  });

  it('never asks for more than the plan has: a range from the first day starts where the history starts', async () => {
    known(FREE);
    const user = userEvent.setup();
    const onChange = jest.fn();
    // The first day of the plan, from its local midnight: up to a day too early
    const start = startOfDay(new Date(FREE.earliestDate));
    render(<DateRangePicker value={{ start, end: NOW, preset: 'custom' }} onChange={onChange} />);

    await user.click(trigger());
    await user.click(screen.getByRole('button', { name: 'Apply' }));

    expect(onChange).toHaveBeenCalledWith({
      start: new Date(FREE.earliestDate),
      end: NOW,
      preset: 'custom',
    });
  });

  it('keeps a preset inside the history of the plan', async () => {
    // A week of history: "Last 30 days" would reach further back than it
    const week = retention(7);
    known(week);
    const user = userEvent.setup();
    const onChange = jest.fn();
    render(<DateRangePicker value={lastWeek} onChange={onChange} />);

    await user.click(trigger());
    await user.click(screen.getByRole('button', { name: 'Last 30 days' }));

    expect(onChange.mock.calls[0]![0].start).toEqual(new Date(week.earliestDate));
  });

  it('includes the whole of the last day that was picked', async () => {
    const user = userEvent.setup();
    const onChange = jest.fn();
    render(<DateRangePicker value={lastWeek} onChange={onChange} />);

    await user.click(trigger());
    await user.click(dayButton(new Date(2026, 11, 22)));
    await user.click(screen.getByRole('button', { name: 'Apply' }));

    expect(onChange).toHaveBeenCalledWith({
      start: lastWeek.start,
      end: endOfDay(new Date(2026, 11, 22)),
      preset: 'custom',
    });
  });

  it('limits nothing while the plan is not known', async () => {
    const user = userEvent.setup();
    render(<DateRangePicker value={lastWeek} onChange={() => {}} />);
    await user.click(trigger());

    expect(dayButton(new Date(2026, 10, 2))).toBeEnabled();
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/analytics history/);
  });
});

describe('analytics of a custom domain', () => {
  const ranges = () =>
    screen.getAllByRole('button', { name: /^Last / }).map((button) => button.textContent);

  it('offers only the ranges that the history of the plan covers, and says how far it reaches', () => {
    known(retention(90));
    render(<DomainAnalyticsPage />);

    expect(ranges()).toEqual(['Last 7 Days', 'Last 30 Days', 'Last 90 Days']);
    expect(screen.getByText(/Your plan includes 90 days of analytics history/)).toBeInTheDocument();
  });

  it('offers every range on the plan with the longest history', () => {
    known(ENTERPRISE);
    render(<DomainAnalyticsPage />);

    expect(ranges()).toEqual([
      'Last 7 Days',
      'Last 30 Days',
      'Last 90 Days',
      'Last 6 Months',
      'Last Year',
    ]);
  });
});

describe('figures without a range', () => {
  it('carry their period on the dashboard, also without a change to report', () => {
    render(
      <StatsCard title="Total Clicks" value={12} changeLabel="last 30 days" icon={MousePointerClick} />
    );

    expect(screen.getByText('last 30 days')).toBeInTheDocument();
  });

  it('are named after the history of the plan on the overview of all links', async () => {
    jest.spyOn(api, 'get').mockImplementation(async () => {
      known(FREE);
      return reply({
        totalClicks: 12,
        uniqueVisitors: 7,
        totalLinks: 3,
        topLinks: [],
        geoDistribution: [],
        deviceStats: [],
        browserStats: [],
      });
    });

    renderWithQuery(<OverviewCards linkId="all" dateRange={{ start: subDays(NOW, 30), end: NOW }} />);

    await waitFor(() => expect(screen.getByText('12')).toBeInTheDocument());
    expect(screen.getAllByText('last 30 days').length).toBeGreaterThan(0);
    expect(screen.queryByText(/all time/i)).not.toBeInTheDocument();
  });

  it('are named after the history of the plan on the performance of one link', async () => {
    known(FREE);
    jest.spyOn(api, 'get').mockResolvedValue(
      reply({
        totalClicks: 5,
        uniqueVisitors: 4,
        engagementRate: 80,
        peakHour: 13,
        hourlyDistribution: [],
        dayOfWeekDistribution: [],
        geographicDiversity: { uniqueCountries: 1, uniqueRegions: 1, uniqueCities: 1 },
      })
    );

    renderWithQuery(
      <PerformanceMetrics linkId="l1" dateRange={{ start: subDays(NOW, 7), end: NOW }} />
    );

    expect(
      await screen.findByText('Figures for this link over the last 30 days, not the selected period.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/all-time/i)).not.toBeInTheDocument();
  });
});

describe('trending links', () => {
  const trending = [
    {
      linkId: 'l1',
      slug: 'abc',
      shortUrl: 'http://localhost:5000/abc',
      title: 'A link',
      currentClicks: 40,
      previousClicks: 0,
      growthRate: 40,
      growthPercentage: 100,
    },
  ];
  const month = { start: subDays(NOW, 30), end: NOW };

  it('reads whether the comparison was cut short by the plan', async () => {
    const get = jest
      .spyOn(api, 'get')
      .mockResolvedValue(reply(trending, { retention: retention(30, true) }));

    await expect(getTrending('month', 10)).resolves.toEqual({
      links: trending,
      isComparisonCut: true,
    });
    expect(get).toHaveBeenCalledWith('/analytics/trending', { params: { period: 'month', limit: 10 } });
  });

  it('says so when growth was measured against less than a full period', async () => {
    known(FREE);
    jest.spyOn(api, 'get').mockResolvedValue(reply(trending, { retention: retention(30, true) }));

    renderWithQuery(<TopLinksWidget dateRange={month} />);

    expect(
      await screen.findByText(
        'Growth is compared with the period before, which the 30 days of analytics history in your plan cover only in part.'
      )
    ).toBeInTheDocument();
  });

  it('says nothing of the kind when the plan covers both periods', async () => {
    known(retention(90));
    jest.spyOn(api, 'get').mockResolvedValue(reply(trending, { retention: retention(90) }));

    renderWithQuery(<TopLinksWidget dateRange={month} />);

    expect(await screen.findByText('abc')).toBeInTheDocument();
    expect(screen.queryByText(/Growth is compared/)).not.toBeInTheDocument();
  });
});

describe('exporting clicks', () => {
  const range = { start: new Date(Date.parse(FREE.earliestDate) - 10 * DAY), end: NOW };

  beforeEach(() => {
    window.URL.createObjectURL = jest.fn(() => 'blob:x');
    window.URL.revokeObjectURL = jest.fn();
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });

  /** What the analytics page passes when all links are selected */
  const exportAll = (format: 'csv' | 'json', period: { start: Date; end: Date }) =>
    exportAnalytics('all', format, period);

  const download = (plan: AnalyticsRetention) =>
    jest.spyOn(api, 'get').mockResolvedValue({
      data: new Blob(['x']),
      headers: { 'x-analytics-retention': JSON.stringify(plan) },
    } as never);

  it('reads from the download what the plan left out', async () => {
    download(retention(30, true));

    const result = await exportAnalytics('all', 'csv', range);

    expect(result.retention).toEqual(retention(30, true));
  });

  it('tells the user when the file starts later than the range that was asked for', async () => {
    known(FREE);
    download(retention(30, true));
    const warning = jest.spyOn(toast, 'warning').mockImplementation(() => '');
    const user = userEvent.setup();
    render(<ExportDialog open onClose={() => {}} dateRange={range} download={exportAll} />);

    // Before the export, next to the range it names
    expect(screen.getByRole('status')).toHaveTextContent(
      `Figures begin on ${day(FREE.earliestDate)}`
    );

    await user.click(screen.getByRole('button', { name: 'Export' }));

    await waitFor(() => expect(warning).toHaveBeenCalled());
    expect(warning.mock.calls[0]![0]).toBe(
      `Export downloaded. It starts on ${day(FREE.earliestDate)}: your plan includes 30 days of analytics history.`
    );
  });

  it('reports a complete export as before', async () => {
    download(retention(30));
    const success = jest.spyOn(toast, 'success').mockImplementation(() => '');
    const user = userEvent.setup();
    render(
      <ExportDialog open onClose={() => {}} dateRange={{ start: subDays(NOW, 7), end: NOW }} download={exportAll} />
    );

    await user.click(screen.getByRole('button', { name: 'Export' }));

    await waitFor(() => expect(success).toHaveBeenCalledWith('Export downloaded'));
  });
});
