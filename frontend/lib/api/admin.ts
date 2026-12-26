import api from '../axios';
import type { ApiResponse, BackendPaginatedResponse } from '@/types';
import type {
  AdminLink,
  AdminMe,
  AdminPayment,
  AdminTicket,
  AdminTicketDetail,
  AdminUserDetail,
  AdminUserRow,
  AuditLogEntry,
  AuditLogListParams,
  BackupInfo,
  BulkBanResult,
  DateRangeParams,
  LinkFlagReason,
  LinkListParams,
  PaymentListParams,
  PlatformAnalytics,
  RestoreOptions,
  RestoreResult,
  RevenueParams,
  RevenueStats,
  SettingEntry,
  SystemHealth,
  SystemStats,
  TicketListParams,
  TicketUpdate,
  UserListParams,
} from '@/types/admin';

/**
 * Admin API client (/api/admin). Failed requests reject with the `ApiError`
 * built by lib/axios.ts, which carries the server's message and HTTP status.
 */

/** Backups read or write whole collections, far beyond the default 30 s timeout */
const BACKUP_TIMEOUT_MS = 10 * 60 * 1000;

type Page<T> = BackendPaginatedResponse<T>;

const segment = encodeURIComponent;

function unwrap<T>(body: ApiResponse<T>): T {
  if (!body.success || body.data === undefined) {
    throw new Error(
      body.error?.message ||
        body.message ||
        'The server sent an invalid response'
    );
  }
  return body.data;
}

/** Drops empty filters: the API rejects blank values for most of them */
function toQuery(params: object): Record<string, string | number> {
  return Object.fromEntries(
    Object.entries(params).filter(
      ([, value]) => value !== undefined && value !== ''
    )
  );
}

/** Whole calendar days in the admin's own time zone */
function localDays<T extends DateRangeParams>(params: T): T {
  const toInstant = (date: string | undefined, time: string) =>
    date ? new Date(`${date}T${time}`).toISOString() : undefined;
  return {
    ...params,
    startDate: toInstant(params.startDate, '00:00:00'),
    endDate: toInstant(params.endDate, '23:59:59.999'),
  };
}

/** Whole UTC days, because the platform analytics are grouped by UTC day */
function utcDays<T extends DateRangeParams>(params: T): T {
  return {
    ...params,
    startDate: params.startDate && `${params.startDate}T00:00:00.000Z`,
    endDate: params.endDate && `${params.endDate}T23:59:59.999Z`,
  };
}

async function get<T>(
  url: string,
  params: object = {},
  signal?: AbortSignal
): Promise<T> {
  const response = await api.get<ApiResponse<T>>(`/admin${url}`, {
    params: toQuery(params),
    signal,
  });
  return unwrap(response.data);
}

/** Short, because the console waits for it; without an answer it goes on */
const ME_TIMEOUT_MS = 8000;

export async function getMe(signal?: AbortSignal): Promise<AdminMe> {
  const response = await api.get<ApiResponse<AdminMe>>('/admin/me', {
    signal,
    timeout: ME_TIMEOUT_MS,
  });
  const me = unwrap(response.data);
  if (!Array.isArray(me.permissions)) {
    throw new Error('The server did not send the permissions');
  }
  return me;
}

// ==================== Overview, analytics, payments, health ====================

export const getStats = (signal?: AbortSignal) =>
  get<SystemStats>('/stats', {}, signal);

export const getHealth = (signal?: AbortSignal) =>
  get<SystemHealth>('/health', {}, signal);

export const getAnalytics = (params: DateRangeParams, signal?: AbortSignal) =>
  get<PlatformAnalytics>('/analytics', utcDays(params), signal);

export const getRevenue = (params: RevenueParams, signal?: AbortSignal) =>
  get<RevenueStats>('/revenue', utcDays(params), signal);

export const getPayments = (params: PaymentListParams, signal?: AbortSignal) =>
  get<Page<AdminPayment>>('/payments', localDays(params), signal);

/** Stopping a subscription takes several gateway calls of up to 15 s each */
const REFUND_TIMEOUT_MS = 2 * 60 * 1000;

/**
 * Refunds a completed payment, fully if no amount is given. This is a billing
 * route outside /api/admin, open to every admin.
 */
export async function refundPayment(
  id: string,
  reason: string,
  amount?: number
): Promise<void> {
  await api.post(
    `/payments/${segment(id)}/refund`,
    amount === undefined ? { reason } : { reason, amount },
    { timeout: REFUND_TIMEOUT_MS }
  );
}

// ==================== Users ====================

export const getUsers = (params: UserListParams, signal?: AbortSignal) =>
  get<Page<AdminUserRow>>('/users', params, signal);

export const getUser = (id: string, signal?: AbortSignal) =>
  get<AdminUserDetail>(`/users/${segment(id)}`, {}, signal);

export async function banUser(id: string, reason: string): Promise<void> {
  await api.post(`/admin/users/${segment(id)}/ban`, { reason });
}

export async function unbanUser(id: string): Promise<void> {
  await api.post(`/admin/users/${segment(id)}/unban`);
}

export async function bulkBanUsers(
  userIds: string[],
  reason: string
): Promise<BulkBanResult> {
  const response = await api.post<ApiResponse<BulkBanResult>>(
    '/admin/users/bulk-ban',
    {
      userIds,
      reason,
    }
  );
  return unwrap(response.data);
}

export async function deleteUser(id: string): Promise<void> {
  await api.delete(`/admin/users/${segment(id)}`);
}

// ==================== Links ====================

export const getLinks = (params: LinkListParams, signal?: AbortSignal) =>
  get<Page<AdminLink>>('/links', params, signal);

export async function flagLink(
  id: string,
  reason: LinkFlagReason,
  note: string
): Promise<void> {
  await api.post(`/admin/links/${segment(id)}/flag`, { reason, note });
}

export async function unflagLink(id: string): Promise<void> {
  await api.post(`/admin/links/${segment(id)}/unflag`);
}

export async function deleteLink(id: string): Promise<void> {
  await api.delete(`/admin/links/${segment(id)}`);
}

// ==================== Tickets ====================

export const getTickets = (params: TicketListParams, signal?: AbortSignal) =>
  get<Page<AdminTicket>>('/tickets', params, signal);

export async function getTicket(
  id: string,
  signal?: AbortSignal
): Promise<AdminTicketDetail> {
  const { ticket } = await get<{ ticket: AdminTicketDetail }>(
    `/tickets/${segment(id)}`,
    {},
    signal
  );
  return ticket;
}

export async function updateTicket(
  id: string,
  update: TicketUpdate
): Promise<void> {
  await api.patch(`/admin/tickets/${segment(id)}`, update);
}

// ==================== Audit log ====================

export const getAuditLogs = (
  params: AuditLogListParams,
  signal?: AbortSignal
) => get<Page<AuditLogEntry>>('/audit-logs', localDays(params), signal);

// ==================== System configuration ====================

/** The settings the server applies, then the stored rows it ignores */
export async function getConfig(signal?: AbortSignal): Promise<SettingEntry[]> {
  const { configs } = await get<{ configs: SettingEntry[] }>(
    '/config',
    {},
    signal
  );
  return configs;
}

/** Sets one of the settings the server applies; it takes effect at once */
export async function updateConfig(
  key: string,
  value: unknown
): Promise<SettingEntry> {
  const response = await api.put<ApiResponse<{ config: SettingEntry }>>(
    `/admin/config/${segment(key)}`,
    { value }
  );
  return unwrap(response.data).config;
}

/**
 * Removes what is stored under a key. A setting is back at its default, which
 * is returned; a row the server ignored is gone, and null is returned.
 */
export async function deleteConfig(key: string): Promise<SettingEntry | null> {
  const response = await api.delete<ApiResponse<{ config: SettingEntry | null }>>(
    `/admin/config/${segment(key)}`
  );
  return unwrap(response.data).config;
}

// ==================== Backups ====================

export async function getBackups(signal?: AbortSignal): Promise<BackupInfo[]> {
  const { backups } = await get<{ backups: BackupInfo[] }>(
    '/backups',
    {},
    signal
  );
  return backups;
}

export async function createBackup(description: string): Promise<void> {
  await api.post(
    '/admin/backups',
    { description },
    { timeout: BACKUP_TIMEOUT_MS }
  );
}

export async function restoreBackup(
  id: string,
  options: RestoreOptions
): Promise<RestoreResult> {
  const response = await api.post<ApiResponse<RestoreResult>>(
    `/admin/backups/${segment(id)}/restore`,
    options,
    { timeout: BACKUP_TIMEOUT_MS }
  );
  return unwrap(response.data);
}

export async function deleteBackup(id: string): Promise<void> {
  await api.delete(`/admin/backups/${segment(id)}`, {
    timeout: BACKUP_TIMEOUT_MS,
  });
}
