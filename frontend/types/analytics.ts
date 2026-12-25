/**
 * Analytics Type Definitions (UI side; API response types are in lib/api/analytics)
 */

export interface DeviceData {
  device: string;
  clicks: number;
  percentage: number;
}

export interface BrowserData {
  browser: string;
  clicks: number;
  percentage: number;
}

export interface OSData {
  os: string;
  clicks: number;
  percentage: number;
}

export interface HourlyData {
  hour: number;
  day: number;
  clicks: number;
}

export interface RealtimeClick {
  id: string;
  timestamp: string;
  country: string;
  countryCode: string;
  city: string;
  device: string;
  browser: string;
  os: string;
  referrer: string;
}

export interface DateRange {
  start: Date;
  end: Date;
  preset?: 'today' | 'yesterday' | 'last_7_days' | 'last_30_days' | 'this_month' | 'custom';
}

export type TimeGranularity = 'hourly' | 'daily' | 'weekly' | 'monthly';
