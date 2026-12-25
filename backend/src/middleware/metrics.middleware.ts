import { Request, Response, NextFunction } from 'express';
import { metricsService, REDIRECT_ROUTE } from '../services/metrics.service';
import { logger } from '../utils/logger';

const UNRESOLVED_ROUTE = '(unresolved)';

const countSegments = (path: string): number => path.split('/').filter(Boolean).length;

/**
 * Resolve the route pattern a request matched, e.g. /api/links/:id. Raw paths
 * are never used as labels: they are unbounded and can contain identifiers.
 */
const getRouteLabel = (req: Request, statusCode: number): string => {
  const routePath: unknown = req.route?.path;
  if (typeof routePath !== 'string') {
    return UNRESOLVED_ROUTE;
  }

  const pattern = `${req.baseUrl}${routePath}`;

  // When a handler fails, Express restores baseUrl before the error middleware
  // answers, leaving only the last part of the pattern. Do not mistake an
  // /api/links/:id failure for a top-level route.
  if (countSegments(pattern) !== countSegments(req.originalUrl.split('?')[0])) {
    return UNRESOLVED_ROUTE;
  }

  // Unknown slugs, bot pages etc. must not distort the redirect latency
  if (pattern === REDIRECT_ROUTE && (statusCode < 300 || statusCode >= 400)) {
    return `${REDIRECT_ROUTE} (no redirect)`;
  }

  return pattern;
};

/**
 * Track latency, error counts and in-flight requests.
 * Must be registered first so that it covers the whole middleware chain.
 */
export const metricsMiddleware = (req: Request, res: Response, next: NextFunction): void => {
  const startTime = performance.now();
  metricsService.incrementActiveConnections();

  // 'close' fires exactly once, for completed and for aborted responses
  res.once('close', () => {
    try {
      metricsService.decrementActiveConnections();

      if (res.writableFinished) {
        metricsService.recordResponseStatus(res.statusCode);
        metricsService.recordRequestLatency(
          getRouteLabel(req, res.statusCode),
          performance.now() - startTime
        );
      }
    } catch (error) {
      logger.debug('Failed to record request metrics:', error);
    }
  });

  next();
};
