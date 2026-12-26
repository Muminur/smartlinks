import { Request, Response, NextFunction } from 'express';
import { SETTING_ERROR, systemSettings } from '../services/systemSettings.service';

/** What clients are told to wait before trying again, in seconds */
const RETRY_AFTER_SECONDS = 120;

/**
 * API paths, below /api, that answer during maintenance: what it takes to sign in and
 * to run the admin console (which ends the maintenance), what monitoring and the
 * payment gateway call, and what opening a short link needs.
 */
const OPEN_DURING_MAINTENANCE: readonly RegExp[] = [
  /^\/(health|ready|live)$/,
  /^\/metrics(\/|$)/,
  /^\/settings\/public$/,
  /^\/admin(\/|$)/,
  /^\/auth\/(login|refresh-token|logout|me)$/,
  /^\/auth\/(google|github)(\/callback)?$/,
  /^\/auth\/oauth\/urls$/,
  /^\/payments\/webhook$/,
  /^\/links\/preview\/[^/]+$/,
];

/**
 * Answer 503 to API requests while the maintenance_mode setting is on.
 * To be mounted on /api, ahead of the routes.
 */
export const maintenanceGate = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const path = req.path.replace(/\/+$/, '') || '/';
  if (OPEN_DURING_MAINTENANCE.some((open) => open.test(path))) {
    next();
    return;
  }

  const { maintenanceMode } = await systemSettings.get();
  if (!maintenanceMode) {
    next();
    return;
  }

  res.setHeader('Retry-After', String(RETRY_AFTER_SECONDS));
  res.status(503).json({
    success: false,
    error: {
      code: SETTING_ERROR.MAINTENANCE,
      message: 'The service is down for maintenance. Please try again in a few minutes.',
    },
  });
};
