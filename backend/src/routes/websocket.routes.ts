import { Router, Request, Response } from 'express';
import { isValidObjectId } from 'mongoose';
import Link from '../models/link.model';
import { websocketService } from '../services/websocket.service';
import { authenticateToken, authorizeRoles, AuthRequest } from '../middleware/auth.middleware';
import { UserRole } from '../types';
import { getStringParam } from '../utils/requestParams';

const router = Router();

/**
 * GET /api/websocket/stats
 * Get WebSocket server statistics (admin only)
 * @access Admin
 */
router.get(
  '/stats',
  authenticateToken,
  authorizeRoles(UserRole.ADMIN),
  (_req: Request, res: Response) => {
    try {
      const stats = websocketService.getRoomStats();

      res.status(200).json({
        success: true,
        data: {
          ...stats,
          timestamp: new Date().toISOString(),
        },
      });
    } catch (_error) {
      res.status(500).json({
        success: false,
        error: {
          code: 'WEBSOCKET_STATS_ERROR',
          message: 'Failed to get WebSocket statistics',
        },
      });
    }
  }
);

/**
 * GET /api/websocket/health
 * Check WebSocket server health
 * @access Public
 */
router.get('/health', (_req: Request, res: Response) => {
  try {
    const io = websocketService.getIO();
    const isHealthy = io !== null;
    const activeConnections = websocketService.getActiveConnectionCount();

    res.status(isHealthy ? 200 : 503).json({
      success: isHealthy,
      data: {
        status: isHealthy ? 'healthy' : 'unhealthy',
        activeConnections,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (_error) {
    res.status(503).json({
      success: false,
      data: {
        status: 'unhealthy',
        error: 'WebSocket server not available',
        timestamp: new Date().toISOString(),
      },
    });
  }
});

/**
 * GET /api/websocket/link/:linkId/subscribers
 * Get subscriber count for a specific link
 * @access Link owner or admin
 */
router.get(
  '/link/:linkId/subscribers',
  authenticateToken,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const linkId = getStringParam(req, 'linkId');
      if (!linkId || !isValidObjectId(linkId)) {
        res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_LINK_ID',
            message: 'Invalid link ID',
          },
        });
        return;
      }

      const link = await Link.findById(linkId).select('userId').lean();
      if (!link) {
        res.status(404).json({
          success: false,
          error: {
            code: 'LINK_NOT_FOUND',
            message: 'Link not found',
          },
        });
        return;
      }

      const user = (req as AuthRequest).user;
      const isOwner = !!link.userId && link.userId.toString() === user?.id;
      if (!isOwner && user?.role !== UserRole.ADMIN) {
        res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'You do not have permission to access this link',
          },
        });
        return;
      }

      const subscriberCount = websocketService.getLinkSubscriberCount(linkId);

      res.status(200).json({
        success: true,
        data: {
          linkId,
          subscriberCount,
          timestamp: new Date().toISOString(),
        },
      });
    } catch (_error) {
      res.status(500).json({
        success: false,
        error: {
          code: 'SUBSCRIBER_COUNT_ERROR',
          message: 'Failed to get subscriber count',
        },
      });
    }
  }
);

export default router;
