import api from './axios';
import { retentionOf, type AnalyticsRetention } from './analytics-retention';

export interface DownloadResult {
  /** The server left records out because of its export cap */
  truncated: boolean;
  total?: number;
  limit?: number;
  /** For analytics: the history of the plan, and whether the file starts later than asked for */
  retention?: AnalyticsRetention | null;
}

/**
 * Downloads a file through the authenticated API client (never a URL carrying a
 * token) and saves it. A failure part way through rejects, saving nothing.
 */
export async function downloadFile(
  url: string,
  params: Record<string, unknown>,
  filename: string
): Promise<DownloadResult> {
  const response = await api.get<Blob>(url, {
    params,
    responseType: 'blob',
    // Large exports take longer than an ordinary request
    timeout: 5 * 60 * 1000,
  });

  const header = (name: string) => response.headers[name] as string | undefined;
  const serverName = /filename="([^"]+)"/.exec(header('content-disposition') ?? '')?.[1];

  const href = window.URL.createObjectURL(response.data);
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = serverName ?? filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.URL.revokeObjectURL(href);

  const count = (name: string) => (header(name) ? Number(header(name)) : undefined);
  return {
    truncated: header('x-export-truncated') === 'true',
    total: count('x-total-count'),
    limit: count('x-export-limit'),
    retention: retentionOf(response),
  };
}

/** What to tell the user about a finished export */
export function exportNotice(
  { truncated, total, limit }: DownloadResult,
  noun: 'links' | 'clicks'
): { complete: boolean; message: string } {
  if (!truncated) return { complete: true, message: 'Export downloaded' };
  const kept = limit?.toLocaleString('en-US') ?? 'the newest';
  const of = total ? ` of ${total.toLocaleString('en-US')}` : '';
  return {
    complete: false,
    message: `Export is incomplete: it holds only ${kept}${of} ${noun} (the newest ones).`,
  };
}
