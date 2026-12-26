import api from './axios';
import type { ApiError } from './axios';
import { parseCsv } from './api/links';
import { errorWithWait, formatWait } from './utils/format-wait';
import { isPlanRefusal } from './plan-refusal';

/** Limits of POST /batch/links/import; the byte limit leaves room under its 100 KB */
export const MAX_CHUNK_ROWS = 100;
export const MAX_CHUNK_BYTES = 90 * 1000;

type LinkRow = Record<string, string | string[]>;

interface ServerResult {
  index: number;
  success: boolean;
  shortUrl?: string;
  duplicate?: boolean;
  error?: { code: string; message: string };
}

export interface ImportRow {
  /** Row number in the file, counting the header as row 1 */
  row: number;
  url: string;
  status: 'created' | 'duplicate' | 'failed' | 'not-sent';
  shortUrl?: string;
  message?: string;
}

export interface ImportReport {
  rows: ImportRow[];
  created: number;
  duplicates: number;
  failed: number;
  notSent: number;
  /** Why the import ended early */
  stopped?: string;
  /** It ended because the plan allows no more links */
  stoppedByPlan?: boolean;
}

/**
 * Columns passed on. `password` and `maxClicks` are not importable, but are sent
 * so that the server rejects the row instead of creating an unprotected link.
 */
const COLUMNS = [
  'originalUrl',
  'customSlug',
  'title',
  'description',
  'tags',
  'expiresAt',
  'password',
  'maxClicks',
];

export function toLinkRows(text: string): LinkRow[] {
  const [header = [], ...rows] = parseCsv(text);
  const names = header.map((name) => name.trim().toLowerCase());
  if (!names.includes('originalurl')) throw new Error('The file needs an originalUrl column');
  if (rows.length === 0) throw new Error('The file has no data rows');

  return rows.map((cells) => {
    const link: LinkRow = {};
    for (const column of COLUMNS) {
      const value = cells[names.indexOf(column.toLowerCase())]?.trim();
      if (!value) continue;
      if (column === 'tags') {
        link.tags = value
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean);
      } else {
        link[column] = column === 'customSlug' ? value.toLowerCase() : value;
      }
    }
    return link;
  });
}

/** UTF-8 size of a value in the request body */
const byteSize = (value: unknown) => new Blob([JSON.stringify(value)]).size;

/** Consecutive groups within both limits. A row too big on its own gets its own group. */
export function chunkRows<T>(rows: T[]): T[][] {
  const chunks: T[][] = [];
  let chunk: T[] = [];
  let size = 0;

  for (const row of rows) {
    const rowSize = byteSize(row) + 1; // the separating comma
    if (chunk.length && (chunk.length === MAX_CHUNK_ROWS || size + rowSize > MAX_CHUNK_BYTES)) {
      chunks.push(chunk);
      chunk = [];
      size = 0;
    }
    chunk.push(row);
    size += rowSize;
  }
  if (chunk.length) chunks.push(chunk);
  return chunks;
}

const readText = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the file'));
    reader.readAsText(file);
  });

const sleep = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

/**
 * Imports a CSV in sequential chunks. A chunk is sent once and never retried:
 * after a failed request the server may or may not have created its links.
 */
export async function importLinks(
  file: File,
  {
    onProgress,
    wait = sleep,
  }: { onProgress?: (message: string) => void; wait?: (seconds: number) => Promise<unknown> } = {}
): Promise<ImportReport> {
  const links = toLinkRows(await readText(file));
  const chunks = chunkRows(links);
  const rows: ImportRow[] = [];
  let stopped: string | undefined;
  let stoppedByPlan = false;
  /** Seconds to hold the next request, from the rate-limit headers */
  let pause = 0;

  const add = (status: ImportRow['status'], extra: Partial<ImportRow> = {}) =>
    rows.push({
      row: rows.length + 2,
      url: String(links[rows.length]?.originalUrl ?? ''),
      status,
      ...extra,
    });

  for (const [number, chunk] of chunks.entries()) {
    if (stopped) break;
    if (byteSize(chunk) > MAX_CHUNK_BYTES) {
      add('failed', { message: 'This row is too large to import' });
      continue;
    }
    if (pause > 0) {
      onProgress?.(`Import limit reached. Continuing in ${formatWait(pause)}…`);
      await wait(pause);
    }
    onProgress?.(`Importing batch ${number + 1} of ${chunks.length}…`);

    try {
      const response = await api.post<{ data: { results: ServerResult[] } }>(
        '/batch/links/import',
        { links: chunk },
        { timeout: 2 * 60 * 1000 }
      );
      pause =
        response.headers['ratelimit-remaining'] === '0'
          ? Number(response.headers['ratelimit-reset']) || 60
          : 0;

      const results = [...response.data.data.results].sort((a, b) => a.index - b.index);
      for (const result of results) {
        add(!result.success ? 'failed' : result.duplicate ? 'duplicate' : 'created', {
          shortUrl: result.shortUrl,
          message: result.error?.message,
        });
        // Nothing more can be created: do not send the rest
        if (isPlanRefusal(result.error)) {
          stopped = result.error?.message;
          stoppedByPlan = true;
        }
      }
    } catch (error) {
      const { status, code, retryAfterSeconds } = error as ApiError;
      stopped = errorWithWait(error, 'The import request failed');
      stoppedByPlan = isPlanRefusal(error);
      if (status === undefined || status >= 500) {
        stopped += '. Some links of that batch may exist: check your list before importing again.';
      } else if (status === 429 && !retryAfterSeconds) {
        stopped = `The import limit (${code ?? 'rate limit'}) was reached. Try again in a minute.`;
      }
    }
  }

  while (rows.length < links.length) add('not-sent');

  const count = (status: ImportRow['status']) => rows.filter((r) => r.status === status).length;
  return {
    rows,
    created: count('created'),
    duplicates: count('duplicate'),
    failed: count('failed'),
    notSent: count('not-sent'),
    stopped,
    stoppedByPlan,
  };
}

export function summariseImport({ created, duplicates, failed, notSent }: ImportReport): string {
  return [
    `${created} link(s) imported`,
    duplicates && `${duplicates} already existed`,
    failed && `${failed} failed`,
    notSent && `${notSent} not sent`,
  ]
    .filter(Boolean)
    .join(', ');
}
