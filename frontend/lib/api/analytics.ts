import api from '../axios';
import { downloadFile, type DownloadResult } from '../download';
import type { ApiResponse } from '@/types';

/**
 * Analytics API Client
 */

export interface AnalyticsRange {
  start: Date;
  end: Date;
}

export const rangeParams = ({ start, end }: AnalyticsRange) => ({
  startDate: start.toISOString(),
  endDate: end.toISOString(),
});

/** Longest range the backend accepts per period, in days */
const MAX_DAYS = { hour: 7, day: 365, week: 730, month: 1825 } as const;
/** Longest range for the other analytics endpoints */
const MAX_RANGE_DAYS = 730;

export type TimelinePeriod = keyof typeof MAX_DAYS;

/** Shortens a range that is too long for the endpoint, keeping the recent end */
function clampRange({ start, end }: AnalyticsRange, days: number): AnalyticsRange {
  const earliest = end.getTime() - days * 24 * 60 * 60 * 1000;
  return { start: new Date(Math.max(start.getTime(), earliest)), end };
}

/** What to tell the user when a chosen range is longer than the server allows */
export function rangeNotice({ start, end }: AnalyticsRange): string | null {
  const days = (end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000);
  if (days > MAX_RANGE_DAYS) {
    return 'Range shortened: only its last 2 years are shown (daily and hourly charts show less).';
  }
  if (days > MAX_DAYS.day) return 'Range shortened for daily charts: they show its last 365 days.';
  return null;
}

/** `linkId` "all" means every link the user owns */
const analyticsPath = (linkId: string, resource: string) =>
  linkId === 'all' ? `/analytics/user/${resource}` : `/analytics/link/${linkId}/${resource}`;

/** Turns a bucket label (UTC) such as "2025-03-01 14:00" or "2025-W09" into a date */
export function periodToDate(period: string): Date {
  const week = /^(\d{4})-W(\d{2})$/.exec(period);
  if (week) {
    // %U: week 1 starts on the first Sunday of the year
    const year = Number(week[1]);
    const firstSunday = 1 + ((7 - new Date(year, 0, 1).getDay()) % 7);
    return new Date(year, 0, firstSunday + (Number(week[2]) - 1) * 7);
  }
  if (period.includes(' ')) return new Date(`${period.replace(' ', 'T')}:00Z`);
  // Date-only buckets are kept on their own calendar day
  return new Date(`${period.length === 7 ? `${period}-01` : period}T00:00:00`);
}

/** Clicks per bucket, for one link or all of them */
export async function getClicks(
  linkId: string,
  period: TimelinePeriod,
  range: AnalyticsRange
): Promise<Array<{ timestamp: string; clicks: number; uniqueVisitors: number }>> {
  const response = await api.get<
    ApiResponse<{ timeline: Array<{ period: string; clicks: number; uniqueVisitors?: number }> }>
  >(analyticsPath(linkId, 'timeline'), {
    params: { period, ...rangeParams(clampRange(range, MAX_DAYS[period])) },
  });

  return response.data.data!.timeline.map((point) => ({
    timestamp: periodToDate(point.period).toISOString(),
    clicks: point.clicks,
    uniqueVisitors: point.uniqueVisitors ?? 0,
  }));
}

export interface LinkSummary {
  totalClicks: number;
  uniqueVisitors: number;
  topCountries: Array<{ country: string; clicks: number }>;
  topDevices: Array<{ device: string; clicks: number }>;
  topBrowsers: Array<{ browser: string; clicks: number }>;
  topReferrers: Array<{ referrer: string; clicks: number }>;
}

export async function getLinkSummary(linkId: string, range: AnalyticsRange): Promise<LinkSummary> {
  const response = await api.get<ApiResponse<LinkSummary>>(`/analytics/link/${linkId}/summary`, {
    params: rangeParams(clampRange(range, MAX_RANGE_DAYS)),
  });
  return response.data.data!;
}

export interface Breakdown {
  clicks: number;
  percentage: number;
}

export interface DeviceAnalytics {
  deviceTypeBreakdown: Array<Breakdown & { deviceType: string }>;
  browserDistribution: Array<Breakdown & { browser: string }>;
  osDistribution: Array<Breakdown & { os: string }>;
}

async function getForRange<T>(
  linkId: string,
  resource: string,
  range: AnalyticsRange
): Promise<T> {
  const response = await api.get<ApiResponse<T>>(analyticsPath(linkId, resource), {
    params: rangeParams(clampRange(range, MAX_RANGE_DAYS)),
  });
  return response.data.data!;
}

export const getDeviceAnalytics = (linkId: string, range: AnalyticsRange) =>
  getForRange<DeviceAnalytics>(linkId, 'devices', range);

export interface ReferrerAnalytics {
  totalClicks: number;
  topReferrers: Array<Breakdown & { domain: string | null; type: string }>;
  referrerTypeBreakdown: Array<Breakdown & { type: string }>;
}

export const getReferrerAnalytics = (linkId: string, range: AnalyticsRange) =>
  getForRange<ReferrerAnalytics>(linkId, 'referrers', range);

/** Hours are UTC. */
export interface LinkPerformance {
  totalClicks: number;
  uniqueVisitors: number;
  engagementRate: number;
  peakHour: number | null;
  hourlyDistribution: Array<{ hour: number; clicks: number }>;
  dayOfWeekDistribution: Array<{ day: string; clicks: number }>;
  geographicDiversity: { uniqueCountries: number; uniqueRegions: number; uniqueCities: number };
}

/** For a single link the figures are all-time: that endpoint takes no date range */
export async function getPerformance(
  linkId: string,
  range: AnalyticsRange
): Promise<LinkPerformance> {
  if (linkId === 'all') return getForRange<LinkPerformance>(linkId, 'performance', range);
  const response = await api.get<ApiResponse<LinkPerformance>>(
    analyticsPath(linkId, 'performance')
  );
  return response.data.data!;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** The server leaves out hours and weekdays without clicks; charts need them all */
export function fillDistributions(
  performance: Pick<LinkPerformance, 'hourlyDistribution' | 'dayOfWeekDistribution'>
) {
  const hours = new Map(performance.hourlyDistribution.map((row) => [row.hour, row.clicks]));
  const days = new Map(performance.dayOfWeekDistribution.map((row) => [row.day, row.clicks]));
  return {
    byHour: Array.from({ length: 24 }, (_, hour) => ({
      hour: `${hour}:00`,
      clicks: hours.get(hour) ?? 0,
    })),
    byDay: WEEKDAYS.map((day) => ({ day, clicks: days.get(day) ?? 0 })),
  };
}

export interface ComparedLink {
  linkId: string;
  clicks: number;
  uniqueVisitors: number;
  uniqueCountries: number;
  topCountries: Array<{ country: string; clicks: number }>;
}

/** Links without clicks in the range are left out of the response */
export async function compareLinks(
  linkIds: string[],
  range: AnalyticsRange
): Promise<ComparedLink[]> {
  const response = await api.get<ApiResponse<{ comparison: ComparedLink[] }>>(
    '/analytics/compare',
    { params: { linkIds: linkIds.join(','), ...rangeParams(clampRange(range, MAX_RANGE_DAYS)) } }
  );
  return response.data.data!.comparison;
}

/** Clicks as a CSV or JSON file, for one link or all of them */
export function exportAnalytics(
  linkId: string,
  format: 'csv' | 'json',
  range: AnalyticsRange
): Promise<DownloadResult> {
  const day = (date: Date) => date.toISOString().slice(0, 10);
  return downloadFile(
    analyticsPath(linkId, `export/${format}`),
    rangeParams(clampRange(range, MAX_RANGE_DAYS)),
    `analytics-${linkId}-${day(range.start)}-to-${day(range.end)}.${format}`
  );
}

/**
 * User Analytics Summary Response
 */
export interface UserAnalyticsResponse {
  totalClicks: number;
  uniqueVisitors: number;
  totalLinks: number;
  topLinks: Array<{
    linkId: string;
    slug: string;
    shortUrl: string;
    title: string;
    clicks: number;
  }>;
  geoDistribution: Array<{
    country: string;
    clicks: number;
    percentage: number;
  }>;
  deviceStats: Array<{
    deviceType: string;
    clicks: number;
    percentage: number;
  }>;
  browserStats: Array<{
    browser: string;
    clicks: number;
    percentage: number;
  }>;
}

/**
 * Trending Link Response
 */
export interface TrendingLink {
  linkId: string;
  slug: string;
  shortUrl: string;
  title: string;
  currentClicks: number;
  previousClicks: number;
  growthRate: number;
  growthPercentage: number;
}

/**
 * Get user analytics summary (for dashboard overview)
 */
export async function getUserAnalytics(): Promise<UserAnalyticsResponse> {
  const response = await api.get<ApiResponse<UserAnalyticsResponse>>('/analytics/user');
  if (!response.data.data) {
    throw new Error('No analytics data returned from server');
  }
  return response.data.data;
}

/**
 * Get trending links for the user
 */
export async function getTrendingLinks(
  period: 'day' | 'week' | 'month' = 'week',
  limit: number = 5
): Promise<TrendingLink[]> {
  const response = await api.get<ApiResponse<TrendingLink[]>>('/analytics/trending', {
    params: { period, limit },
  });
  return response.data.data ?? [];
}
