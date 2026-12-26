import { Request, Response } from 'express';
import {
  adminService,
  AuditContext,
  AuditLogFilters,
  BackupInfo,
  DateRange,
  LinkFilters,
  PaymentFilters,
  TicketFilters,
  UserFilters,
} from '../services/admin.service';
import { ConfigCategory } from '../models/systemConfig.model';
import { ApiResponse } from '../types';
import { AuthRequest } from '../middleware/auth.middleware';
import { asyncHandler } from '../middleware/errorMiddleware';
import {
  AdminProfile,
  analyticsQuerySchema,
  auditLogsQuerySchema,
  configQuerySchema,
  linksQuerySchema,
  parseQuery,
  paymentsQuerySchema,
  revenueQuerySchema,
  ticketsQuerySchema,
  usersQuerySchema,
} from '../middleware/admin.validation';
import { getRequiredParam } from '../utils/requestParams';
import { UnauthorizedError } from '../utils/errorHandler';

/**
 * Admin controllers. Authentication, permissions and the validation of route
 * parameters and bodies are handled by the middleware in admin.routes.ts.
 */

const getAdminId = (req: Request): string => {
  const adminId = (req as AuthRequest).user?.id;
  if (!adminId) {
    throw new UnauthorizedError('User not authenticated');
  }
  return adminId;
};

const getContext = (req: Request): AuditContext => ({
  ipAddress: req.ip,
  userAgent: req.get('user-agent'),
});

const send = (res: Response, data: unknown, message?: string, statusCode = 200): void => {
  const response: ApiResponse = {
    success: true,
    ...(data !== undefined && { data }),
    ...(message && { message }),
  };
  res.status(statusCode).json(response);
};

// The server's directory layout is not part of the API
const toPublicBackup = <T extends BackupInfo>({ filePath: _filePath, ...backup }: T) => backup;

// ==================== Current admin ====================

/** GET /api/admin/me */
export const getMeController = (_req: Request, res: Response): void => {
  send(res, res.locals.admin as AdminProfile);
};

// ==================== Overview, analytics, payments, health ====================

/** GET /api/admin/stats */
export const getStatsController = asyncHandler(async (req, res) => {
  send(res, await adminService.getSystemStats(getAdminId(req)));
});

/** GET /api/admin/analytics */
export const getAnalyticsController = asyncHandler(async (req, res) => {
  const range = parseQuery<DateRange>(analyticsQuerySchema, req);
  send(res, await adminService.getPlatformAnalytics(getAdminId(req), range));
});

/** GET /api/admin/revenue */
export const getRevenueController = asyncHandler(async (req, res) => {
  const options = parseQuery<DateRange & { currency?: string }>(revenueQuerySchema, req);
  send(res, await adminService.getRevenueStats(getAdminId(req), options));
});

/** GET /api/admin/payments */
export const getPaymentsController = asyncHandler(async (req, res) => {
  const filters = parseQuery<PaymentFilters>(paymentsQuerySchema, req);
  send(res, await adminService.getPayments(getAdminId(req), filters));
});

/** GET /api/admin/health */
export const getHealthController = asyncHandler(async (req, res) => {
  send(res, await adminService.getSystemHealth(getAdminId(req)));
});

// ==================== Users ====================

/** GET /api/admin/users */
export const getUsersController = asyncHandler(async (req, res) => {
  const filters = parseQuery<UserFilters>(usersQuerySchema, req);
  send(res, await adminService.getAllUsers(getAdminId(req), filters));
});

/** GET /api/admin/users/:id */
export const getUserController = asyncHandler(async (req, res) => {
  send(res, await adminService.getUserById(getAdminId(req), getRequiredParam(req, 'id')));
});

/** POST /api/admin/users/:id/ban */
export const banUserController = asyncHandler(async (req, res) => {
  const user = await adminService.banUser(
    getAdminId(req),
    getRequiredParam(req, 'id'),
    req.body.reason,
    getContext(req)
  );
  send(res, { user }, 'User banned successfully');
});

/** POST /api/admin/users/:id/unban */
export const unbanUserController = asyncHandler(async (req, res) => {
  const user = await adminService.unbanUser(
    getAdminId(req),
    getRequiredParam(req, 'id'),
    getContext(req)
  );
  send(res, { user }, 'User unbanned successfully');
});

/** POST /api/admin/users/bulk-ban */
export const bulkBanUsersController = asyncHandler(async (req, res) => {
  const result = await adminService.bulkBanUsers(
    getAdminId(req),
    req.body.userIds,
    req.body.reason,
    getContext(req)
  );
  send(res, result, `Banned ${result.successCount} users, ${result.failedCount} failed`);
});

/** DELETE /api/admin/users/:id */
export const deleteUserController = asyncHandler(async (req, res) => {
  await adminService.deleteUser(getAdminId(req), getRequiredParam(req, 'id'), getContext(req));
  send(res, undefined, 'User deleted successfully');
});

// ==================== Links ====================

/** GET /api/admin/links */
export const getLinksController = asyncHandler(async (req, res) => {
  const filters = parseQuery<LinkFilters>(linksQuerySchema, req);
  send(res, await adminService.getAllLinks(getAdminId(req), filters));
});

/** POST /api/admin/links/:id/flag */
export const flagLinkController = asyncHandler(async (req, res) => {
  const link = await adminService.flagLink(
    getAdminId(req),
    getRequiredParam(req, 'id'),
    req.body.reason,
    req.body.note,
    getContext(req)
  );
  send(res, { link }, 'Link flagged successfully');
});

/** POST /api/admin/links/:id/unflag */
export const unflagLinkController = asyncHandler(async (req, res) => {
  const link = await adminService.unflagLink(
    getAdminId(req),
    getRequiredParam(req, 'id'),
    getContext(req)
  );
  send(res, { link }, 'Link unflagged successfully');
});

/** DELETE /api/admin/links/:id */
export const deleteLinkController = asyncHandler(async (req, res) => {
  await adminService.deleteLink(getAdminId(req), getRequiredParam(req, 'id'), getContext(req));
  send(res, undefined, 'Link deleted successfully');
});

// ==================== Tickets ====================

/** GET /api/admin/tickets */
export const getTicketsController = asyncHandler(async (req, res) => {
  const filters = parseQuery<TicketFilters>(ticketsQuerySchema, req);
  send(res, await adminService.getTickets(getAdminId(req), filters));
});

/** GET /api/admin/tickets/:id */
export const getTicketController = asyncHandler(async (req, res) => {
  const ticket = await adminService.getTicketById(getAdminId(req), getRequiredParam(req, 'id'));
  send(res, { ticket });
});

/** PATCH /api/admin/tickets/:id */
export const updateTicketController = asyncHandler(async (req, res) => {
  const { status, priority, assignedTo, adminResponse } = req.body;
  const ticket = await adminService.updateTicket(
    getAdminId(req),
    getRequiredParam(req, 'id'),
    { status, priority, assignedTo, adminResponse },
    getContext(req)
  );
  send(res, { ticket }, 'Ticket updated successfully');
});

// ==================== Audit log ====================

/** GET /api/admin/audit-logs */
export const getAuditLogsController = asyncHandler(async (req, res) => {
  const filters = parseQuery<AuditLogFilters>(auditLogsQuerySchema, req);
  send(res, await adminService.getAuditLogs(getAdminId(req), filters));
});

// ==================== System configuration ====================

/** GET /api/admin/config */
export const getConfigController = asyncHandler(async (req, res) => {
  const { category } = parseQuery<{ category?: ConfigCategory }>(configQuerySchema, req);
  send(res, { configs: await adminService.getSystemConfig(getAdminId(req), category) });
});

/** PUT /api/admin/config/:key */
export const updateConfigController = asyncHandler(async (req, res) => {
  const { value, type } = req.body;
  const config = await adminService.updateSystemConfig(
    getAdminId(req),
    getRequiredParam(req, 'key'),
    value,
    { type },
    getContext(req)
  );
  send(res, { config }, 'Configuration updated successfully');
});

/** DELETE /api/admin/config/:key */
export const deleteConfigController = asyncHandler(async (req, res) => {
  const config = await adminService.deleteSystemConfig(
    getAdminId(req),
    getRequiredParam(req, 'key'),
    getContext(req)
  );
  send(res, { config }, config ? 'Setting put back to its default' : 'Stored value removed');
});

// ==================== Backups ====================

/** GET /api/admin/backups */
export const getBackupsController = asyncHandler(async (_req, res) => {
  const backups = await adminService.listBackups();
  send(res, { backups: backups.map(toPublicBackup) });
});

/** POST /api/admin/backups */
export const createBackupController = asyncHandler(async (req, res) => {
  const backup = await adminService.createBackup(
    getAdminId(req),
    req.body.description,
    getContext(req)
  );
  send(res, { backup: toPublicBackup(backup) }, 'Backup created successfully', 201);
});

/** POST /api/admin/backups/:backupId/restore */
export const restoreBackupController = asyncHandler(async (req, res) => {
  const { collections, dropExisting } = req.body;
  const result = await adminService.restoreBackup(
    getAdminId(req),
    getRequiredParam(req, 'backupId'),
    { collections, dropExisting },
    getContext(req)
  );
  send(res, result, `Backup restore ${result.status}`);
});

/** DELETE /api/admin/backups/:backupId */
export const deleteBackupController = asyncHandler(async (req, res) => {
  await adminService.deleteBackup(
    getAdminId(req),
    getRequiredParam(req, 'backupId'),
    getContext(req)
  );
  send(res, undefined, 'Backup deleted successfully');
});
