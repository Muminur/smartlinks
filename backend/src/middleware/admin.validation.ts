import { Request, Response, NextFunction } from 'express';
import Joi from 'joi';
import User, { ADMIN_PERMISSION_SETS } from '../models/user.model';
import { AUDIT_EVENT_TYPES, AUDIT_TARGET_TYPES } from '../models/auditLog.model';
import {
  MAX_TICKET_MESSAGE_LENGTH,
  TICKET_CATEGORIES,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
} from '../models/ticket.model';
import {
  CONFIG_CATEGORIES,
  CONFIG_KEY_PATTERN,
  CONFIG_VALUE_TYPES,
} from '../models/systemConfig.model';
import {
  BACKUP_COLLECTIONS,
  BACKUP_ID_PATTERN,
  LINK_FLAG_REASONS,
  MAX_BULK_USERS,
  MAX_PAGE,
  MAX_PAGE_SIZE,
} from '../services/admin.service';
import { AuthRequest } from './auth.middleware';
import { ForbiddenError, UnauthorizedError, ValidationError } from '../utils/errorHandler';

/**
 * Permission to refund a payment. Only the super-admin set includes it: any other
 * admin holds it only when it is in their own `adminPermissions` list.
 */
export const REFUND_PERMISSION = 'payments:refund';

export type AdminPermission =
  | (typeof ADMIN_PERMISSION_SETS)['superadmin'][number]
  | typeof REFUND_PERMISSION;

/** Everything a super admin may do */
const SUPER_ADMIN_PERMISSIONS: readonly string[] = [
  ...new Set<string>([...ADMIN_PERMISSION_SETS.superadmin, REFUND_PERMISSION]),
];

/** The calling admin, as stored in `res.locals.admin` by loadAdmin */
export interface AdminProfile {
  id: string;
  email: string;
  name: string;
  isSuperAdmin: boolean;
  permissions: readonly string[];
}

/**
 * Permissions of an admin account: super admins hold all of them, an explicit
 * `adminPermissions` list is taken literally, and any other admin gets the
 * default `admin` set.
 */
const getPermissions = (user: {
  isSuperAdmin?: boolean;
  adminPermissions?: string[];
}): readonly string[] => {
  if (user.isSuperAdmin) return SUPER_ADMIN_PERMISSIONS;
  if (user.adminPermissions?.length) return user.adminPermissions;
  return ADMIN_PERMISSION_SETS.admin;
};

/**
 * Load the caller's account and require a current, non-banned admin.
 *
 * Must run after `extractUserId`. The role comes from the database instead of
 * the token or the session cache, so demotions and bans apply immediately.
 */
export const loadAdmin = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const authReq = req as AuthRequest;
  if (!authReq.user) {
    throw new UnauthorizedError('User not authenticated');
  }

  const user = await User.findById(String(authReq.user.id)).select(
    'email name role isBanned isSuperAdmin +adminPermissions'
  );
  if (!user) {
    throw new UnauthorizedError('User not found');
  }
  if (user.role !== 'admin' || user.isBanned) {
    throw new ForbiddenError('Admin access required');
  }

  authReq.user = { id: String(user._id), email: user.email, role: user.role };
  const profile: AdminProfile = {
    id: authReq.user.id,
    email: user.email,
    name: user.name,
    isSuperAdmin: Boolean(user.isSuperAdmin),
    permissions: getPermissions(user),
  };
  res.locals.admin = profile;
  next();
};

/**
 * Require one of the permissions defined in ADMIN_PERMISSION_SETS, or the permission
 * to refund. Must run after `loadAdmin`.
 */
export const requirePermission = (permission: AdminPermission) => {
  return (_req: Request, res: Response, next: NextFunction): void => {
    const admin = res.locals.admin as AdminProfile | undefined;
    if (!admin?.permissions.includes(permission)) {
      throw new ForbiddenError(`Access denied. Required permission: ${permission}`);
    }
    next();
  };
};

/**
 * Validate and convert the query string. Express 5 exposes `req.query` as a
 * getter without a setter, so the converted values are returned to the caller.
 */
export const parseQuery = <T>(schema: Joi.ObjectSchema<T>, req: Request): T => {
  const { error, value } = schema.validate(req.query, { abortEarly: false, stripUnknown: true });
  if (error) {
    throw new ValidationError(
      error.details.map((detail) => `query: ${detail.message}`).join(', ')
    );
  }
  return value;
};

const objectId = Joi.string().hex().length(24);

const pagination = {
  page: Joi.number().integer().min(1).max(MAX_PAGE).default(1),
  limit: Joi.number().integer().min(1).max(MAX_PAGE_SIZE).default(20),
};

const dateRange = {
  startDate: Joi.date().iso(),
  endDate: Joi.date().iso(),
};

const search = Joi.string().trim().max(100).allow('');
const banReason = Joi.string().trim().min(1).max(500).required();

// Route parameters
export const idParamSchema = Joi.object({ id: objectId.required() });
export const configKeyParamSchema = Joi.object({
  key: Joi.string().pattern(CONFIG_KEY_PATTERN).required(),
});
export const backupIdParamSchema = Joi.object({
  backupId: Joi.string().pattern(BACKUP_ID_PATTERN).required(),
});

// Query strings
export const usersQuerySchema = Joi.object({
  ...pagination,
  search,
  role: Joi.string().valid('user', 'admin'),
  planType: Joi.string().valid('free', 'pro', 'business', 'enterprise'),
  isBanned: Joi.boolean(),
});

export const linksQuerySchema = Joi.object({
  ...pagination,
  search,
  isFlagged: Joi.boolean(),
  flagReason: Joi.string().valid(...LINK_FLAG_REASONS),
  isActive: Joi.boolean(),
  userId: objectId,
});

export const analyticsQuerySchema = Joi.object(dateRange);

export const revenueQuerySchema = Joi.object({
  ...dateRange,
  currency: Joi.string().trim().uppercase().length(3),
});

export const paymentsQuerySchema = Joi.object({
  ...pagination,
  ...dateRange,
  status: Joi.string().valid('pending', 'completed', 'failed', 'refunded', 'cancelled'),
  userId: objectId,
});

export const ticketsQuerySchema = Joi.object({
  ...pagination,
  status: Joi.string().valid(...TICKET_STATUSES),
  priority: Joi.string().valid(...TICKET_PRIORITIES),
  category: Joi.string().valid(...TICKET_CATEGORIES),
  assignedTo: objectId,
});

export const auditLogsQuerySchema = Joi.object({
  ...pagination,
  ...dateRange,
  event: Joi.string().valid(...AUDIT_EVENT_TYPES),
  performedBy: objectId,
  targetType: Joi.string().valid(...AUDIT_TARGET_TYPES),
  targetId: Joi.string().trim().max(200),
});

export const configQuerySchema = Joi.object({
  category: Joi.string().valid(...CONFIG_CATEGORIES),
});

// Request bodies. `required()` / `default()` on the object itself matters:
// Express 5 leaves `req.body` undefined when no body is sent.
export const banUserSchema = Joi.object({ reason: banReason }).required();

export const bulkBanSchema = Joi.object({
  userIds: Joi.array().items(objectId).min(1).max(MAX_BULK_USERS).required(),
  reason: banReason,
}).required();

export const flagLinkSchema = Joi.object({
  reason: Joi.string()
    .valid(...LINK_FLAG_REASONS)
    .required(),
  note: Joi.string().trim().max(500).allow(''),
}).required();

export const updateTicketSchema = Joi.object({
  status: Joi.string().valid(...TICKET_STATUSES),
  priority: Joi.string().valid(...TICKET_PRIORITIES),
  assignedTo: objectId,
  adminResponse: Joi.string().trim().min(1).max(MAX_TICKET_MESSAGE_LENGTH),
})
  .or('status', 'priority', 'assignedTo', 'adminResponse')
  .required();

export const updateConfigSchema = Joi.object({
  // Checked by the definition of the setting it is for
  value: Joi.any().required(),
  type: Joi.string().valid(...CONFIG_VALUE_TYPES),
  // Accepted from older clients and not used: both are fixed by the setting
  description: Joi.string().trim().max(500).allow(''),
  category: Joi.string().valid(...CONFIG_CATEGORIES),
}).required();

export const createBackupSchema = Joi.object({
  description: Joi.string().trim().max(500).allow('').default(''),
}).default({ description: '' });

export const restoreBackupSchema = Joi.object({
  collections: Joi.array()
    .items(Joi.string().valid(...BACKUP_COLLECTIONS))
    .min(1)
    .unique(),
  dropExisting: Joi.boolean().strict().default(false),
}).default({ dropExisting: false });
