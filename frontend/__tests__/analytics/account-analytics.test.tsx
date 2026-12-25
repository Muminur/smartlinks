import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import api from '@/lib/axios';
import { exportAnalytics, fillDistributions, getClicks } from '@/lib/api/analytics';
import { exportNotice } from '@/lib/download';
import ClicksChart from '@/components/analytics/ClicksChart';

const range = { start: new Date('2026-01-01T00:00:00Z'), end: new Date('2026-03-01T00:00:00Z') };

const timeline = [
  { period: '2026-02-27 22:00', clicks: 0, uniqueVisitors: 0 },
  { period: '2026-02-27 23:00', clicks: 3, uniqueVisitors: 2 },
];

const reply = (data: unknown, headers = {}) => ({ data, headers }) as never;

describe('account analytics', () => {
  afterEach(() => jest.restoreAllMocks());

  it('reads the all-links timeline, keeping empty buckets and clamping the range', async () => {
    const get = jest.spyOn(api, 'get').mockResolvedValue(reply({ data: { timeline } }));

    const points = await getClicks('all', 'hour', range);

    expect(get).toHaveBeenCalledWith('/analytics/user/timeline', {
      params: {
        period: 'hour',
        startDate: '2026-02-22T00:00:00.000Z',
        endDate: '2026-03-01T00:00:00.000Z',
      },
    });
    expect(points).toEqual([
      { timestamp: '2026-02-27T22:00:00.000Z', clicks: 0, uniqueVisitors: 0 },
      { timestamp: '2026-02-27T23:00:00.000Z', clicks: 3, uniqueVisitors: 2 },
    ]);
  });

  it('fills in the hours and weekdays the server leaves out', () => {
    const { byHour, byDay } = fillDistributions({
      hourlyDistribution: [{ hour: 13, clicks: 4 }],
      dayOfWeekDistribution: [{ day: 'Tuesday', clicks: 4 }],
    });

    expect(byHour).toHaveLength(24);
    expect(byHour[0]).toEqual({ hour: '0:00', clicks: 0 });
    expect(byHour[13]).toEqual({ hour: '13:00', clicks: 4 });
    expect(byDay.map((d) => d.clicks)).toEqual([0, 0, 4, 0, 0, 0, 0]);
  });

  it('reports a truncated export', async () => {
    window.URL.createObjectURL = jest.fn(() => 'blob:x');
    window.URL.revokeObjectURL = jest.fn();
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const get = jest.spyOn(api, 'get').mockResolvedValue(
      reply(new Blob(['x']), {
        'x-export-truncated': 'true',
        'x-total-count': '60000',
        'x-export-limit': '50000',
      })
    );

    const notice = exportNotice(await exportAnalytics('all', 'csv', range), 'clicks');

    expect(get.mock.calls[0]?.[0]).toBe('/analytics/user/export/csv');
    expect(notice.complete).toBe(false);
    expect(notice.message).toContain('50,000 of 60,000 clicks');
  });

  it('shows the server message carried in a failed download', async () => {
    api.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
      const body = { success: false, error: { code: 'TIMEOUT', message: 'Use a shorter range' } };
      throw new AxiosError('failed', 'ERR_BAD_RESPONSE', config, null, {
        data: new Blob([JSON.stringify(body)]),
        status: 503,
        statusText: '',
        headers: {},
        config,
      });
    };

    await expect(exportAnalytics('all', 'csv', range)).rejects.toMatchObject({
      status: 503,
      message: 'Use a shorter range',
    });
  });

  it('charts all links, and shows why it could not', async () => {
    global.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    const get = jest
      .spyOn(api, 'get')
      .mockRejectedValue({ status: 503, message: 'Try a shorter date range' });

    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ClicksChart linkId="all" dateRange={range} />
      </QueryClientProvider>
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('Try a shorter date range');
    await waitFor(() => expect(get.mock.calls[0]?.[0]).toBe('/analytics/user/timeline'));
  });
});
