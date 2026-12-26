import { createReadStream } from 'fs';
import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import readline from 'readline';
import mongoose, { FilterQuery, Model, Types } from 'mongoose';
import User, {
  IUser,
  IUserDocument,
  SENSITIVE_USER_FIELDS,
  maskEmail,
} from '../models/user.model';
import Link, { ILinkDocument, LinkFlagReason } from '../models/link.model';
import Analytics from '../models/analytics.model';
import Payment, { IPayment, IPaymentDocument } from '../models/payment.model';
import '../models/plan.model'; // Registers the Plan model used by populate('planId')
import Domain from '../models/domain.model';
import Folder from '../models/folder.model';
import LinkShare from '../models/linkShare.model';
import { Webhook, WebhookDelivery } from '../models/webhook.model';
import AuditLog, {
  AuditEventType,
  AuditTargetType,
  IAuditLogDocument,
} from '../models/auditLog.model';
import Ticket, {
  ITicketDocument,
  MAX_TICKET_RESPONSES,
  TicketCategory,
  TicketPriority,
  TicketStatus,
} from '../models/ticket.model';
import SystemConfig, {
  CONFIG_KEY_PATTERN,
  ConfigCategory,
  ConfigOptions,
  ConfigValueType,
  ISystemConfig,
} from '../models/systemConfig.model';
import { authService } from './auth.service';
import { CacheService } from './cache.service';
import { invalidateDomainHostCache } from './domainHost.service';
import { GRACE_PERIOD_DAYS, getEffectivePlan } from './planSeed.service';
import { UsageStatistics, subscriptionService } from './subscription.service';
import {
  SETTING_DEFINITIONS,
  SETTING_ERROR,
  SettingDefinition,
  getSettingDefinition,
  systemSettings,
} from './systemSettings.service';
import { disconnectUser } from './websocket.service';
import { getRedisClient } from '../config/redis';
import { PaginatedResponse } from '../types';
import { logger } from '../utils/logger';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../utils/errorHandler';

const { EJSON } = mongoose.mongo.BSON;

export const MAX_PAGE_SIZE = 100;
export const MAX_PAGE = 10000;
export const MAX_BULK_USERS = 100;
export const MAX_ANALYTICS_RANGE_DAYS = 366;
export const LINK_FLAG_REASONS: readonly LinkFlagReason[] = [
  'spam',
  'malware',
  'phishing',
  'adult',
  'illegal',
  'other',
];

const DEFAULT_PAGE_SIZE = 20;
const MAX_SEARCH_LENGTH = 100;
const QUERY_TIMEOUT_MS = 15000;
const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH_SIZE = 500;

export const BACKUP_COLLECTIONS = [
  'users',
  'links',
  'analytics',
  'payments',
  'tickets',
  'system_configs',
  'audit_logs',
] as const;

export const BACKUP_ID_PATTERN = /^backup_\d{1,16}_[a-z0-9]{1,32}$/;

const MAX_BACKUPS = 20;
const DEFAULT_MAX_BACKUP_BYTES = 1024 * 1024 * 1024; // 1 GB
const MAX_MANIFEST_BYTES = 64 * 1024;
const WRITE_BUFFER_CHARS = 1024 * 1024;

export type BackupCollection = (typeof BACKUP_COLLECTIONS)[number];

const BACKUP_MODELS = {
  users: User,
  links: Link,
  analytics: Analytics,
  payments: Payment,
  tickets: Ticket,
  system_configs: SystemConfig,
  audit_logs: AuditLog,
} as unknown as Record<BackupCollection, Model<unknown>>;

/**
 * Credentials that never leave the database. A restore keeps whatever value the
 * live document currently has for these fields.
 */
const CREDENTIAL_FIELDS: Partial<Record<BackupCollection, readonly string[]>> = {
  users: [
    'password',
    'refreshToken',
    'sessions',
    'emailVerificationToken',
    'emailVerificationExpires',
    'resetPasswordToken',
    'resetPasswordExpires',
    'twoFactorSecret',
  ],
  links: ['password'],
};

// Marks links whose password hash was left out of a backup file
const PASSWORD_MARKER = '__passwordProtected';

/** Where an admin request came from, recorded in the audit log */
export interface AuditContext {
  ipAddress?: string;
  userAgent?: string;
}

interface PageOptions {
  page?: number;
  limit?: number;
}

export interface UserFilters extends PageOptions {
  search?: string;
  role?: IUser['role'];
  planType?: IUser['plan']['type'];
  isBanned?: boolean;
}

export interface LinkFilters extends PageOptions {
  search?: string;
  isFlagged?: boolean;
  flagReason?: LinkFlagReason;
  isActive?: boolean;
  userId?: string;
}

export interface DateRange {
  startDate?: Date;
  endDate?: Date;
}

export interface PaymentFilters extends PageOptions, DateRange {
  status?: IPayment['status'];
  userId?: string;
}

export interface AuditLogFilters extends PageOptions, DateRange {
  event?: AuditEventType;
  performedBy?: string;
  targetType?: AuditTargetType;
  targetId?: string;
}

export interface TicketFilters extends PageOptions {
  status?: TicketStatus;
  priority?: TicketPriority;
  category?: TicketCategory;
  assignedTo?: string;
}

export interface TicketUpdate {
  status?: TicketStatus;
  priority?: TicketPriority;
  assignedTo?: string;
  adminResponse?: string;
}

export interface BulkBanResult {
  successCount: number;
  failedCount: number;
  errors: Array<{ userId: string; message: string }>;
}

export interface SystemStats {
  users: {
    total: number;
    active: number;
    banned: number;
    newLast30Days: number;
    byPlan: Record<IUser['plan']['type'], number>;
  };
  links: { total: number; active: number; flagged: number; newLast30Days: number };
  clicks: { total: number; last30Days: number };
  tickets: Record<TicketStatus, number>;
}

export interface RevenueStats {
  totalRevenue: number;
  transactionCount: number;
  averageTransaction: number;
  currency: string;
  byCurrency: Array<{ currency: string; totalRevenue: number; transactionCount: number }>;
}

interface CountByKey {
  key: string;
  count: number;
}

export interface PlatformAnalytics {
  startDate: Date;
  endDate: Date;
  totalClicks: number;
  newUsers: number;
  newLinks: number;
  clicksByDate: Array<{ date: string; count: number }>;
  topLinks: Array<{ linkId: string; slug: string | null; count: number }>;
  topCountries: CountByKey[];
  devices: CountByKey[];
  referrers: CountByKey[];
}

export interface SystemHealth {
  status: 'healthy' | 'degraded';
  uptimeSeconds: number;
  nodeVersion: string;
  memory: { rssBytes: number; heapUsedBytes: number; heapTotalBytes: number };
  database: { connected: boolean; latencyMs: number | null };
  redis: { connected: boolean; latencyMs: number | null };
  cache: ReturnType<typeof CacheService.getMetrics>;
}

export interface BackupResult {
  backupId: string;
  status: 'completed';
  description: string;
  collections: BackupCollection[];
  filePath: string;
  size: number;
  createdAt: Date;
}

export type BackupInfo = Omit<BackupResult, 'status'>;

export interface RestoreOptions {
  collections?: BackupCollection[];
  dropExisting?: boolean;
}

export interface RestoreResult {
  backupId: string;
  status: 'completed' | 'partial' | 'failed';
  collectionsRestored: BackupCollection[];
  collectionsFailed: BackupCollection[];
  totalDocuments: number;
}

interface BackupFileInfo {
  documents: number;
  bytes: number;
  sha256: string;
}

interface BackupManifest {
  version: 1;
  backupId: string;
  description: string;
  createdAt: string;
  createdBy: string;
  collections: BackupCollection[];
  files: Partial<Record<BackupCollection, BackupFileInfo>>;
}

type RawDocument = Record<string, unknown> & { _id: Types.ObjectId };

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const roundMoney = (amount: number): number => Math.round(amount * 100) / 100;

const toObjectId = (id: string, label: string): Types.ObjectId => {
  if (typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id)) {
    throw new ValidationError(`Invalid ${label} ID format`);
  }
  return new Types.ObjectId(id);
};

const buildSearch = (search: string): RegExp =>
  new RegExp(escapeRegex(search.slice(0, MAX_SEARCH_LENGTH)), 'i');

const buildDateFilter = ({ startDate, endDate }: DateRange): { $gte?: Date; $lte?: Date } | null => {
  if (startDate && endDate && startDate > endDate) {
    throw new ValidationError('Start date must be before end date');
  }
  if (!startDate && !endDate) return null;
  return { ...(startDate && { $gte: startDate }), ...(endDate && { $lte: endDate }) };
};

const isMissingFileError = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException)?.code === 'ENOENT';

/**
 * Copies of usage and plan limits on the user record that nothing keeps up to date.
 * What an account uses and may use is measured, not read from them.
 */
const UNMAINTAINED_QUOTA_FIELDS = [
  'clicksTracked',
  'domainsUsed',
  'linksLimit',
  'clicksLimit',
  'domainsLimit',
]
  .map((field) => `-quota.${field}`)
  .join(' ');

type PlanInForce = ReturnType<typeof getEffectivePlan>['tier'];

/** The plan types that are paid for; an account on any other type is on the free plan */
const PAID_PLAN_TYPES: ReadonlyArray<IUser['plan']['type']> = ['pro', 'business', 'enterprise'];

/**
 * An account as its JSON gives it: the record without credentials. `plan` is the plan
 * on record, which may be a paid one whose access has ended.
 */
type UserRecord = Record<string, unknown> & Pick<IUser, 'email' | 'name' | 'role' | 'plan'>;

/** One account in the list of the admin console: the account record, and the plan in force */
export type AdminUserRow = UserRecord & {
  /** The plan in force: free once the access of a paid plan has ended */
  effectivePlan: { type: PlanInForce; isExpired: boolean };
};

/**
 * The end dates up to which access to a paid plan has ended, as getEffectivePlan
 * judges it: at the end date, and for a renewing plan after the grace period
 */
const accessEndedBy = (now: Date): { ended: Date; endedIfRenewing: Date } => ({
  ended: now,
  endedIfRenewing: new Date(now.getTime() - GRACE_PERIOD_DAYS * DAY_MS),
});

/** The accounts whose plan in force is the given one */
const planInForceQuery = (planType: PlanInForce, now: Date): FilterQuery<IUserDocument> => {
  const { ended, endedIfRenewing } = accessEndedBy(now);
  if (planType === 'free') {
    return {
      $or: [
        { 'plan.type': { $nin: PAID_PLAN_TYPES } },
        { 'plan.autoRenew': { $ne: true }, 'plan.endDate': { $lte: ended } },
        { 'plan.endDate': { $lte: endedIfRenewing } },
      ],
    };
  }
  return {
    'plan.type': planType,
    $or: [
      // Without an end date, access does not end
      { 'plan.endDate': null },
      { 'plan.endDate': { $gt: ended } },
      { 'plan.autoRenew': true, 'plan.endDate': { $gt: endedIfRenewing } },
    ],
  };
};

/** The plan in force of each account, for use in an aggregation */
const planInForceExpression = (now: Date): Record<string, unknown> => {
  const { ended, endedIfRenewing } = accessEndedBy(now);
  const endDate = { $ifNull: ['$plan.endDate', null] };
  const hasAccess = {
    $or: [
      { $eq: [endDate, null] },
      { $gt: [endDate, { $cond: [{ $eq: ['$plan.autoRenew', true] }, endedIfRenewing, ended] }] },
    ],
  };
  return {
    $cond: [{ $and: [{ $in: ['$plan.type', PAID_PLAN_TYPES] }, hasAccess] }, '$plan.type', 'free'],
  };
};

/** One account as the admin console shows it */
export interface AdminUserDetail {
  user: IUserDocument;
  /** Totals over all time */
  stats: { links: number; clicks: number };
  plan: {
    /** The plan in force: free once the access of a paid plan has ended */
    type: PlanInForce;
    /** The plan on the account record */
    storedType: string;
    isExpired: boolean;
    startDate: Date | null;
    /** When the paid period ends, or ended */
    endDate: Date | null;
    autoRenew: boolean;
  };
  /** Use in the running period against the limits of the plan in force; -1 is no limit */
  usage: Omit<UsageStatistics, 'plan'>;
}

/** One row of the settings store, as the admin console sees it */
export interface SettingEntry {
  /** Absent while nothing is stored for the setting */
  _id?: string;
  key: string;
  /** The value in force */
  value: unknown;
  type: ConfigValueType;
  category: ConfigCategory;
  description?: string;
  /** Whether the server acts on it. Rows kept from earlier versions have no effect. */
  applied: boolean;
  defaultValue?: unknown;
  /** No usable value is stored, so the default is in force */
  isDefault?: boolean;
  /** A value is stored that the setting cannot have */
  storedValueIgnored?: boolean;
  updatedBy?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

type StoredConfig = ISystemConfig & { _id: Types.ObjectId };

const SETTING_KEYS = SETTING_DEFINITIONS.map((definition) => definition.key);

const CONFIG_NOT_FOUND = 'CONFIG_NOT_FOUND';

const withCode = <T extends { code?: string }>(error: T, code: string): T => {
  error.code = code;
  return error;
};

/**
 * A setting the server applies, with what is stored for it; or, without a definition,
 * a stored row that nothing reads.
 */
function toSettingEntry(definition: SettingDefinition, stored?: StoredConfig | null): SettingEntry;
function toSettingEntry(definition: undefined, stored: StoredConfig): SettingEntry;
function toSettingEntry(
  definition: SettingDefinition | undefined,
  stored?: StoredConfig | null
): SettingEntry {
  const record = stored && {
    _id: String(stored._id),
    updatedBy: stored.updatedBy && String(stored.updatedBy),
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
  };

  if (!definition) {
    const { key, value, type, category, description } = stored as StoredConfig;
    return { ...record, key, value, type, category, description, applied: false };
  }

  let value = definition.defaultValue;
  let isDefault = true;
  if (stored) {
    try {
      value = definition.parse(stored.value);
      isDefault = false;
    } catch {
      // Stored by an earlier version; the default applies until it is replaced
    }
  }

  return {
    ...record,
    key: definition.key,
    value,
    type: definition.type,
    category: definition.category,
    description: definition.description,
    applied: true,
    defaultValue: definition.defaultValue,
    isDefault,
    ...(stored && isDefault && { storedValueIgnored: true }),
  };
}

/**
 * Admin Service
 * User, link, ticket and configuration administration, statistics and backups.
 *
 * Every method that takes `adminUserId` confirms against the database that the
 * user is a current, non-banned admin. Finer-grained permissions
 * (ADMIN_PERMISSION_SETS) are enforced by the admin routes.
 */
export class AdminService {
  // Backups and restores must not overlap within this process
  private backupOperationRunning = false;

  // ==================== Users ====================

  /**
   * Get all users with filters and pagination. Each row carries the plan in force next
   * to the plan on record, and filtering by plan goes by the plan in force: an account
   * whose paid plan has ended is listed under Free, as its own page shows it.
   */
  async getAllUsers(
    adminUserId: string,
    filters: UserFilters = {}
  ): Promise<PaginatedResponse<AdminUserRow>> {
    await this.assertAdmin(adminUserId);

    // One moment for the filter and for the rows, so that they cannot disagree
    const now = new Date();
    const query: FilterQuery<IUserDocument> = {};
    if (filters.search) {
      const search = buildSearch(filters.search);
      query.$or = [{ email: search }, { name: search }];
    }
    if (filters.role) query.role = filters.role;
    if (filters.planType) query.$and = [planInForceQuery(filters.planType, now)];
    if (filters.isBanned !== undefined) {
      query.isBanned = filters.isBanned ? true : { $ne: true };
    }

    const page = await this.paginate(filters, User.countDocuments(query), (skip, limit) =>
      User.find(query)
        .select(SENSITIVE_USER_FIELDS)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .maxTimeMS(QUERY_TIMEOUT_MS)
    );

    return {
      ...page,
      data: page.data.map((user): AdminUserRow => {
        // Worked out from the account itself: nothing more is read per row
        const { tier, isExpired } = getEffectivePlan(user, now);
        return {
          ...(user.toJSON() as unknown as UserRecord),
          effectivePlan: { type: tier, isExpired },
        };
      }),
    };
  }

  /**
   * Get one user together with their link totals, the plan in force and what they use
   * of it. Usage is measured the way the account's own usage page measures it.
   */
  async getUserById(adminUserId: string, userId: string): Promise<AdminUserDetail> {
    await this.assertAdmin(adminUserId);

    const id = toObjectId(userId, 'user');
    const [user, totals] = await Promise.all([
      User.findById(id).select(`${SENSITIVE_USER_FIELDS} ${UNMAINTAINED_QUOTA_FIELDS}`),
      Link.aggregate<{ links: number; clicks: number }>([
        { $match: { userId: id } },
        { $group: { _id: null, links: { $sum: 1 }, clicks: { $sum: '$clicks' } } },
      ]).option({ maxTimeMS: QUERY_TIMEOUT_MS }),
    ]);

    if (!user) {
      throw new NotFoundError('User not found');
    }

    const { plan: _tier, ...usage } = await subscriptionService.getUsageStatistics(String(id));
    const { tier, isExpired } = getEffectivePlan(user);

    return {
      user,
      stats: { links: totals[0]?.links ?? 0, clicks: totals[0]?.clicks ?? 0 },
      plan: {
        type: tier,
        storedType: user.plan?.type ?? 'free',
        isExpired,
        startDate: user.plan?.startDate ?? null,
        endDate: user.plan?.endDate ?? null,
        autoRenew: Boolean(user.plan?.autoRenew),
      },
      usage,
    };
  }

  /**
   * Ban a user and end all their sessions
   */
  async banUser(
    adminUserId: string,
    userId: string,
    reason: string,
    context?: AuditContext
  ): Promise<IUserDocument> {
    await this.assertAdmin(adminUserId);

    const banReason = this.requireText(reason, 'Ban reason', 500);
    const user = await this.findManageableUser(adminUserId, userId, 'ban');

    if (user.isBanned) {
      throw new ConflictError('User is already banned');
    }

    user.isBanned = true;
    user.banReason = banReason;
    user.bannedAt = new Date();
    user.bannedBy = new Types.ObjectId(adminUserId);
    await user.save();

    // Evicted first, so that a disconnected client cannot reconnect from the cache
    await this.clearAuthCache();
    this.closeSockets(userId, 'Account suspended');
    const sessionsRevoked = await this.revokeSessions(userId);
    await this.clearUserLinkCache(userId);
    await this.recordAudit(
      adminUserId,
      'USER_BANNED',
      'user',
      userId,
      { reason: banReason, sessionsRevoked },
      context
    );
    logger.info(`User ${userId} banned by admin ${adminUserId}`);

    return user;
  }

  /**
   * Lift a user's ban
   */
  async unbanUser(
    adminUserId: string,
    userId: string,
    context?: AuditContext
  ): Promise<IUserDocument> {
    await this.assertAdmin(adminUserId);

    const user = await User.findById(toObjectId(userId, 'user')).select(SENSITIVE_USER_FIELDS);
    if (!user) {
      throw new NotFoundError('User not found');
    }
    if (!user.isBanned) {
      throw new ConflictError('User is not banned');
    }

    const previousReason = user.banReason;
    user.isBanned = false;
    user.banReason = undefined;
    user.bannedAt = undefined;
    user.bannedBy = undefined;
    await user.save();

    await this.clearUserLinkCache(userId);
    await this.recordAudit(adminUserId, 'USER_UNBANNED', 'user', userId, { previousReason }, context);
    logger.info(`User ${userId} unbanned by admin ${adminUserId}`);

    return user;
  }

  /**
   * Ban several users. Users that cannot be banned are reported, not fatal.
   */
  async bulkBanUsers(
    adminUserId: string,
    userIds: string[],
    reason: string,
    context?: AuditContext
  ): Promise<BulkBanResult> {
    await this.assertAdmin(adminUserId);
    this.requireText(reason, 'Ban reason', 500);

    const uniqueIds = [...new Set(userIds)];
    if (uniqueIds.length === 0) {
      throw new ValidationError('At least one user ID is required');
    }
    if (uniqueIds.length > MAX_BULK_USERS) {
      throw new ValidationError(`Cannot ban more than ${MAX_BULK_USERS} users at once`);
    }

    const errors: BulkBanResult['errors'] = [];
    for (const userId of uniqueIds) {
      try {
        await this.banUser(adminUserId, userId, reason, context);
      } catch (error) {
        logger.warn(`Bulk ban: could not ban user ${userId}`);
        const expected =
          error instanceof ValidationError ||
          error instanceof NotFoundError ||
          error instanceof ForbiddenError ||
          error instanceof ConflictError;
        errors.push({ userId, message: expected ? error.message : 'Unexpected error' });
      }
    }

    return {
      successCount: uniqueIds.length - errors.length,
      failedCount: errors.length,
      errors,
    };
  }

  /**
   * Permanently delete a user and the data they own. Payments are kept as
   * financial records.
   */
  async deleteUser(adminUserId: string, userId: string, context?: AuditContext): Promise<void> {
    await this.assertAdmin(adminUserId);

    const user = await this.findManageableUser(adminUserId, userId, 'delete');
    const ownerId = user._id as Types.ObjectId;

    await this.revokeSessions(userId);

    // The user goes last, so a failure part-way can be retried
    let deletedLinks = 0;
    for (;;) {
      const links = await Link.find({ userId: ownerId }).select('slug').limit(BATCH_SIZE).lean();
      if (links.length === 0) break;

      const linkIds = links.map((link) => link._id as Types.ObjectId);
      await Promise.all([
        Analytics.deleteMany({ linkId: { $in: linkIds } }),
        LinkShare.deleteMany({ linkId: { $in: linkIds } }),
      ]);
      await Link.deleteMany({ _id: { $in: linkIds } });
      await Promise.all(links.map((link) => this.clearLinkCache(String(link._id), link.slug)));
      deletedLinks += links.length;
    }

    const webhookIds = await Webhook.distinct('_id', { userId: ownerId });
    await WebhookDelivery.deleteMany({ webhookId: { $in: webhookIds } });
    await Promise.all([
      Webhook.deleteMany({ userId: ownerId }),
      Analytics.deleteMany({ userId: ownerId }),
      LinkShare.deleteMany({ $or: [{ ownerId }, { sharedWithUserId: ownerId }] }),
      Folder.deleteMany({ userId: ownerId }),
      Domain.deleteMany({ userId: ownerId }),
      Ticket.deleteMany({ userId: ownerId }),
    ]);
    invalidateDomainHostCache();
    await User.deleteOne({ _id: ownerId });

    await CacheService.invalidateUserLinksCache(userId);
    await CacheService.invalidateUserAnalyticsCache(userId);
    // Again, in case a request cached the user while their data was being deleted
    await this.clearAuthCache();
    this.closeSockets(userId, 'Account deleted');
    await this.recordAudit(
      adminUserId,
      'USER_DELETED',
      'user',
      userId,
      { email: maskEmail(user.email), deletedLinks },
      context
    );
    logger.info(`User ${userId} deleted by admin ${adminUserId}`);
  }

  // ==================== Statistics ====================

  /**
   * Get platform-wide totals for the overview page
   */
  async getSystemStats(adminUserId: string): Promise<SystemStats> {
    await this.assertAdmin(adminUserId);

    const since = new Date(Date.now() - 30 * DAY_MS);
    const [
      totalUsers,
      bannedUsers,
      newUsers,
      planCounts,
      activeLinks,
      flaggedLinks,
      newLinks,
      linkTotals,
      recentClicks,
      ticketCounts,
    ] = await Promise.all([
      User.countDocuments(),
      User.countDocuments({ isBanned: true }),
      User.countDocuments({ createdAt: { $gte: since } }),
      // By the plan in force, as the list of users filters them
      User.aggregate<{ _id: IUser['plan']['type']; count: number }>([
        { $group: { _id: planInForceExpression(new Date()), count: { $sum: 1 } } },
      ]),
      Link.countDocuments({ isActive: true }),
      Link.countDocuments({ 'moderation.isFlagged': true }),
      Link.countDocuments({ createdAt: { $gte: since } }),
      Link.aggregate<{ links: number; clicks: number }>([
        { $group: { _id: null, links: { $sum: 1 }, clicks: { $sum: '$clicks' } } },
      ]),
      Analytics.countDocuments({ timestamp: { $gte: since } }),
      Ticket.aggregate<{ _id: TicketStatus; count: number }>([
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
    ]);

    const byPlan: SystemStats['users']['byPlan'] = { free: 0, pro: 0, business: 0, enterprise: 0 };
    planCounts.forEach(({ _id, count }) => {
      if (_id in byPlan) byPlan[_id] = count;
    });

    const tickets: SystemStats['tickets'] = { open: 0, in_progress: 0, resolved: 0, closed: 0 };
    ticketCounts.forEach(({ _id, count }) => {
      if (_id in tickets) tickets[_id] = count;
    });

    return {
      users: {
        total: totalUsers,
        active: totalUsers - bannedUsers,
        banned: bannedUsers,
        newLast30Days: newUsers,
        byPlan,
      },
      links: {
        total: linkTotals[0]?.links ?? 0,
        active: activeLinks,
        flagged: flaggedLinks,
        newLast30Days: newLinks,
      },
      clicks: { total: linkTotals[0]?.clicks ?? 0, last30Days: recentClicks },
      tickets,
    };
  }

  /**
   * Get revenue from completed payments. Amounts in different currencies are
   * never added together: the headline figures cover `currency` only.
   */
  async getRevenueStats(
    adminUserId: string,
    options: DateRange & { currency?: string } = {}
  ): Promise<RevenueStats> {
    await this.assertAdmin(adminUserId);

    const currency = (options.currency ?? 'USD').toUpperCase();
    const createdAt = buildDateFilter(options);
    const totals = await Payment.aggregate<{ _id: string; total: number; count: number }>([
      { $match: { status: 'completed', ...(createdAt && { createdAt }) } },
      { $group: { _id: '$currency', total: { $sum: '$amount' }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]).option({ maxTimeMS: QUERY_TIMEOUT_MS });

    const selected = totals.find((entry) => entry._id === currency);
    const total = selected?.total ?? 0;
    const count = selected?.count ?? 0;

    return {
      totalRevenue: roundMoney(total),
      transactionCount: count,
      averageTransaction: count > 0 ? roundMoney(total / count) : 0,
      currency,
      byCurrency: totals.map((entry) => ({
        currency: entry._id,
        totalRevenue: roundMoney(entry.total),
        transactionCount: entry.count,
      })),
    };
  }

  /**
   * Get click analytics across all links (default: last 30 days)
   */
  async getPlatformAnalytics(
    adminUserId: string,
    options: DateRange = {}
  ): Promise<PlatformAnalytics> {
    await this.assertAdmin(adminUserId);

    const endDate = options.endDate ?? new Date();
    const startDate = options.startDate ?? new Date(endDate.getTime() - 30 * DAY_MS);
    const range = buildDateFilter({ startDate, endDate });
    if (endDate.getTime() - startDate.getTime() > MAX_ANALYTICS_RANGE_DAYS * DAY_MS) {
      throw new ValidationError(`Date range cannot exceed ${MAX_ANALYTICS_RANGE_DAYS} days`);
    }

    const topValues = async (field: string): Promise<CountByKey[]> => {
      const rows = await Analytics.aggregate<{ _id: string | null; count: number }>([
        { $match: { timestamp: range } },
        { $group: { _id: `$${field}`, count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } },
        { $limit: 10 },
      ]).option({ maxTimeMS: QUERY_TIMEOUT_MS });
      return rows.map((row) => ({ key: row._id ?? 'unknown', count: row.count }));
    };

    const [clicksByDate, topLinks, topCountries, devices, referrers, newUsers, newLinks] =
      await Promise.all([
        Analytics.aggregate<{ date: string; count: number }>([
          { $match: { timestamp: range } },
          {
            $group: {
              _id: { $dateToString: { format: '%Y-%m-%d', date: '$timestamp' } },
              count: { $sum: 1 },
            },
          },
          { $sort: { _id: 1 } },
          { $project: { _id: 0, date: '$_id', count: 1 } },
        ]).option({ maxTimeMS: QUERY_TIMEOUT_MS }),
        Analytics.aggregate<{ _id: Types.ObjectId; count: number }>([
          { $match: { timestamp: range } },
          { $group: { _id: '$linkId', count: { $sum: 1 } } },
          { $sort: { count: -1, _id: 1 } },
          { $limit: 10 },
        ]).option({ maxTimeMS: QUERY_TIMEOUT_MS }),
        topValues('location.countryCode'),
        topValues('device.type'),
        topValues('referrer.type'),
        User.countDocuments({ createdAt: range }),
        Link.countDocuments({ createdAt: range }),
      ]);

    const links = await Link.find({ _id: { $in: topLinks.map((entry) => entry._id) } })
      .select('slug')
      .lean();
    const slugs = new Map(links.map((link) => [String(link._id), link.slug]));

    return {
      startDate,
      endDate,
      totalClicks: clicksByDate.reduce((sum, day) => sum + day.count, 0),
      newUsers,
      newLinks,
      clicksByDate,
      topLinks: topLinks.map((entry) => ({
        linkId: String(entry._id),
        slug: slugs.get(String(entry._id)) ?? null,
        count: entry.count,
      })),
      topCountries,
      devices,
      referrers,
    };
  }

  /**
   * Get payments with filters and pagination
   */
  async getPayments(
    adminUserId: string,
    filters: PaymentFilters = {}
  ): Promise<PaginatedResponse<IPaymentDocument>> {
    await this.assertAdmin(adminUserId);

    const query: FilterQuery<IPaymentDocument> = {};
    if (filters.status) query.status = filters.status;
    if (filters.userId) query.userId = toObjectId(filters.userId, 'user');
    const createdAt = buildDateFilter(filters);
    if (createdAt) query.createdAt = createdAt;

    return this.paginate(filters, Payment.countDocuments(query), (skip, limit) =>
      Payment.find(query)
        .select('-metadata')
        .populate('userId', 'name email')
        .populate('planId', 'name tier')
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
    );
  }

  /**
   * Check the process and the services it depends on
   */
  async getSystemHealth(adminUserId: string): Promise<SystemHealth> {
    await this.assertAdmin(adminUserId);

    const measure = async (
      ping: () => Promise<unknown> | undefined
    ): Promise<{ connected: boolean; latencyMs: number | null }> => {
      try {
        const startTime = Date.now();
        const reply = await ping();
        return reply
          ? { connected: true, latencyMs: Date.now() - startTime }
          : { connected: false, latencyMs: null };
      } catch (error) {
        logger.warn('Health check ping failed:', error);
        return { connected: false, latencyMs: null };
      }
    };

    const [database, redis] = await Promise.all([
      measure(() => mongoose.connection.db?.admin().ping()),
      measure(() => getRedisClient()?.ping()),
    ]);
    const memory = process.memoryUsage();

    return {
      // Redis is optional: the app runs without it, just slower
      status: database.connected && redis.connected ? 'healthy' : 'degraded',
      uptimeSeconds: Math.floor(process.uptime()),
      nodeVersion: process.version,
      memory: {
        rssBytes: memory.rss,
        heapUsedBytes: memory.heapUsed,
        heapTotalBytes: memory.heapTotal,
      },
      database,
      redis,
      cache: CacheService.getMetrics(),
    };
  }

  // ==================== Links ====================

  /**
   * Get all links with filters and pagination
   */
  async getAllLinks(
    adminUserId: string,
    filters: LinkFilters = {}
  ): Promise<PaginatedResponse<ILinkDocument>> {
    await this.assertAdmin(adminUserId);

    const query: FilterQuery<ILinkDocument> = {};
    if (filters.search) {
      const search = buildSearch(filters.search);
      query.$or = [{ slug: search }, { originalUrl: search }, { title: search }];
    }
    if (filters.isFlagged !== undefined) {
      query['moderation.isFlagged'] = filters.isFlagged ? true : { $ne: true };
    }
    if (filters.flagReason) query['moderation.flagReason'] = filters.flagReason;
    if (filters.isActive !== undefined) query.isActive = filters.isActive;
    if (filters.userId) query.userId = toObjectId(filters.userId, 'user');

    return this.paginate(filters, Link.countDocuments(query), (skip, limit) =>
      Link.find(query)
        .populate('userId', 'name email')
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .maxTimeMS(QUERY_TIMEOUT_MS)
    );
  }

  /**
   * Flag a link for moderation
   */
  async flagLink(
    adminUserId: string,
    linkId: string,
    reason: LinkFlagReason,
    note?: string,
    context?: AuditContext
  ): Promise<ILinkDocument> {
    await this.assertAdmin(adminUserId);

    if (!LINK_FLAG_REASONS.includes(reason)) {
      throw new ValidationError(`Flag reason must be one of: ${LINK_FLAG_REASONS.join(', ')}`);
    }
    if (note && note.length > 500) {
      throw new ValidationError('Flag note cannot exceed 500 characters');
    }

    const link = await this.findLink(linkId);
    link.moderation = {
      isFlagged: true,
      flagReason: reason,
      flagNote: note,
      flaggedAt: new Date(),
      flaggedBy: new Types.ObjectId(adminUserId),
    };
    await link.save();

    await this.clearLinkCache(linkId, link.slug);
    if (link.userId) await CacheService.invalidateUserLinksCache(String(link.userId));
    await this.recordAudit(adminUserId, 'LINK_FLAGGED', 'link', linkId, { reason, note }, context);
    logger.info(`Link ${linkId} flagged by admin ${adminUserId}`);

    return link;
  }

  /**
   * Clear a link's moderation flag
   */
  async unflagLink(
    adminUserId: string,
    linkId: string,
    context?: AuditContext
  ): Promise<ILinkDocument> {
    await this.assertAdmin(adminUserId);

    const link = await this.findLink(linkId);
    if (!link.moderation?.isFlagged) {
      throw new ConflictError('Link is not flagged');
    }

    const previousReason = link.moderation.flagReason;
    link.moderation = {
      isFlagged: false,
      reviewedAt: new Date(),
      reviewedBy: new Types.ObjectId(adminUserId),
    };
    await link.save();

    await this.clearLinkCache(linkId, link.slug);
    if (link.userId) await CacheService.invalidateUserLinksCache(String(link.userId));
    await this.recordAudit(adminUserId, 'LINK_UNFLAGGED', 'link', linkId, { previousReason }, context);
    logger.info(`Link ${linkId} unflagged by admin ${adminUserId}`);

    return link;
  }

  /**
   * Permanently delete a link with its analytics and shares
   */
  async deleteLink(adminUserId: string, linkId: string, context?: AuditContext): Promise<void> {
    await this.assertAdmin(adminUserId);

    // Of two simultaneous requests only one gets the link back, so it is counted once
    const link = await Link.findByIdAndDelete(toObjectId(linkId, 'link'));
    if (!link) {
      throw new NotFoundError('Link not found');
    }
    await this.clearLinkCache(linkId, link.slug);
    if (link.userId) await CacheService.invalidateUserLinksCache(String(link.userId));
    if (link.userId) await CacheService.invalidateUserAnalyticsCache(String(link.userId));
    await Promise.all([
      Analytics.deleteMany({ linkId: link._id }),
      LinkShare.deleteMany({ linkId: link._id }),
    ]);
    // The counter holds the number of ACTIVE links (see LinkService)
    if (link.userId && link.isActive) {
      await User.updateOne(
        { _id: link.userId, 'quota.linksCreated': { $gt: 0 } },
        { $inc: { 'quota.linksCreated': -1 } }
      );
    }

    await this.recordAudit(
      adminUserId,
      'LINK_DELETED',
      'link',
      linkId,
      { slug: link.slug, originalUrl: link.originalUrl.slice(0, 2048), ownerId: link.userId },
      context
    );
    logger.info(`Link ${linkId} deleted by admin ${adminUserId}`);
  }

  // ==================== Audit log ====================

  /**
   * Get audit log entries with filters and pagination
   */
  async getAuditLogs(
    adminUserId: string,
    filters: AuditLogFilters = {}
  ): Promise<PaginatedResponse<IAuditLogDocument>> {
    await this.assertAdmin(adminUserId);

    const query: FilterQuery<IAuditLogDocument> = {};
    if (filters.event) query.event = filters.event;
    if (filters.performedBy) query.performedBy = toObjectId(filters.performedBy, 'performer');
    if (filters.targetType) query.targetType = filters.targetType;
    if (filters.targetId) query.targetId = String(filters.targetId);
    const createdAt = buildDateFilter(filters);
    if (createdAt) query.createdAt = createdAt;

    return this.paginate(filters, AuditLog.countDocuments(query), (skip, limit) =>
      AuditLog.find(query)
        .populate('performedBy', 'name email')
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
    );
  }

  // ==================== System configuration ====================

  /**
   * The settings the server applies, each with the value in force, followed by the
   * rows that earlier versions stored and nothing reads. Optionally for one category.
   */
  async getSystemConfig(adminUserId: string, category?: ConfigCategory): Promise<SettingEntry[]> {
    await this.assertAdmin(adminUserId);

    const [applied, unused] = await Promise.all([
      SystemConfig.find({ key: { $in: SETTING_KEYS } }).lean<StoredConfig[]>(),
      SystemConfig.find({ key: { $nin: SETTING_KEYS } }).limit(1000).lean<StoredConfig[]>(),
    ]);
    const storedByKey = new Map(applied.map((row) => [row.key, row]));

    return [
      ...SETTING_DEFINITIONS.map((definition) =>
        toSettingEntry(definition, storedByKey.get(definition.key))
      ),
      ...unused.map((row) => toSettingEntry(undefined, row)),
    ]
      .filter((entry) => !category || entry.category === category)
      .sort(
        (a, b) => a.category.localeCompare(b.category) || a.key.localeCompare(b.key)
      );
  }

  /**
   * Set one of the settings the server applies. The value must be one the setting can
   * have; its type, category and description are the server's, not the caller's.
   */
  async updateSystemConfig(
    adminUserId: string,
    key: string,
    value: unknown,
    options: Pick<ConfigOptions, 'type'> = {},
    context?: AuditContext
  ): Promise<SettingEntry> {
    await this.assertAdmin(adminUserId);
    const definition = this.getDefinition(key);

    if (!definition) {
      throw withCode(
        new ValidationError(
          `The server has no setting "${key}". The settings are: ${SETTING_KEYS.join(', ')}.`
        ),
        SETTING_ERROR.UNKNOWN
      );
    }
    if (options.type && options.type !== definition.type) {
      throw withCode(
        new ValidationError(`${key} is of type ${definition.type}; its type cannot be changed`),
        SETTING_ERROR.INVALID_VALUE
      );
    }
    const newValue = definition.parse(value);

    const previous = await SystemConfig.findOneAndUpdate(
      { key },
      {
        $set: {
          value: newValue,
          type: definition.type,
          category: definition.category,
          description: definition.description,
          updatedBy: new Types.ObjectId(adminUserId),
        },
      },
      { upsert: true, new: false }
    ).lean<StoredConfig>();
    systemSettings.invalidate();

    await this.recordAudit(
      adminUserId,
      previous ? 'CONFIG_UPDATED' : 'CONFIG_CREATED',
      'config',
      key,
      { ...(previous && { oldValue: previous.value }), newValue },
      context
    );
    logger.info(`Config ${key} updated by admin ${adminUserId}`);

    return toSettingEntry(definition, await SystemConfig.findOne({ key }).lean<StoredConfig>());
  }

  /**
   * Remove what is stored under a key: a setting goes back to its default, and a row
   * that nothing reads is gone.
   * @returns The setting as it is now, or null for a row that nothing read
   */
  async deleteSystemConfig(
    adminUserId: string,
    key: string,
    context?: AuditContext
  ): Promise<SettingEntry | null> {
    await this.assertAdmin(adminUserId);
    const definition = this.getDefinition(key);

    const removed = await SystemConfig.findOneAndDelete({ key }).lean<StoredConfig>();
    if (!removed) {
      throw withCode(new NotFoundError('Nothing is stored for this setting'), CONFIG_NOT_FOUND);
    }
    systemSettings.invalidate();

    await this.recordAudit(
      adminUserId,
      'CONFIG_DELETED',
      'config',
      key,
      { oldValue: removed.value },
      context
    );
    logger.info(`Config ${key} removed by admin ${adminUserId}`);

    return definition ? toSettingEntry(definition) : null;
  }

  /** The setting behind a well-formed key, if the server applies one by that name */
  private getDefinition(key: string): SettingDefinition | undefined {
    if (typeof key !== 'string' || !CONFIG_KEY_PATTERN.test(key)) {
      throw new ValidationError('Invalid config key');
    }
    return getSettingDefinition(key);
  }

  // ==================== Support tickets ====================

  /**
   * Get support tickets with filters and pagination
   */
  async getTickets(
    adminUserId: string,
    filters: TicketFilters = {}
  ): Promise<PaginatedResponse<ITicketDocument>> {
    await this.assertAdmin(adminUserId);

    const query: FilterQuery<ITicketDocument> = {};
    if (filters.status) query.status = filters.status;
    if (filters.priority) query.priority = filters.priority;
    if (filters.category) query.category = filters.category;
    if (filters.assignedTo) query.assignedTo = toObjectId(filters.assignedTo, 'assignee');

    return this.paginate(filters, Ticket.countDocuments(query), (skip, limit) =>
      Ticket.find(query)
        .select('-responses') // The conversation is served by getTicketById
        .populate('userId', 'name email')
        .populate('assignedTo', 'name email')
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
    );
  }

  /**
   * Get one ticket with its conversation
   */
  async getTicketById(adminUserId: string, ticketId: string): Promise<ITicketDocument> {
    await this.assertAdmin(adminUserId);

    const ticket = await Ticket.findById(toObjectId(ticketId, 'ticket'))
      .populate('userId', 'name email')
      .populate('assignedTo', 'name email')
      .populate('responses.respondedBy', 'name email');
    if (!ticket) {
      throw new NotFoundError('Ticket not found');
    }

    return ticket;
  }

  /**
   * Update a ticket. An unassigned ticket is assigned to the admin who handles it.
   */
  async updateTicket(
    adminUserId: string,
    ticketId: string,
    update: TicketUpdate,
    context?: AuditContext
  ): Promise<ITicketDocument> {
    await this.assertAdmin(adminUserId);

    const ticket = await Ticket.findById(toObjectId(ticketId, 'ticket'));
    if (!ticket) {
      throw new NotFoundError('Ticket not found');
    }

    if (update.assignedTo) {
      const assignee = await User.exists({
        _id: toObjectId(update.assignedTo, 'assignee'),
        role: 'admin',
        isBanned: { $ne: true },
      });
      if (!assignee) {
        throw new ValidationError('Tickets can only be assigned to an active admin');
      }
    }

    const previousStatus = ticket.status;
    if (update.status) {
      ticket.status = update.status;
      if (update.status === 'resolved' && previousStatus !== 'resolved') {
        ticket.resolvedAt = new Date();
      } else if (update.status === 'open' || update.status === 'in_progress') {
        ticket.resolvedAt = undefined;
      }
    }
    if (update.priority) ticket.priority = update.priority;
    if (update.assignedTo || !ticket.assignedTo) {
      ticket.assignedTo = new Types.ObjectId(update.assignedTo ?? adminUserId);
    }
    if (update.adminResponse) {
      if (ticket.responses.length >= MAX_TICKET_RESPONSES) {
        throw new ConflictError('This ticket has reached its response limit');
      }
      ticket.responses.push({
        message: update.adminResponse,
        respondedBy: new Types.ObjectId(adminUserId),
        isAdmin: true,
        createdAt: new Date(),
      });
    }
    await ticket.save();

    await this.recordAudit(
      adminUserId,
      'TICKET_UPDATED',
      'ticket',
      ticketId,
      {
        previousStatus,
        status: ticket.status,
        priority: ticket.priority,
        assignedTo: ticket.assignedTo,
        responded: Boolean(update.adminResponse),
      },
      context
    );

    return ticket;
  }

  // ==================== Backups ====================

  /**
   * Write a backup of the core collections to BACKUP_DIRECTORY.
   * Password hashes, tokens and 2FA secrets are left out (CREDENTIAL_FIELDS).
   */
  async createBackup(
    adminUserId: string,
    description = '',
    context?: AuditContext
  ): Promise<BackupResult> {
    await this.assertAdmin(adminUserId);
    if (description.length > 500) {
      throw new ValidationError('Backup description cannot exceed 500 characters');
    }

    return this.runBackupOperation(async () => {
      if ((await this.listBackups()).length >= MAX_BACKUPS) {
        throw new ConflictError(
          `The limit of ${MAX_BACKUPS} backups has been reached. Delete an old backup first.`
        );
      }

      const createdAt = new Date();
      const backupId = `backup_${createdAt.getTime()}_${crypto.randomBytes(6).toString('hex')}`;
      const filePath = this.resolveBackupPath(backupId);
      await fs.mkdir(this.getBackupRoot(), { recursive: true, mode: 0o700 });
      await fs.mkdir(filePath, { mode: 0o700 });

      let size = 0;
      try {
        const files: BackupManifest['files'] = {};
        for (const collection of BACKUP_COLLECTIONS) {
          const info = await this.exportCollection(
            collection,
            path.join(filePath, `${collection}.json`),
            this.getMaxBackupBytes() - size
          );
          files[collection] = info;
          size += info.bytes;
        }

        // Written last: a directory without a manifest is an incomplete backup
        const manifest: BackupManifest = {
          version: 1,
          backupId,
          description,
          createdAt: createdAt.toISOString(),
          createdBy: adminUserId,
          collections: [...BACKUP_COLLECTIONS],
          files,
        };
        const manifestJson = JSON.stringify(manifest, null, 2);
        await fs.writeFile(path.join(filePath, 'manifest.json'), manifestJson, { mode: 0o600 });
      } catch (error) {
        await fs.rm(filePath, { recursive: true, force: true });
        throw error;
      }

      await this.recordAudit(
        adminUserId,
        'BACKUP_CREATED',
        'backup',
        backupId,
        { description, size },
        context
      );
      logger.info(`Backup ${backupId} created by admin ${adminUserId}`);

      return {
        backupId,
        status: 'completed',
        description,
        collections: [...BACKUP_COLLECTIONS],
        filePath,
        size,
        createdAt,
      };
    });
  }

  /**
   * List complete backups, newest first
   */
  async listBackups(): Promise<BackupInfo[]> {
    let entries: string[];
    try {
      entries = await fs.readdir(this.getBackupRoot());
    } catch (error) {
      if (isMissingFileError(error)) return [];
      throw error;
    }

    const backups: BackupInfo[] = [];
    for (const backupId of entries.filter((entry) => BACKUP_ID_PATTERN.test(entry))) {
      try {
        const manifest = await this.readManifest(backupId);
        backups.push({
          backupId,
          description: manifest.description,
          collections: manifest.collections,
          filePath: this.resolveBackupPath(backupId),
          size: Object.values(manifest.files).reduce((sum, file) => sum + file.bytes, 0),
          createdAt: new Date(manifest.createdAt),
        });
      } catch {
        logger.warn(`Skipping incomplete or unreadable backup ${backupId}`);
      }
    }

    return backups.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  /**
   * Restore collections from a backup.
   *
   * Each file is fully verified before its collection is touched. Documents in
   * the backup replace the live ones; `dropExisting` also removes live documents
   * that are not in the backup. Three things are deliberately not rolled back:
   * - live credentials (see CREDENTIAL_FIELDS),
   * - the acting admin's own account, so a restore cannot lock them out,
   * - existing audit log entries, which are append-only.
   */
  async restoreBackup(
    adminUserId: string,
    backupId: string,
    options: RestoreOptions = {},
    context?: AuditContext
  ): Promise<RestoreResult> {
    await this.assertAdmin(adminUserId);

    const { dropExisting = false } = options;
    const requested = [...new Set(options.collections ?? BACKUP_COLLECTIONS)];
    if (requested.length === 0 || !requested.every((name) => BACKUP_COLLECTIONS.includes(name))) {
      throw new ValidationError(`Collections must be among: ${BACKUP_COLLECTIONS.join(', ')}`);
    }

    return this.runBackupOperation(async () => {
      await this.assertBackupExists(backupId);
      const manifest = await this.readManifest(backupId);

      const collectionsRestored: BackupCollection[] = [];
      const collectionsFailed: BackupCollection[] = [];
      let totalDocuments = 0;

      for (const collection of requested) {
        try {
          totalDocuments += await this.importCollection(
            collection,
            path.join(this.resolveBackupPath(backupId), `${collection}.json`),
            manifest.files[collection],
            dropExisting,
            adminUserId
          );
          collectionsRestored.push(collection);
        } catch (error) {
          logger.error(`Restore of ${collection} from ${backupId} failed:`, error);
          collectionsFailed.push(collection);
        }
      }

      // A failed collection may have been partly written, so clear regardless
      await CacheService.clearAllCache();
      await this.clearAuthCache();
      systemSettings.invalidate();

      const status =
        collectionsFailed.length === 0
          ? 'completed'
          : collectionsRestored.length === 0
            ? 'failed'
            : 'partial';
      await this.recordAudit(
        adminUserId,
        'BACKUP_RESTORED',
        'backup',
        backupId,
        { status, dropExisting, collectionsRestored, collectionsFailed, totalDocuments },
        context
      );
      logger.info(`Backup ${backupId} restored by admin ${adminUserId} (${status})`);

      return { backupId, status, collectionsRestored, collectionsFailed, totalDocuments };
    });
  }

  /**
   * Delete a backup from disk
   */
  async deleteBackup(
    adminUserId: string,
    backupId: string,
    context?: AuditContext
  ): Promise<void> {
    await this.assertAdmin(adminUserId);

    await this.runBackupOperation(async () => {
      await this.assertBackupExists(backupId);
      await fs.rm(this.resolveBackupPath(backupId), { recursive: true, force: true });
      await this.recordAudit(adminUserId, 'BACKUP_DELETED', 'backup', backupId, {}, context);
      logger.info(`Backup ${backupId} deleted by admin ${adminUserId}`);
    });
  }

  // ==================== Backup helpers ====================

  private getBackupRoot(): string {
    return path.resolve(process.env.BACKUP_DIRECTORY || './backups');
  }

  private getMaxBackupBytes(): number {
    const configured = Number(process.env.BACKUP_MAX_BYTES);
    return configured > 0 ? configured : DEFAULT_MAX_BACKUP_BYTES;
  }

  /**
   * Turn a backup ID into a path that is guaranteed to be a direct child of the
   * backup directory: the pattern allows no separators or dots.
   */
  private resolveBackupPath(backupId: string): string {
    if (typeof backupId !== 'string' || !BACKUP_ID_PATTERN.test(backupId)) {
      throw new ValidationError('Invalid backup ID');
    }

    const root = this.getBackupRoot();
    const resolved = path.resolve(root, backupId);
    if (path.dirname(resolved) !== root) {
      throw new ValidationError('Invalid backup ID');
    }
    return resolved;
  }

  private async assertBackupExists(backupId: string): Promise<void> {
    const backupPath = this.resolveBackupPath(backupId);
    try {
      // lstat: a symbolic link must not redirect us outside the backup directory
      if ((await fs.lstat(backupPath)).isDirectory()) return;
    } catch (error) {
      if (!isMissingFileError(error)) throw error;
    }
    throw new NotFoundError(`Backup ${backupId} not found`);
  }

  private async runBackupOperation<T>(operation: () => Promise<T>): Promise<T> {
    if (this.backupOperationRunning) {
      throw new ConflictError('Another backup operation is already running');
    }

    this.backupOperationRunning = true;
    try {
      return await operation();
    } finally {
      this.backupOperationRunning = false;
    }
  }

  private async assertRegularFile(filePath: string, maxBytes: number): Promise<void> {
    const stats = await fs.lstat(filePath);
    if (!stats.isFile() || stats.size > maxBytes) {
      throw new ValidationError('Backup file is not a regular file or is too large');
    }
  }

  private async readManifest(backupId: string): Promise<BackupManifest> {
    const manifestPath = path.join(this.resolveBackupPath(backupId), 'manifest.json');
    let manifest: BackupManifest;
    try {
      await this.assertRegularFile(manifestPath, MAX_MANIFEST_BYTES);
      manifest = JSON.parse(await fs.readFile(manifestPath, 'utf-8')) as BackupManifest;
    } catch {
      throw new ValidationError(`Backup ${backupId} has no readable manifest`);
    }

    const valid =
      manifest?.version === 1 &&
      manifest.backupId === backupId &&
      typeof manifest.description === 'string' &&
      !Number.isNaN(Date.parse(manifest.createdAt)) &&
      Array.isArray(manifest.collections) &&
      manifest.collections.every(
        (name) =>
          BACKUP_COLLECTIONS.includes(name) &&
          Number.isInteger(manifest.files?.[name]?.documents) &&
          Number.isInteger(manifest.files?.[name]?.bytes) &&
          typeof manifest.files?.[name]?.sha256 === 'string'
      );
    if (!valid) {
      throw new ValidationError(`Backup ${backupId} has an invalid manifest`);
    }
    return manifest;
  }

  /**
   * Stream a collection to a JSON array with one Extended JSON document per
   * line, so neither export nor import has to hold the collection in memory.
   */
  private async exportCollection(
    collection: BackupCollection,
    filePath: string,
    maxBytes: number
  ): Promise<BackupFileInfo> {
    const credentialFields = CREDENTIAL_FIELDS[collection] ?? [];
    const hash = crypto.createHash('sha256');
    let documents = 0;
    let bytes = 0;
    let buffer = '';

    // 'wx' refuses to overwrite or follow anything already at this path
    const file = await fs.open(filePath, 'wx', 0o600);
    try {
      const flush = async (): Promise<void> => {
        await file.appendFile(buffer);
        buffer = '';
      };
      const writeLine = async (line: string): Promise<void> => {
        const text = `${line}\n`;
        hash.update(text);
        bytes += Buffer.byteLength(text);
        if (bytes > maxBytes) {
          throw new ConflictError('Backup exceeds the maximum backup size (BACKUP_MAX_BYTES)');
        }
        buffer += text;
        if (buffer.length >= WRITE_BUFFER_CHARS) await flush();
      };

      await writeLine('[');
      const cursor = BACKUP_MODELS[collection].collection.find({}, { batchSize: BATCH_SIZE });
      for await (const doc of cursor) {
        const record: Record<string, unknown> = { ...doc };
        if (collection === 'links' && record.password) record[PASSWORD_MARKER] = true;
        credentialFields.forEach((field) => delete record[field]);

        // Readers split lines on U+2028/U+2029 too, and JSON leaves them unescaped
        const json = EJSON.stringify(record, { relaxed: false })
          .replace(/\u2028/g, '\\u2028')
          .replace(/\u2029/g, '\\u2029');
        await writeLine(documents === 0 ? json : `,${json}`);
        documents += 1;
      }
      await writeLine(']');
      await flush();
    } finally {
      await file.close();
    }

    return { documents, bytes, sha256: hash.digest('hex') };
  }

  /**
   * Read the documents of a backup file, throwing unless its contents match the
   * checksum in the manifest. The check completes only when the last document
   * has been read.
   */
  private async *readBackupFile(
    filePath: string,
    expected: BackupFileInfo
  ): AsyncGenerator<RawDocument> {
    await this.assertRegularFile(filePath, expected.bytes);

    const hash = crypto.createHash('sha256');
    const input = createReadStream(filePath, { encoding: 'utf-8' });
    try {
      for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
        hash.update(`${line}\n`);
        if (line === '[' || line === ']') continue;

        const doc = EJSON.parse(line.startsWith(',') ? line.slice(1) : line) as RawDocument;
        if (!(doc?._id instanceof Types.ObjectId)) {
          throw new ValidationError('Backup file contains a document without a valid _id');
        }
        yield doc;
      }
    } finally {
      input.destroy();
    }

    if (hash.digest('hex') !== expected.sha256) {
      throw new ValidationError('Backup file does not match its checksum');
    }
  }

  private async importCollection(
    collection: BackupCollection,
    filePath: string,
    expected: BackupFileInfo | undefined,
    dropExisting: boolean,
    adminUserId: string
  ): Promise<number> {
    if (!expected) {
      throw new ValidationError(`Backup does not contain ${collection}`);
    }

    const target = BACKUP_MODELS[collection].collection;
    // Never overwrite or remove the account performing the restore
    const isProtected = (id: string): boolean => collection === 'users' && id === adminUserId;

    // First pass: verify the whole file before changing anything
    const backupIds = new Set<string>();
    for await (const doc of this.readBackupFile(filePath, expected)) {
      backupIds.add(String(doc._id));
    }

    // Removed first, so leftovers cannot collide with restored unique values
    if (dropExisting && collection !== 'audit_logs') {
      let extraIds: Types.ObjectId[] = [];
      for await (const { _id } of target.find({}, { projection: { _id: 1 } })) {
        if (backupIds.has(String(_id)) || isProtected(String(_id))) continue;
        extraIds.push(_id as Types.ObjectId);
        if (extraIds.length >= BATCH_SIZE) {
          await target.deleteMany({ _id: { $in: extraIds } });
          extraIds = [];
        }
      }
      if (extraIds.length > 0) {
        await target.deleteMany({ _id: { $in: extraIds } });
      }
    }

    // Second pass: write in batches
    let restored = 0;
    let batch: RawDocument[] = [];
    const flush = async (): Promise<void> => {
      if (batch.length === 0) return;
      await target.bulkWrite(
        batch.map((doc) => ({ updateOne: this.buildRestoreUpdate(collection, doc) })),
        { ordered: false }
      );
      restored += batch.length;
      batch = [];
    };

    for await (const doc of this.readBackupFile(filePath, expected)) {
      if (isProtected(String(doc._id))) continue;
      batch.push(doc);
      if (batch.length >= BATCH_SIZE) await flush();
    }
    await flush();

    return restored;
  }

  private buildRestoreUpdate(
    collection: BackupCollection,
    doc: RawDocument
  ): {
    filter: { _id: Types.ObjectId };
    update: Record<string, unknown> | Record<string, unknown>[];
    upsert: true;
  } {
    const { _id, [PASSWORD_MARKER]: passwordProtected, ...fields } = doc;

    if (collection === 'audit_logs') {
      return { filter: { _id }, update: { $setOnInsert: fields }, upsert: true };
    }

    const credentialFields = CREDENTIAL_FIELDS[collection] ?? [];
    credentialFields.forEach((field) => delete fields[field]);

    // Replace the document atomically, carrying over its current credentials
    const parts: Record<string, unknown>[] = [
      { $literal: { _id, ...fields } },
      Object.fromEntries(credentialFields.map((field) => [field, `$${field}`])),
    ];
    if (passwordProtected) {
      // Its password hash is not in the backup. If the live link has none either,
      // restore it disabled rather than exposing a protected link to everyone.
      parts.push({
        isActive: { $and: [{ $ifNull: ['$password', false] }, { $literal: fields.isActive }] },
      });
    }

    return {
      filter: { _id },
      update: [{ $replaceWith: { $mergeObjects: parts } }],
      upsert: true,
    };
  }

  // ==================== Shared helpers ====================

  private async assertAdmin(adminUserId: string): Promise<void> {
    const isAdmin = await User.exists({
      _id: toObjectId(adminUserId, 'admin'),
      role: 'admin',
      isBanned: { $ne: true },
    });
    if (!isAdmin) {
      throw new ForbiddenError('Admin access required');
    }
  }

  /**
   * Load a user an admin may ban or delete: not themselves, and not another admin
   */
  private async findManageableUser(
    adminUserId: string,
    userId: string,
    action: 'ban' | 'delete'
  ): Promise<IUserDocument> {
    const id = toObjectId(userId, 'user');
    if (id.equals(adminUserId)) {
      throw new ForbiddenError(`You cannot ${action} your own account`);
    }

    const user = await User.findById(id).select(SENSITIVE_USER_FIELDS);
    if (!user) {
      throw new NotFoundError('User not found');
    }
    if (user.role === 'admin') {
      throw new ForbiddenError(`You cannot ${action} an admin account`);
    }
    return user;
  }

  private async findLink(linkId: string): Promise<ILinkDocument> {
    const link = await Link.findById(toObjectId(linkId, 'link'));
    if (!link) {
      throw new NotFoundError('Link not found');
    }
    return link;
  }

  private requireText(value: string, label: string, maxLength: number): string {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) {
      throw new ValidationError(`${label} is required`);
    }
    if (text.length > maxLength) {
      throw new ValidationError(`${label} cannot exceed ${maxLength} characters`);
    }
    return text;
  }

  private async paginate<T>(
    options: PageOptions,
    count: PromiseLike<number>,
    find: (skip: number, limit: number) => PromiseLike<T[]>
  ): Promise<PaginatedResponse<T>> {
    const page = Math.min(Math.max(Math.trunc(options.page || 1), 1), MAX_PAGE);
    const limit = Math.min(Math.max(Math.trunc(options.limit || DEFAULT_PAGE_SIZE), 1), MAX_PAGE_SIZE);

    const [data, totalItems] = await Promise.all([find((page - 1) * limit, limit), count]);
    const totalPages = Math.ceil(totalItems / limit);

    return {
      data,
      pagination: {
        currentPage: page,
        totalPages,
        totalItems,
        itemsPerPage: limit,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    };
  }

  /**
   * Redirects read a link's cached copy by slug, the link API the one by ID
   */
  private async clearLinkCache(linkId: string, slug: string): Promise<void> {
    await Promise.all([
      CacheService.invalidateLinkCache(slug),
      CacheService.invalidateLinkByIdCache(linkId),
    ]);
  }

  /**
   * End every session of a user. The ban or deletion this belongs to must not
   * fail because of it, so the outcome is returned instead of thrown.
   */
  private async revokeSessions(userId: string): Promise<boolean> {
    try {
      await authService.revokeAllSessions(userId);
      return true;
    } catch (error) {
      logger.error(`Could not end the sessions of user ${userId}:`, error);
      return false;
    }
  }

  private closeSockets(userId: string, reason: string): void {
    try {
      disconnectUser(userId, { reason });
    } catch (error) {
      logger.error(`Could not close the live connections of user ${userId}:`, error);
    }
  }

  /**
   * Clear the cached copies of all links of a user, whose owner status they carry.
   * The change to the user is already saved, so a failure is logged, not thrown.
   */
  private async clearUserLinkCache(userId: string): Promise<void> {
    if (!getRedisClient()) return;

    try {
      const cursor = Link.find({ userId: new Types.ObjectId(userId) })
        .select('slug')
        .lean()
        .cursor({ batchSize: BATCH_SIZE });
      let batch: Promise<void>[] = [];
      for await (const link of cursor) {
        batch.push(this.clearLinkCache(String(link._id), link.slug));
        if (batch.length >= BATCH_SIZE) {
          await Promise.all(batch);
          batch = [];
        }
      }
      await Promise.all(batch);
    } catch (error) {
      logger.error(`Could not clear the link cache of user ${userId}:`, error);
    }
  }

  /**
   * Drop every user lookup cached by authenticateToken, so that bans, deletions
   * and restores apply at once; other users are simply looked up again
   */
  private async clearAuthCache(): Promise<void> {
    await CacheService.publishInvalidation({ pattern: 'auth:*' });
  }

  /**
   * Record a completed admin action. The action cannot be undone at this point,
   * so a failure here is logged as an error instead of failing the request.
   */
  private async recordAudit(
    adminUserId: string,
    event: AuditEventType,
    targetType: AuditTargetType,
    targetId: string,
    details: Record<string, unknown>,
    context: AuditContext = {}
  ): Promise<void> {
    try {
      await AuditLog.create({
        event,
        performedBy: new Types.ObjectId(adminUserId),
        targetType,
        targetId,
        details,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent?.slice(0, 500),
      });
    } catch (error) {
      logger.error(`AUDIT FAILURE: ${event} on ${targetType} ${targetId} by ${adminUserId}:`, error);
    }
  }
}

export const adminService = new AdminService();
