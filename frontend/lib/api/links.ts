import api from '../axios';
import { downloadFile, type DownloadResult } from '../download';
import type {
  Link,
  CreateLinkData,
  UpdateLinkData,
  LinkFilters,
  PaginatedResponse,
  BackendPaginatedResponse,
  ApiResponse,
  BatchResult,
} from '@/types';
import { debounceAsync } from '@/lib/utils/debounce';

/**
 * Links API Client
 */

/** Maps UI filters onto the query accepted by GET /links */
function toListQuery({
  status,
  sortOrder,
  tags,
  search,
  ...rest
}: LinkFilters & { page?: number; limit?: number }) {
  return {
    ...rest,
    search: search || undefined,
    order: sortOrder,
    // Comma separated: the backend's query parser does not read `tags[]`
    tags: tags?.length ? tags.join(',') : undefined,
    isActive: status === 'active' ? true : status === 'disabled' ? false : undefined,
  };
}

/**
 * Get all links with pagination and filters
 * Transforms backend pagination format to frontend format
 */
export async function getLinks(
  params?: LinkFilters & { page?: number; limit?: number }
): Promise<PaginatedResponse<Link>> {
  const response = await api.get<ApiResponse<BackendPaginatedResponse<Link>>>(
    '/links',
    { params: params && toListQuery(params) }
  );

  // Handle case where API returns success: false or data is missing
  if (!response.data.success || !response.data.data) {
    const errorMessage = response.data.error?.message || response.data.message || 'Failed to fetch links';
    throw new Error(errorMessage);
  }

  const backendData = response.data.data;

  // Validate that pagination data exists
  if (!backendData.pagination) {
    throw new Error('Invalid response format: missing pagination data');
  }

  // Transform backend pagination format to frontend format
  return {
    data: backendData.data || [],
    total: backendData.pagination.totalItems || 0,
    page: backendData.pagination.currentPage || 1,
    limit: backendData.pagination.itemsPerPage || 20,
    totalPages: backendData.pagination.totalPages || 0,
  };
}

/**
 * Get a single link by ID
 */
export async function getLinkById(id: string): Promise<Link> {
  const response = await api.get<ApiResponse<{ link: Link }>>(`/links/${id}`);
  return response.data.data!.link;
}

/**
 * Create a new shortened link
 */
export async function createLink(data: CreateLinkData): Promise<Link> {
  const response = await api.post<ApiResponse<{ link: Link }>>('/links/shorten', {
    ...data,
    customSlug: data.customSlug?.toLowerCase(),
    // Send an instant: the server must not guess the browser's time zone
    expiresAt: data.expiresAt ? new Date(data.expiresAt).toISOString() : undefined,
  });
  return response.data.data!.link;
}

/**
 * Update an existing link
 */
export async function updateLink(
  id: string,
  data: UpdateLinkData
): Promise<Link> {
  const response = await api.put<ApiResponse<{ link: Link }>>(`/links/${id}`, data);
  return response.data.data!.link;
}

/**
 * Delete a link
 */
export async function deleteLink(id: string): Promise<void> {
  await api.delete(`/links/${id}`);
}

/**
 * Bulk delete links
 */
export async function bulkDeleteLinks(linkIds: string[]): Promise<void> {
  await api.post('/links/bulk-delete', { linkIds });
}

/**
 * Toggle link active status
 */
export async function toggleLinkStatus(id: string): Promise<Link> {
  const response = await api.patch<ApiResponse<{ link: Link }>>(
    `/links/${id}/toggle`
  );

  if (!response.data.success || !response.data.data) {
    const errorMessage = response.data.error?.message || 'Failed to toggle link status';
    throw new Error(errorMessage);
  }

  return response.data.data.link;
}

/**
 * Check if a custom slug is available
 */
export async function checkSlugAvailability(
  slug: string
): Promise<{ available: boolean }> {
  const response = await api.get<ApiResponse<{ available: boolean }>>(
    `/links/check-slug/${slug}`
  );
  return response.data.data!;
}

/**
 * Debounced version of checkSlugAvailability to prevent rate limiting
 * Waits 500ms after the last call before making the API request
 */
export const checkSlugAvailabilityDebounced = debounceAsync(
  (slug: unknown) => {
    if (typeof slug !== 'string') {
      return Promise.reject(new Error('Invalid slug'));
    }
    return checkSlugAvailability(slug);
  },
  500
);

/**
 * Get link preview metadata
 */
export async function getLinkPreview(
  url: string
): Promise<{
  title?: string;
  description?: string;
  image?: string;
  favicon?: string;
}> {
  const response = await api.post<
    ApiResponse<{
      title?: string;
      description?: string;
      image?: string;
      favicon?: string;
    }>
  >('/links/preview', { url });
  return response.data.data!;
}

/**
 * Get QR code for a link
 */
export async function generateQRCode(
  linkId: string
): Promise<{ qrCode: string }> {
  const response = await api.get<ApiResponse<{ qrCode: string }>>(
    `/links/${linkId}/qr`,
    { params: { format: 'base64' } }
  );
  return response.data.data!;
}

/**
 * Get link analytics summary
 */
export async function getLinkAnalytics(linkId: string): Promise<{
  totalClicks: number;
  uniqueVisitors: number;
  clicksByDate: { date: string; clicks: number }[];
  topCountries: { country: string; countryCode: string; clicks: number; percentage: number }[];
  topDevices: { device: string; clicks: number; percentage: number }[];
  topBrowsers: { browser: string; clicks: number; percentage: number }[];
  topReferrers: { referrer: string; type: string; clicks: number; percentage: number }[];
}> {
  const response = await api.get(`/analytics/link/${linkId}/summary`);
  return response.data.data;
}

/** The backend's per-request limit for list pages and batch operations */
const MAX_PAGE = 100;

export const EXPORT_FIELDS = [
  'slug',
  'shortUrl',
  'originalUrl',
  'title',
  'description',
  'tags',
  'clicks',
  'isActive',
  'expiresAt',
  'maxClicks',
  'createdAt',
  'updatedAt',
] as const;

/** Links as a CSV or JSON file: all of them, or up to 100 chosen ones */
export async function exportLinks(
  format: 'csv' | 'json',
  { fields, linkIds }: { fields?: string[]; linkIds?: string[] } = {}
): Promise<DownloadResult> {
  if (linkIds && linkIds.length > MAX_PAGE) {
    throw new Error(`Select at most ${MAX_PAGE} links, or export all of them`);
  }
  return downloadFile(
    '/batch/links/export',
    { format, linkIds: linkIds?.join(','), fields: fields?.join(',') },
    `links.${format}`
  );
}

/** Minimal RFC 4180 parser: quoted fields, doubled quotes, CRLF or LF */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const input = text.replace(/^\uFEFF/, '');

  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (input[i + 1] === '"') cell += input[++i];
      else quoted = false;
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[i + 1] === '\n') i++;
      rows.push([...row, cell]);
      row = [];
      cell = '';
    } else {
      cell += char;
    }
  }
  if (cell || row.length) rows.push([...row, cell]);

  return rows.filter((cells) => cells.some((value) => value.trim() !== ''));
}

/** Runs a batch endpoint in chunks of the size the backend accepts */
async function runBatch(
  path: string,
  linkIds: string[],
  body: Record<string, unknown>
): Promise<BatchResult> {
  const total: BatchResult = { total: 0, succeeded: 0, failed: 0, results: [] };

  for (let start = 0; start < linkIds.length; start += MAX_PAGE) {
    const response = await api.post<ApiResponse<BatchResult>>(path, {
      linkIds: linkIds.slice(start, start + MAX_PAGE),
      ...body,
    });
    const chunk = response.data.data!;
    total.total += chunk.total;
    total.succeeded += chunk.succeeded;
    total.failed += chunk.failed;
    total.results.push(...chunk.results);
  }

  return total;
}

/**
 * Add tags to multiple links
 */
export function bulkAddTags(linkIds: string[], tags: string[]): Promise<BatchResult> {
  return runBatch('/batch/links/tags', linkIds, { tags });
}

/**
 * Activate or deactivate multiple links
 */
export function bulkSetStatus(linkIds: string[], isActive: boolean): Promise<BatchResult> {
  return runBatch('/batch/links/status', linkIds, { isActive });
}

/**
 * Get all unique tags
 */
export async function getAllTags(): Promise<string[]> {
  const response = await api.get<ApiResponse<string[]>>('/links/tags');
  return response.data.data!;
}
