import { PipelineStage, Types } from 'mongoose';
import Analytics, { IAnalyticsDocument } from '../models/analytics.model';
import Link from '../models/link.model';
import { AppError } from '../utils/errorHandler';
import { FormattedAnalytics, MAX_EXPORT_EVENTS, formatAnalyticsForExport } from '../utils/exportUtils';

/**
 * User Analytics Service - analytics over all of a user's links together.
 * Responses have the same shape as their per-link counterparts in
 * analytics.service.ts. All times are UTC.
 */

export type TimelinePeriod = 'hour' | 'day' | 'week' | 'month';

export interface DateRange {
  startDate: Date;
  endDate: Date;
}

interface Count {
  clicks: number;
}

type Share<T> = T & Count & { percentage: number };

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const QUERY_TIMEOUT_MS = 15000;
const MAX_LINKS = 200000;
/** Upper bound for lists that are not already a top 10 or top 20 */
const MAX_BUCKETS = 250;

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * Turn MongoDB's time limit error into one the client can act on
 */
const withTimeLimit = async <T>(query: PromiseLike<T>): Promise<T> => {
  try {
    return await query;
  } catch (error) {
    if ((error as { code?: unknown }).code === 50) {
      throw new AppError('This took too long. Please choose a shorter date range.', 503);
    }
    throw error;
  }
};

/**
 * Slugs of the user's links by ID
 */
const getOwnedLinks = async (userId: string): Promise<Map<string, string>> => {
  const links = await withTimeLimit(
    Link.find({ userId: new Types.ObjectId(userId) })
      .select('slug')
      .limit(MAX_LINKS + 1)
      .maxTimeMS(QUERY_TIMEOUT_MS)
      .lean()
  );
  if (links.length > MAX_LINKS) {
    throw new AppError('Too many links to analyse together', 422);
  }
  return new Map(links.map((link) => [String(link._id), link.slug]));
};

/**
 * Clicks count only if they were recorded for this user AND the link is still
 * theirs: links can change hands or be deleted after a click was recorded.
 */
const buildMatch = (
  userId: string,
  linkIds: Iterable<string>,
  { startDate, endDate }: DateRange
): Record<string, unknown> => ({
  userId: new Types.ObjectId(userId),
  timestamp: { $gte: startDate, $lte: endDate },
  linkId: { $in: [...linkIds].map((id) => new Types.ObjectId(id)) },
});

/**
 * Most frequent values of a field, ignoring clicks without one
 */
const top = (
  field: string,
  limit: number,
  extra: Record<string, unknown> = {},
  groupBy: unknown = `$${field}`
): PipelineStage.FacetPipelineStage[] => [
  { $match: { [field]: { $ne: null } } },
  { $group: { _id: groupBy, clicks: { $sum: 1 }, ...extra } as PipelineStage.Group['$group'] },
  { $sort: { clicks: -1, _id: 1 } },
  { $limit: limit },
];

const countDistinct = (field: string): PipelineStage.FacetPipelineStage[] => [
  { $match: { [field]: { $ne: null } } },
  { $group: { _id: `$${field}` } },
  { $count: 'clicks' },
];

/**
 * Compute several breakdowns in a single pass over the user's clicks
 */
const runFacets = async (
  userId: string,
  range: DateRange,
  facets: Record<string, PipelineStage.FacetPipelineStage[]>
): Promise<{ totalClicks: number; get: <T>(name: string) => Array<T & Count> }> => {
  const links = await getOwnedLinks(userId);
  const [result = {}] = await withTimeLimit(
    Analytics.aggregate<Record<string, Count[]>>([
      { $match: buildMatch(userId, links.keys(), range) },
      { $facet: { ...facets, total: [{ $count: 'clicks' }] } },
    ])
      .allowDiskUse(true)
      .option({ maxTimeMS: QUERY_TIMEOUT_MS })
  );

  return {
    totalClicks: result.total?.[0]?.clicks ?? 0,
    get: <T>(name: string) => (result[name] ?? []) as Array<T & Count>,
  };
};

const percentageOf = (clicks: number, total: number): number => (clicks / (total || 1)) * 100;

const roundTo2 = (value: number): number => Math.round(value * 100) / 100;

const withShare = <T, R>(
  rows: Array<T & Count>,
  total: number,
  describe: (row: T & Count) => R
): Array<Share<R>> =>
  rows.map((row) => ({
    ...describe(row),
    clicks: row.clicks,
    percentage: percentageOf(row.clicks, total),
  }));

const pad = (value: number): string => String(value).padStart(2, '0');

/** Bucket formats, identical to those of the per-link timeline */
const BUCKET_FORMATS: Record<TimelinePeriod, string> = {
  hour: '%Y-%m-%d %H:00',
  day: '%Y-%m-%d',
  week: '%Y-W%U',
  month: '%Y-%m',
};

/**
 * The label MongoDB gives a moment under BUCKET_FORMATS
 */
const bucketLabel = (date: Date, period: TimelinePeriod): string => {
  const year = date.getUTCFullYear();
  const month = `${year}-${pad(date.getUTCMonth() + 1)}`;

  switch (period) {
    case 'hour':
      return `${month}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:00`;
    case 'day':
      return `${month}-${pad(date.getUTCDate())}`;
    case 'week': {
      // %U: weeks start on Sunday; the days before the first Sunday are week 00
      const dayOfYear = Math.floor((date.getTime() - Date.UTC(year, 0, 1)) / DAY_MS);
      return `${year}-W${pad(Math.floor((dayOfYear + 7 - date.getUTCDay()) / 7))}`;
    }
    case 'month':
      return month;
  }
};

/**
 * Labels of every bucket that overlaps the range, in order
 */
const listBuckets = ({ startDate, endDate }: DateRange, period: TimelinePeriod): string[] => {
  const step = period === 'hour' ? HOUR_MS : DAY_MS;
  const labels = new Set<string>();
  const first = Math.floor(startDate.getTime() / step) * step;
  for (let time = first; time <= endDate.getTime(); time += step) {
    labels.add(bucketLabel(new Date(time), period));
  }
  return [...labels];
};

interface TimelineBucket {
  period: string;
  clicks: number;
  uniqueVisitors: number;
}

/**
 * Clicks and visitors over time, with empty buckets filled in
 */
export async function getUserTimeline(
  userId: string,
  period: TimelinePeriod,
  range: DateRange
): Promise<TimelineBucket[]> {
  const links = await getOwnedLinks(userId);
  const buckets = await withTimeLimit(
    Analytics.aggregate<TimelineBucket>([
      { $match: buildMatch(userId, links.keys(), range) },
      // One row per visitor and bucket first, so that no list of visitors is built
      {
        $group: {
          _id: {
            period: { $dateToString: { format: BUCKET_FORMATS[period], date: '$timestamp' } },
            ip: '$ip',
          },
          clicks: { $sum: 1 },
        },
      },
      {
        $group: {
          _id: '$_id.period',
          clicks: { $sum: '$clicks' },
          uniqueVisitors: { $sum: 1 },
        },
      },
      { $project: { _id: 0, period: '$_id', clicks: 1, uniqueVisitors: 1 } },
    ])
      .allowDiskUse(true)
      .option({ maxTimeMS: QUERY_TIMEOUT_MS })
  );

  const byLabel = new Map(buckets.map((bucket) => [bucket.period, bucket]));
  return listBuckets(range, period).map(
    (label) => byLabel.get(label) ?? { period: label, clicks: 0, uniqueVisitors: 0 }
  );
}

/**
 * Referrers and UTM campaigns
 */
export async function getUserReferrerStats(userId: string, range: DateRange) {
  const { totalClicks, get } = await runFacets(userId, range, {
    referrers: top('referrer.domain', 20, { type: { $first: '$referrer.type' } }),
    types: top('referrer.type', MAX_BUCKETS),
    campaigns: top('utm.campaign', 20, {}, {
      campaign: '$utm.campaign',
      source: '$utm.source',
      medium: '$utm.medium',
    }),
  });

  return {
    totalClicks,
    topReferrers: withShare(get<{ _id: string; type: string }>('referrers'), totalClicks, (row) => ({
      domain: row._id,
      type: row.type,
    })),
    referrerTypeBreakdown: withShare(get<{ _id: string }>('types'), totalClicks, (row) => ({
      type: row._id,
    })),
    utmCampaigns: withShare(
      get<{ _id: { campaign: string; source?: string | null; medium?: string | null } }>('campaigns'),
      totalClicks,
      ({ _id }) => ({
        campaign: _id.campaign,
        source: _id.source ?? null,
        medium: _id.medium ?? null,
      })
    ),
    dateRange: range,
  };
}

/**
 * Devices, operating systems and browsers
 */
export async function getUserDeviceStats(userId: string, range: DateRange) {
  const { totalClicks, get } = await runFacets(userId, range, {
    types: top('device.type', MAX_BUCKETS),
    brands: top('device.brand', 10),
    models: top('device.model', 10, { brand: { $first: '$device.brand' } }),
    os: top('os.name', MAX_BUCKETS),
    browsers: top('browser.name', MAX_BUCKETS),
  });

  return {
    totalClicks,
    deviceTypeBreakdown: withShare(get<{ _id: string }>('types'), totalClicks, (row) => ({
      deviceType: row._id,
    })),
    topDeviceBrands: withShare(get<{ _id: string }>('brands'), totalClicks, (row) => ({
      brand: row._id,
    })),
    topDeviceModels: withShare(
      get<{ _id: string; brand: string | null }>('models'),
      totalClicks,
      (row) => ({ model: row._id, brand: row.brand })
    ),
    osDistribution: withShare(get<{ _id: string }>('os'), totalClicks, (row) => ({ os: row._id })),
    browserDistribution: withShare(get<{ _id: string }>('browsers'), totalClicks, (row) => ({
      browser: row._id,
    })),
    dateRange: range,
  };
}

/**
 * Countries, regions and cities
 */
export async function getUserGeographicStats(userId: string, range: DateRange) {
  const { totalClicks, get } = await runFacets(userId, range, {
    countries: top('location.country', MAX_BUCKETS, {
      countryCode: { $first: '$location.countryCode' },
      latitude: { $first: '$location.latitude' },
      longitude: { $first: '$location.longitude' },
    }),
    regions: top('location.region', 20, {}, {
      country: '$location.country',
      region: '$location.region',
    }),
    cities: top('location.city', 20, {}, {
      country: '$location.country',
      region: '$location.region',
      city: '$location.city',
    }),
  });

  return {
    totalClicks,
    clicksByCountry: withShare(
      get<{
        _id: string;
        countryCode: string | null;
        latitude: number | null;
        longitude: number | null;
      }>('countries'),
      totalClicks,
      (row) => ({
        country: row._id,
        countryCode: row.countryCode,
        coordinates: { latitude: row.latitude, longitude: row.longitude },
      })
    ),
    clicksByRegion: withShare(
      get<{ _id: { country?: string | null; region: string } }>('regions'),
      totalClicks,
      ({ _id }) => ({ country: _id.country ?? null, region: _id.region })
    ),
    clicksByCity: withShare(
      get<{ _id: { country?: string | null; region?: string | null; city: string } }>('cities'),
      totalClicks,
      ({ _id }) => ({
        country: _id.country ?? null,
        region: _id.region ?? null,
        city: _id.city,
      })
    ),
    dateRange: range,
  };
}

/**
 * Traffic patterns and visitor counts. Unique visitors are distinct hashed IP
 * addresses within the range.
 */
export async function getUserPerformance(userId: string, range: DateRange) {
  const { totalClicks, get } = await runFacets(userId, range, {
    hours: [
      { $group: { _id: { $hour: '$timestamp' }, clicks: { $sum: 1 } } },
      { $sort: { clicks: -1, _id: 1 } },
    ],
    days: [
      { $group: { _id: { $dayOfWeek: '$timestamp' }, clicks: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ],
    visitors: countDistinct('ip'),
    countries: countDistinct('location.country'),
    regions: countDistinct('location.region'),
    cities: countDistinct('location.city'),
  });

  const hours = get<{ _id: number }>('hours');
  const single = (name: string): number => get(name)[0]?.clicks ?? 0;
  const uniqueVisitors = single('visitors');

  return {
    totalClicks,
    uniqueVisitors,
    engagementRate: roundTo2(totalClicks > 0 ? percentageOf(uniqueVisitors, totalClicks) : 0),
    peakHour: hours[0]?._id ?? null,
    hourlyDistribution: hours.map((row) => ({
      hour: row._id,
      clicks: row.clicks,
      percentage: roundTo2(percentageOf(row.clicks, totalClicks)),
    })),
    dayOfWeekDistribution: withShare(get<{ _id: number }>('days'), totalClicks, (row) => ({
      day: DAY_NAMES[row._id - 1],
    })),
    geographicDiversity: {
      uniqueCountries: single('countries'),
      uniqueRegions: single('regions'),
      uniqueCities: single('cities'),
    },
    dateRange: range,
  };
}

/**
 * Individual clicks, newest first, at most `limit` of them
 */
export async function getUserClickExport(
  userId: string,
  range: DateRange,
  limit = MAX_EXPORT_EVENTS
): Promise<{ total: number; rows: AsyncIterable<FormattedAnalytics> }> {
  const links = await getOwnedLinks(userId);
  const match = buildMatch(userId, links.keys(), range);
  const total = await withTimeLimit(
    Analytics.countDocuments(match).maxTimeMS(QUERY_TIMEOUT_MS)
  );

  async function* read(): AsyncGenerator<FormattedAnalytics> {
    // IP addresses are left out, hashed or not
    const cursor = Analytics.find(match)
      .sort({ timestamp: -1 })
      .limit(limit)
      .select('timestamp linkId location device os browser referrer utm')
      .lean()
      .cursor({ batchSize: 1000 });
    try {
      for await (const event of cursor) {
        const [row] = formatAnalyticsForExport([event as unknown as IAnalyticsDocument]);
        yield { ...row, slug: links.get(row.linkId) };
      }
    } finally {
      await cursor.close();
    }
  }

  return { total, rows: read() };
}
