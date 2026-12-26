/**
 * Types of the admin API (/api/admin). They mirror what the backend sends:
 * backend/src/services/admin.service.ts and the models it returns.
 */

import type { TicketCategory, TicketPriority, TicketStatus } from './tickets';

// ==================== Accepted values ====================

export const USER_ROLES = ['user', 'admin'] as const;
export const PLAN_TYPES = ['free', 'pro', 'business', 'enterprise'] as const;
export const BOOLEAN_VALUES = ['true', 'false'] as const;
export const LINK_FLAG_REASONS = [
  'spam',
  'malware',
  'phishing',
  'adult',
  'illegal',
  'other',
] as const;
export const PAYMENT_STATUSES = [
  'pending',
  'completed',
  'failed',
  'refunded',
  'cancelled',
] as const;
export const AUDIT_EVENT_TYPES = [
  'USER_BANNED',
  'USER_UNBANNED',
  'USER_DELETED',
  'LINK_FLAGGED',
  'LINK_UNFLAGGED',
  'LINK_DELETED',
  'CONFIG_CREATED',
  'CONFIG_UPDATED',
  'CONFIG_DELETED',
  'TICKET_UPDATED',
  'BACKUP_CREATED',
  'BACKUP_RESTORED',
  'BACKUP_DELETED',
  'DOMAIN_TRANSFERRED',
] as const;
export const AUDIT_TARGET_TYPES = [
  'user',
  'link',
  'config',
  'ticket',
  'backup',
  'domain',
] as const;
export const CONFIG_VALUE_TYPES = [
  'string',
  'number',
  'boolean',
  'json',
] as const;
export const CONFIG_CATEGORIES = [
  'general',
  'system',
  'features',
  'security',
  'limits',
  'email',
  'payments',
  'analytics',
] as const;
export const BACKUP_COLLECTIONS = [
  'users',
  'links',
  'analytics',
  'payments',
  'tickets',
  'system_configs',
  'audit_logs',
] as const;

/** Longest ban reason, flag note, config description and backup description */
export const MAX_NOTE_LENGTH = 500;
export const MAX_SEARCH_LENGTH = 100;
/** The API rejects higher page numbers */
export const MAX_PAGE = 10000;

export type UserRole = (typeof USER_ROLES)[number];
export type PlanType = (typeof PLAN_TYPES)[number];
export type BooleanValue = (typeof BOOLEAN_VALUES)[number];
export type LinkFlagReason = (typeof LINK_FLAG_REASONS)[number];
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export type AuditEventType = (typeof AUDIT_EVENT_TYPES)[number];
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];
export type ConfigValueType = (typeof CONFIG_VALUE_TYPES)[number];
export type ConfigCategory = (typeof CONFIG_CATEGORIES)[number];
export type BackupCollection = (typeof BACKUP_COLLECTIONS)[number];

// ==================== Query parameters ====================

/** An empty string means "no filter" and is not sent */
type Filter<T extends string = string> = T | '';

export interface PageParams {
  page: number;
  limit: number;
}

/** Calendar dates (YYYY-MM-DD), both inclusive */
export interface DateRangeParams {
  startDate?: string;
  endDate?: string;
}

export interface UserListParams extends PageParams {
  search?: string;
  role?: Filter<UserRole>;
  /** By the plan in force, as the rows show it and the overview counts it */
  planType?: Filter<PlanType>;
  isBanned?: Filter<BooleanValue>;
}

export interface LinkListParams extends PageParams {
  search?: string;
  isFlagged?: Filter<BooleanValue>;
  flagReason?: Filter<LinkFlagReason>;
  isActive?: Filter<BooleanValue>;
  userId?: string;
}

export interface PaymentListParams extends PageParams, DateRangeParams {
  status?: Filter<PaymentStatus>;
  userId?: string;
}

export interface TicketListParams extends PageParams {
  status?: Filter<TicketStatus>;
  priority?: Filter<TicketPriority>;
  category?: Filter<TicketCategory>;
  assignedTo?: string;
}

export interface AuditLogListParams extends PageParams, DateRangeParams {
  event?: Filter<AuditEventType>;
  targetType?: Filter<AuditTargetType>;
  targetId?: string;
  performedBy?: string;
}

export interface RevenueParams extends DateRangeParams {
  currency?: string;
}

// ==================== Responses ====================

/** Every permission an admin route asks for (backend/src/routes/admin.routes.ts) */
export type AdminPermission =
  | 'users:read'
  | 'users:ban'
  | 'users:unban'
  | 'users:delete'
  | 'links:read'
  | 'links:flag'
  | 'links:unflag'
  | 'links:delete'
  | 'tickets:read'
  | 'tickets:update'
  | 'audit:read'
  | 'config:read'
  | 'config:update'
  | 'backup:create'
  | 'backup:restore'
  /** On the refund route of the payments API; only super admins have it by default */
  | 'payments:refund';

/** The signed-in admin; `permissions` are the ones in effect */
export interface AdminMe {
  id: string;
  email: string;
  name: string;
  isSuperAdmin: boolean;
  permissions: string[];
}

/** A populated user reference; null once that account has been deleted */
export interface UserRef {
  _id: string;
  name: string;
  email: string;
}

export interface AdminUser {
  _id: string;
  email: string;
  name: string;
  role: UserRole;
  plan: {
    type: PlanType;
    startDate?: string;
    endDate?: string | null;
    autoRenew: boolean;
  };
  /** What the account uses and may use is in `AdminUserDetail.usage` */
  quota: { linksCreated: number };
  emailVerified: boolean;
  lastLogin?: string | null;
  isBanned?: boolean;
  banReason?: string | null;
  bannedAt?: string | null;
  bannedBy?: string | null;
  isSuperAdmin?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

/** An account in the users list: its record, and the plan in force */
export interface AdminUserRow extends AdminUser {
  effectivePlan: {
    /** `free` once the access of a paid plan has ended */
    type: PlanType;
    /** The paid plan on the record (`plan.type`) has ended */
    isExpired: boolean;
  };
}

/** How much of one limit of its plan an account uses */
export interface UsageMetric {
  used: number;
  /** -1 means that the plan sets no limit */
  limit: number;
  percentage: number;
}

export interface AdminUserDetail {
  /** `user.plan` is the plan as stored; `plan` below says which one is in force */
  user: AdminUser;
  /** All-time totals over every link of the account */
  stats: { links: number; clicks: number };
  plan: {
    /** The tier in force: `free` once a paid plan has ended */
    type: PlanType;
    /** The tier on the account's record, which outlasts the end of a paid plan */
    storedType: PlanType;
    /** A paid plan is stored whose access has ended */
    isExpired: boolean;
    startDate: string | null;
    endDate: string | null;
    autoRenew: boolean;
  };
  /** Measured the way the account's own usage page measures it */
  usage: {
    links: UsageMetric;
    clicks: UsageMetric;
    domains: UsageMetric;
    /** Since when clicks count towards the limit */
    periodStart: string;
    periodEnd: string | null;
    nextBillingDate: string | null;
    daysRemaining: number;
  };
}

export interface BulkBanResult {
  successCount: number;
  failedCount: number;
  errors: Array<{ userId: string; message: string }>;
}

export interface AdminLink {
  _id: string;
  slug: string;
  originalUrl: string;
  shortUrl: string;
  /** Absent or null for links created without an account or whose owner is gone */
  userId?: UserRef | null;
  title?: string;
  clicks: number;
  isActive: boolean;
  expiresAt?: string | null;
  moderation?: {
    isFlagged?: boolean;
    flagReason?: LinkFlagReason | null;
    flagNote?: string | null;
    flaggedAt?: string | null;
  };
  createdAt?: string;
}

export interface SystemStats {
  users: {
    total: number;
    active: number;
    banned: number;
    newLast30Days: number;
    /** By the plan in force: an account whose paid plan has ended counts as free */
    byPlan: Record<PlanType, number>;
  };
  links: {
    total: number;
    active: number;
    flagged: number;
    newLast30Days: number;
  };
  clicks: { total: number; last30Days: number };
  tickets: Record<TicketStatus, number>;
}

export interface CountByKey {
  key: string;
  count: number;
}

export interface PlatformAnalytics {
  startDate: string;
  endDate: string;
  totalClicks: number;
  newUsers: number;
  newLinks: number;
  /** UTC days; days without clicks are left out */
  clicksByDate: Array<{ date: string; count: number }>;
  topLinks: Array<{ linkId: string; slug: string | null; count: number }>;
  topCountries: CountByKey[];
  devices: CountByKey[];
  referrers: CountByKey[];
}

export interface RevenueStats {
  totalRevenue: number;
  transactionCount: number;
  averageTransaction: number;
  currency: string;
  byCurrency: Array<{
    currency: string;
    totalRevenue: number;
    transactionCount: number;
  }>;
}

export interface AdminPayment {
  _id: string;
  userId: UserRef | null;
  planId: { _id: string; name: string; tier: PlanType } | null;
  transactionId: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  paymentMethod:
    | 'credit_card'
    | 'debit_card'
    | 'paypal'
    | 'bank_transfer'
    | 'other';
  paymentGateway: '2checkout' | 'stripe' | 'paypal' | 'other';
  invoiceUrl?: string | null;
  invoiceNumber?: string | null;
  refundAmount?: number | null;
  refundReason?: string | null;
  refundedAt?: string | null;
  createdAt?: string;
}

interface ServiceHealth {
  connected: boolean;
  latencyMs: number | null;
}

export interface SystemHealth {
  status: 'healthy' | 'degraded';
  uptimeSeconds: number;
  nodeVersion: string;
  memory: { rssBytes: number; heapUsedBytes: number; heapTotalBytes: number };
  database: ServiceHealth;
  redis: ServiceHealth;
  cache: {
    hits: number;
    misses: number;
    /** 0 to 1 */
    hitRatio: number;
    evictions: number;
    staleFetches: number;
    backgroundRefreshes: number;
    activeLocks: number;
  };
}

/** A ticket in the list, which leaves out the conversation */
export interface AdminTicket {
  _id: string;
  userId: UserRef | null;
  subject: string;
  description: string;
  status: TicketStatus;
  priority: TicketPriority;
  category: TicketCategory;
  assignedTo?: UserRef | null;
  resolvedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface AdminTicketDetail extends AdminTicket {
  responses: Array<{
    message: string;
    respondedBy: UserRef | null;
    isAdmin: boolean;
    createdAt: string;
  }>;
}

export interface TicketUpdate {
  status?: TicketStatus;
  priority?: TicketPriority;
  assignedTo?: string;
  adminResponse?: string;
}

export interface AuditLogEntry {
  _id: string;
  /** The server may send values added after this build */
  event: AuditEventType | (string & {});
  performedBy: UserRef | null;
  targetType: AuditTargetType | (string & {});
  targetId?: string;
  details?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
  createdAt?: string;
}

/**
 * A row of the settings list: one of the settings the server acts on, or a
 * value an earlier version stored that nothing reads any more.
 */
export interface SettingEntry {
  /** Present when something is stored for the key */
  _id?: string;
  key: string;
  /** The value in force; for a row the server ignores, the stored value */
  value: unknown;
  type: ConfigValueType;
  category: ConfigCategory;
  description?: string;
  /** Whether the server acts on it */
  applied: boolean;
  defaultValue?: unknown;
  /** The default is in force: nothing usable is stored */
  isDefault?: boolean;
  /** A value is stored that the setting cannot have, so the default is in force */
  storedValueIgnored?: boolean;
  updatedBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface BackupInfo {
  backupId: string;
  description: string;
  collections: BackupCollection[];
  size: number;
  createdAt: string;
}

export interface RestoreOptions {
  collections: BackupCollection[];
  dropExisting: boolean;
}

/** Sent with HTTP 200 even when some or all collections failed */
export interface RestoreResult {
  backupId: string;
  status: 'completed' | 'partial' | 'failed';
  collectionsRestored: BackupCollection[];
  collectionsFailed: BackupCollection[];
  totalDocuments: number;
}
