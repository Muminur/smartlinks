import { Request, Response, NextFunction } from 'express';
import { isValidObjectId } from 'mongoose';
import { webhookService } from '../services/webhook.service';
import { systemSettings } from '../services/systemSettings.service';
import { IWebhookDocument, Webhook, WebhookDelivery, WebhookEventType } from '../models/webhook.model';
import { ApiResponse } from '../types';
import { AuthRequest } from '../middleware/auth.middleware';
import { NotFoundError, ValidationError } from '../utils/errorHandler';
import { getRequiredParam } from '../utils/requestParams';

const validEventTypes: WebhookEventType[] = [
  'link.created',
  'link.updated',
  'link.deleted',
  'link.clicked',
  'link.milestone',
  'analytics.daily_summary',
  'analytics.weekly_summary',
];

const assertWebhookId = (id: string): void => {
  if (!isValidObjectId(id)) {
    throw new ValidationError('Invalid webhook ID');
  }
};

/**
 * How every handler sends a webhook. The signing secret is left out: it is shown once,
 * in the response to its creation or its rotation.
 */
const serializeWebhook = (webhook: IWebhookDocument): Record<string, unknown> => {
  const fields: Record<string, unknown> = { ...webhook.toJSON() };
  delete fields.secret;
  return fields;
};

const DEFAULT_DELIVERIES = 50;
const MAX_DELIVERIES = 100;

/**
 * Create a new webhook
 * POST /api/webhooks
 */
export const createWebhookController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const { name, url, events, headers } = req.body ?? {};

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    // Validate events
    if (!events || !Array.isArray(events) || events.length === 0) {
      throw new ValidationError('At least one event type is required');
    }

    const invalidEvents = events.filter((e: string) => !validEventTypes.includes(e as WebhookEventType));
    if (invalidEvents.length > 0) {
      throw new ValidationError(`Invalid event types: ${invalidEvents.join(', ')}`);
    }

    // The number of webhooks per account is a setting of the administrators
    const { maxWebhooksPerUser } = await systemSettings.get();
    const existingCount = await Webhook.countDocuments({ userId });
    if (existingCount >= maxWebhooksPerUser) {
      const refusal = new ValidationError(
        `Maximum number of webhooks (${maxWebhooksPerUser}) reached`
      );
      refusal.code = 'WEBHOOK_LIMIT_REACHED';
      throw refusal;
    }

    const webhook = await webhookService.createWebhook(userId, {
      name,
      url,
      events,
      headers,
    });

    const response: ApiResponse = {
      success: true,
      data: { webhook: { ...serializeWebhook(webhook), secret: webhook.secret } },
      message: 'Webhook created successfully',
    };

    res.status(201).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get all webhooks for user
 * GET /api/webhooks
 */
export const getWebhooksController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    const webhooks = await webhookService.getUserWebhooks(userId);

    const response: ApiResponse = {
      success: true,
      data: { webhooks: webhooks.map(serializeWebhook) },
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get webhook by ID
 * GET /api/webhooks/:id
 */
export const getWebhookController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const id = getRequiredParam(req, 'id');

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    assertWebhookId(id);

    const webhook = await webhookService.getWebhook(id, userId);
    if (!webhook) {
      throw new NotFoundError('Webhook not found');
    }

    const response: ApiResponse = {
      success: true,
      data: { webhook: serializeWebhook(webhook) },
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Update webhook
 * PUT /api/webhooks/:id
 */
export const updateWebhookController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const id = getRequiredParam(req, 'id');
    const { name, url, events, isActive, headers } = req.body ?? {};

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    assertWebhookId(id);

    // Validate events if provided
    if (events) {
      if (!Array.isArray(events)) {
        throw new ValidationError('events must be an array of event types');
      }
      const invalidEvents = events.filter((e: string) => !validEventTypes.includes(e as WebhookEventType));
      if (invalidEvents.length > 0) {
        throw new ValidationError(`Invalid event types: ${invalidEvents.join(', ')}`);
      }
    }

    const webhook = await webhookService.updateWebhook(id, userId, {
      name,
      url,
      events,
      isActive,
      headers,
    });

    if (!webhook) {
      throw new NotFoundError('Webhook not found');
    }

    const response: ApiResponse = {
      success: true,
      data: { webhook: serializeWebhook(webhook) },
      message: 'Webhook updated successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Delete webhook
 * DELETE /api/webhooks/:id
 */
export const deleteWebhookController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const id = getRequiredParam(req, 'id');

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    assertWebhookId(id);

    const deleted = await webhookService.deleteWebhook(id, userId);
    if (!deleted) {
      throw new NotFoundError('Webhook not found');
    }

    const response: ApiResponse = {
      success: true,
      message: 'Webhook deleted successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Replace the signing secret of a webhook
 * POST /api/webhooks/:id/rotate-secret
 */
export const rotateWebhookSecretController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const id = getRequiredParam(req, 'id');

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    assertWebhookId(id);

    const webhook = await webhookService.rotateSecret(id, userId);
    if (!webhook) {
      throw new NotFoundError('Webhook not found');
    }

    const response: ApiResponse = {
      success: true,
      // The only response that carries the new secret
      data: { webhook: { ...serializeWebhook(webhook), secret: webhook.secret } },
      message: 'Webhook secret replaced. The previous secret no longer works.',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Test webhook
 * POST /api/webhooks/:id/test
 */
export const testWebhookController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const id = getRequiredParam(req, 'id');

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    assertWebhookId(id);

    const webhook = await webhookService.getWebhook(id, userId);
    if (!webhook) {
      throw new NotFoundError('Webhook not found');
    }

    const result = await webhookService.testWebhook(webhook);

    const response: ApiResponse = {
      success: true,
      data: result,
      message: result.success ? 'Webhook test successful' : 'Webhook test failed',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get webhook delivery history
 * GET /api/webhooks/:id/deliveries
 */
export const getWebhookDeliveriesController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const id = getRequiredParam(req, 'id');
    const requestedLimit = parseInt(String(req.query.limit), 10);
    const limit = requestedLimit >= 1 ? Math.min(requestedLimit, MAX_DELIVERIES) : DEFAULT_DELIVERIES;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    assertWebhookId(id);

    // Verify webhook ownership
    const webhook = await webhookService.getWebhook(id, userId);
    if (!webhook) {
      throw new NotFoundError('Webhook not found');
    }

    const deliveries = await WebhookDelivery.find({ webhookId: id })
      .sort({ createdAt: -1 })
      .limit(limit);

    const response: ApiResponse = {
      success: true,
      data: { deliveries },
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get available webhook event types
 * GET /api/webhooks/events
 */
export const getWebhookEventsController = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const response: ApiResponse = {
      success: true,
      data: {
        events: validEventTypes.map(event => ({
          type: event,
          description: getEventDescription(event),
        })),
      },
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

function getEventDescription(event: WebhookEventType): string {
  const descriptions: Record<WebhookEventType, string> = {
    'link.created': 'Triggered when a new link is created',
    'link.updated': 'Triggered when a link is updated',
    'link.deleted': 'Triggered when a link is deleted',
    'link.clicked': 'Triggered when a link receives a click',
    'link.milestone': 'Triggered when a link reaches a click milestone (100, 1000, etc.)',
    'analytics.daily_summary': 'Daily analytics summary for all links',
    'analytics.weekly_summary': 'Weekly analytics summary for all links',
  };
  return descriptions[event] || event;
}
