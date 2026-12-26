import { Router, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  banUserController,
  bulkBanUsersController,
  createBackupController,
  deleteBackupController,
  deleteConfigController,
  deleteLinkController,
  deleteUserController,
  flagLinkController,
  getAnalyticsController,
  getAuditLogsController,
  getBackupsController,
  getConfigController,
  getHealthController,
  getLinksController,
  getMeController,
  getPaymentsController,
  getRevenueController,
  getStatsController,
  getTicketController,
  getTicketsController,
  getUserController,
  getUsersController,
  restoreBackupController,
  unbanUserController,
  unflagLinkController,
  updateConfigController,
  updateTicketController,
} from '../controllers/admin.controller';
import { authorizeRoles, extractUserId } from '../middleware/auth.middleware';
import {
  backupIdParamSchema,
  banUserSchema,
  bulkBanSchema,
  configKeyParamSchema,
  createBackupSchema,
  flagLinkSchema,
  idParamSchema,
  loadAdmin,
  requirePermission,
  restoreBackupSchema,
  updateConfigSchema,
  updateTicketSchema,
} from '../middleware/admin.validation';
import { createRateLimitStore } from '../middleware/rateLimiter';
import { validateRequest } from '../middleware/validateRequest';
import { UserRole } from '../types';

const router = Router();

/**
 * Every admin route requires a valid token AND a current admin account.
 *
 * `extractUserId` + `loadAdmin` is used instead of `authenticateToken` on
 * purpose: `authenticateToken` may reuse a cached role for a short time, whereas
 * here the role and permissions are read from the database on every request.
 */
router.use(extractUserId, loadAdmin, authorizeRoles(UserRole.ADMIN));

/**
 * Rate limiter for backup operations, which read or write whole collections
 */
const backupLimiter = rateLimit({
  store: createRateLimitStore('admin-backup'),
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10,
  handler: (_req: Request, res: Response): void => {
    res.status(429).json({
      success: false,
      error: {
        code: 'BACKUP_LIMIT_EXCEEDED',
        message: 'Too many backup operations. Please wait before trying again.',
      },
    });
  },
});

// The calling admin and their effective permissions - any admin
router.get('/me', getMeController);

// Overview and system health - any admin
router.get('/stats', getStatsController);
router.get('/health', getHealthController);
router.get('/analytics', getAnalyticsController);

// Payments. Reading them has no permission of its own in ADMIN_PERMISSION_SETS;
// audit:read is the one held by full admins but not by the support and moderator
// sets. Refunding has: payments:refund, on the refund route.
router.get('/revenue', requirePermission('audit:read'), getRevenueController);
router.get('/payments', requirePermission('audit:read'), getPaymentsController);

// Users
router.get('/users', requirePermission('users:read'), getUsersController);
router.post(
  '/users/bulk-ban',
  requirePermission('users:ban'),
  validateRequest({ body: bulkBanSchema }),
  bulkBanUsersController
);
router.get(
  '/users/:id',
  requirePermission('users:read'),
  validateRequest({ params: idParamSchema }),
  getUserController
);
router.post(
  '/users/:id/ban',
  requirePermission('users:ban'),
  validateRequest({ params: idParamSchema, body: banUserSchema }),
  banUserController
);
router.post(
  '/users/:id/unban',
  requirePermission('users:unban'),
  validateRequest({ params: idParamSchema }),
  unbanUserController
);
router.delete(
  '/users/:id',
  requirePermission('users:delete'),
  validateRequest({ params: idParamSchema }),
  deleteUserController
);

// Links
router.get('/links', requirePermission('links:read'), getLinksController);
router.post(
  '/links/:id/flag',
  requirePermission('links:flag'),
  validateRequest({ params: idParamSchema, body: flagLinkSchema }),
  flagLinkController
);
router.post(
  '/links/:id/unflag',
  requirePermission('links:unflag'),
  validateRequest({ params: idParamSchema }),
  unflagLinkController
);
router.delete(
  '/links/:id',
  requirePermission('links:delete'),
  validateRequest({ params: idParamSchema }),
  deleteLinkController
);

// Support tickets
router.get('/tickets', requirePermission('tickets:read'), getTicketsController);
router.get(
  '/tickets/:id',
  requirePermission('tickets:read'),
  validateRequest({ params: idParamSchema }),
  getTicketController
);
router.patch(
  '/tickets/:id',
  requirePermission('tickets:update'),
  validateRequest({ params: idParamSchema, body: updateTicketSchema }),
  updateTicketController
);

// Audit log
router.get('/audit-logs', requirePermission('audit:read'), getAuditLogsController);

// The settings the server applies. Changing them is reserved for super admins by
// ADMIN_PERMISSION_SETS.
router.get('/config', requirePermission('config:read'), getConfigController);
router.put(
  '/config/:key',
  requirePermission('config:update'),
  validateRequest({ params: configKeyParamSchema, body: updateConfigSchema }),
  updateConfigController
);
router.delete(
  '/config/:key',
  requirePermission('config:update'),
  validateRequest({ params: configKeyParamSchema }),
  deleteConfigController
);

// Backups. Restoring is reserved for super admins by ADMIN_PERMISSION_SETS;
// deleting destroys the ability to restore, so it needs the same permission.
router.get('/backups', requirePermission('backup:create'), getBackupsController);
router.post(
  '/backups',
  requirePermission('backup:create'),
  backupLimiter,
  validateRequest({ body: createBackupSchema }),
  createBackupController
);
router.post(
  '/backups/:backupId/restore',
  requirePermission('backup:restore'),
  backupLimiter,
  validateRequest({ params: backupIdParamSchema, body: restoreBackupSchema }),
  restoreBackupController
);
router.delete(
  '/backups/:backupId',
  requirePermission('backup:restore'),
  validateRequest({ params: backupIdParamSchema }),
  deleteBackupController
);

export default router;
