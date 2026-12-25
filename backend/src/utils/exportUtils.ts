import { Response } from 'express';
import { Query } from 'mongoose';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { IAnalyticsDocument } from '../models/analytics.model';
import { logger } from './logger';

/**
 * Export Utilities - Functions for exporting analytics data to CSV and JSON formats
 * Handles large datasets with streaming and proper formatting
 */

export type DownloadFormat = 'csv' | 'json';

/** Most clicks in one file */
export const MAX_EXPORT_EVENTS = 50000;

const COUNT_TIMEOUT_MS = 15000;

/** Headers of a download that browser code on another origin needs */
const DOWNLOAD_HEADERS = [
  'Content-Disposition',
  'X-Total-Count',
  'X-Export-Limit',
  'X-Export-Truncated',
];

/**
 * Interface for formatted analytics export
 */
export interface FormattedAnalytics {
  timestamp: string;
  linkId: string;
  slug?: string;
  // Location fields (flattened)
  country?: string;
  countryCode?: string;
  region?: string;
  city?: string;
  latitude?: number;
  longitude?: number;
  // Device fields (flattened)
  deviceType?: string;
  deviceBrand?: string;
  deviceModel?: string;
  // OS fields (flattened)
  osName?: string;
  osVersion?: string;
  // Browser fields (flattened)
  browserName?: string;
  browserVersion?: string;
  // Referrer fields (flattened)
  referrerDomain?: string;
  referrerType?: string;
  referrerUrl?: string;
  // UTM fields (flattened)
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
}

/**
 * Format analytics records for export
 * Flattens nested objects and converts timestamps to readable format
 * @param analytics - Array of analytics documents
 * @returns Array of formatted analytics objects
 */
export function formatAnalyticsForExport(
  analytics: IAnalyticsDocument[]
): FormattedAnalytics[] {
  return analytics.map((record) => {
    return {
      timestamp: record.timestamp.toISOString(),
      linkId: record.linkId.toString(),
      slug: ('slug' in record && typeof record.slug === 'string') ? record.slug : undefined,
      // Location
      country: record.location?.country || undefined,
      countryCode: record.location?.countryCode || undefined,
      region: record.location?.region || undefined,
      city: record.location?.city || undefined,
      latitude: record.location?.latitude ?? undefined,
      longitude: record.location?.longitude ?? undefined,
      // Device
      deviceType: record.device?.type || undefined,
      deviceBrand: record.device?.brand || undefined,
      deviceModel: record.device?.model || undefined,
      // OS
      osName: record.os?.name || undefined,
      osVersion: record.os?.version || undefined,
      // Browser
      browserName: record.browser?.name || undefined,
      browserVersion: record.browser?.version || undefined,
      // Referrer
      referrerDomain: record.referrer?.domain || undefined,
      referrerType: record.referrer?.type || undefined,
      referrerUrl: record.referrer?.url || undefined,
      // UTM
      utmSource: record.utm?.source || undefined,
      utmMedium: record.utm?.medium || undefined,
      utmCampaign: record.utm?.campaign || undefined,
      utmTerm: record.utm?.term || undefined,
      utmContent: record.utm?.content || undefined,
    };
  });
}

/** Columns of the click exports, for one link and for a whole account */
const ANALYTICS_EXPORT_COLUMNS: Array<[label: string, key: keyof FormattedAnalytics]> = [
  ['Timestamp', 'timestamp'],
  ['Link ID', 'linkId'],
  ['Slug', 'slug'],
  ['Country', 'country'],
  ['Country Code', 'countryCode'],
  ['Region', 'region'],
  ['City', 'city'],
  ['Latitude', 'latitude'],
  ['Longitude', 'longitude'],
  ['Device Type', 'deviceType'],
  ['Device Brand', 'deviceBrand'],
  ['Device Model', 'deviceModel'],
  ['OS Name', 'osName'],
  ['OS Version', 'osVersion'],
  ['Browser Name', 'browserName'],
  ['Browser Version', 'browserVersion'],
  ['Referrer Domain', 'referrerDomain'],
  ['Referrer Type', 'referrerType'],
  ['Referrer URL', 'referrerUrl'],
  ['UTM Source', 'utmSource'],
  ['UTM Medium', 'utmMedium'],
  ['UTM Campaign', 'utmCampaign'],
  ['UTM Term', 'utmTerm'],
  ['UTM Content', 'utmContent'],
];

/**
 * Format a line of CSV. Text that a spreadsheet would run as a formula gets a
 * leading apostrophe; numbers are safe and stay numbers.
 */
export const toCsvLine = (values: unknown[]): string =>
  `${values
    .map((value) => {
      let text =
        value instanceof Date
          ? value.toISOString()
          : Array.isArray(value)
            ? value.join(',')
            : String(value ?? '');
      if (typeof value !== 'number' && /^[=+\-@\t\r\n]/.test(text)) {
        text = `'${text}`;
      }
      return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    })
    .join(',')}\r\n`;

const ROWS_PER_CHUNK = 500;

/**
 * Serialise rows as CSV, a few hundred at a time
 */
export async function* toCsvChunks<T>(
  rows: AsyncIterable<T>,
  columns: Array<[label: string, key: keyof T]>
): AsyncGenerator<string> {
  let chunk = toCsvLine(columns.map(([label]) => label));
  let count = 0;
  for await (const row of rows) {
    chunk += toCsvLine(columns.map(([, key]) => row[key]));
    if (++count % ROWS_PER_CHUNK === 0) {
      yield chunk;
      chunk = '';
    }
  }
  if (chunk) yield chunk;
}

/**
 * Serialise rows as `{ exportedAt, data: [...], metadata }`. The metadata comes
 * last because the number of rows is only certain at the end.
 */
export async function* toJsonChunks<T>(
  rows: AsyncIterable<T>,
  totalRecords: number,
  metadata: Record<string, unknown> = {}
): AsyncGenerator<string> {
  let chunk = `{"exportedAt":${JSON.stringify(new Date())},"data":[`;
  let count = 0;
  for await (const row of rows) {
    chunk += `${count === 0 ? '' : ','}\n${JSON.stringify(row)}`;
    if (++count % ROWS_PER_CHUNK === 0) {
      yield chunk;
      chunk = '';
    }
  }
  yield `${chunk}\n],"metadata":${JSON.stringify({
    ...metadata,
    totalRecords,
    recordsInFile: count,
    truncated: totalRecords > count,
  })}}\n`;
}

/** Serialise clicks as CSV: the one format of every click export */
export const toAnalyticsCsvChunks = (
  rows: AsyncIterable<FormattedAnalytics>
): AsyncGenerator<string> => toCsvChunks(rows, ANALYTICS_EXPORT_COLUMNS);

/**
 * Convert analytics data to CSV format
 * @param data - Array of analytics documents
 * @returns CSV string
 */
export function exportAnalyticsToCSV(data: IAnalyticsDocument[]): string {
  if (data.length === 0) {
    return '';
  }
  return [
    toCsvLine(ANALYTICS_EXPORT_COLUMNS.map(([label]) => label)),
    ...formatAnalyticsForExport(data).map((row) =>
      toCsvLine(ANALYTICS_EXPORT_COLUMNS.map(([, key]) => row[key]))
    ),
  ].join('');
}

/**
 * Convert analytics data to JSON format
 * Includes metadata and formatted data
 * @param data - Array of analytics documents
 * @param metadata - Optional metadata to include in the export
 * @returns JSON string
 */
export function exportAnalyticsToJSON(
  data: IAnalyticsDocument[],
  metadata?: {
    slug?: string;
    startDate?: Date | null;
    endDate?: Date | null;
    totalRecords?: number;
  }
): string {
  try {
    // Format the data
    const formattedData = formatAnalyticsForExport(data);

    // Build the export object
    const exportData = {
      exportedAt: new Date().toISOString(),
      metadata: {
        slug: metadata?.slug || null,
        dateRange: {
          startDate: metadata?.startDate?.toISOString() || null,
          endDate: metadata?.endDate?.toISOString() || null,
        },
        totalRecords: metadata?.totalRecords || data.length,
        recordsInFile: data.length,
        truncated: (metadata?.totalRecords || data.length) > data.length,
      },
      data: formattedData,
    };

    // Convert to JSON string with pretty formatting
    const json = JSON.stringify(exportData, null, 2);

    logger.debug(`Exported ${data.length} analytics records to JSON`);
    return json;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to export analytics to JSON: ${reason}`, { cause: error });
  }
}

/** For example links-2026-03-01.csv, or links-2026-03-01-truncated.csv */
export const datedFilename = (name: string, format: DownloadFormat, truncated: boolean): string =>
  `${name}-${new Date().toISOString().split('T')[0]}${truncated ? '-truncated' : ''}.${format}`;

/**
 * Stream a file to the client, no faster than the client reads it. The X-
 * headers say whether it is complete, and are exposed so that browser code on
 * another origin can read them.
 *
 * Rejects if there is nothing to send because the first rows could not be read,
 * with the response still untouched. A later failure breaks the connection.
 */
export const sendDownload = async (
  res: Response,
  file: { filename: string; format: DownloadFormat; total: number; limit: number },
  chunks: AsyncIterable<string>
): Promise<void> => {
  const iterator = chunks[Symbol.asyncIterator]();

  try {
    const first = await iterator.next();

    res.setHeader(
      'Content-Type',
      file.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.setHeader('X-Total-Count', String(file.total));
    res.setHeader('X-Export-Limit', String(file.limit));
    res.setHeader('X-Export-Truncated', String(file.total > file.limit));
    // Keep what the CORS middleware exposes already
    res.setHeader(
      'Access-Control-Expose-Headers',
      [res.getHeader?.('Access-Control-Expose-Headers'), ...DOWNLOAD_HEADERS]
        .flat()
        .filter(Boolean)
        .join(', ')
    );

    const content = async function* (): AsyncGenerator<string> {
      for (let next = first; !next.done; next = await iterator.next()) {
        yield next.value;
      }
    };

    try {
      await pipeline(Readable.from(content()), res);
    } catch (error) {
      // The download has started, so the only way left to report a failure is
      // to break the connection, which pipeline() has done. It also ends up
      // here when the client cancels.
      logger.warn(`Download ${file.filename} was interrupted:`, error);
    }
  } finally {
    // Closes the database cursor if the download ended early
    await iterator.return?.();
  }
};

/**
 * Stream the clicks a query finds as a CSV file, at most MAX_EXPORT_EVENTS
 * @param query - Query for analytics documents, in the order to export them
 * @param res - Express response object
 * @param filename - Filename for the download
 */
export async function streamCSVExport(
  query: Query<unknown, unknown>,
  res: Response,
  filename: string
): Promise<void> {
  const total = await query.model.countDocuments(query.getFilter()).maxTimeMS(COUNT_TIMEOUT_MS);

  const readRows = async function* (): AsyncGenerator<FormattedAnalytics> {
    const cursor = query.limit(MAX_EXPORT_EVENTS).lean().cursor({ batchSize: 1000 });
    try {
      for await (const record of cursor) {
        yield formatAnalyticsForExport([record as unknown as IAnalyticsDocument])[0];
      }
    } finally {
      await cursor.close();
    }
  };

  await sendDownload(
    res,
    { filename, format: 'csv', total, limit: MAX_EXPORT_EVENTS },
    toAnalyticsCsvChunks(readRows())
  );
}
