import axios from 'axios';
import { Types } from 'mongoose';
import {
  Webhook,
  WebhookDelivery,
  IWebhookDocument,
  WebhookEventType,
  MAX_RESPONSE_EXCERPT,
  generateWebhookSecret,
} from '../models/webhook.model';
import { logger } from '../utils/logger';
import { assertSafeUrl, assertSafeUrlResolved, failureReason, safeRequestConfig } from '../utils/safeHttp';

const DELIVERY_TIMEOUT_MS = 30000;
const TEST_TIMEOUT_MS = 10000;
const MAX_RESPONSE_BYTES = 256 * 1024;

// Headers a webhook owner may not set: ours, and those that frame the request
const RESERVED_HEADER = /^(x-webhook-.*|host|connection|content-length|transfer-encoding|upgrade|expect|te|trailer|proxy-.*)$/i;

interface WebhookPayload {
  event: WebhookEventType;
  timestamp: string;
  data: Record<string, unknown>;
}

class WebhookService {
  private retryDelays = [1000, 5000, 30000]; // Retry delays in ms
  private retryTimers = new Set<NodeJS.Timeout>();

  /**
   * Trigger webhooks for a specific event
   */
  async triggerWebhooks(
    userId: string,
    event: WebhookEventType,
    data: Record<string, unknown>
  ): Promise<void> {
    try {
      const webhooks = await Webhook.findActiveByEvent(userId, event);

      if (webhooks.length === 0) {
        return;
      }

      const payload: WebhookPayload = {
        event,
        timestamp: new Date().toISOString(),
        data,
      };

      // Send webhooks in parallel
      await Promise.allSettled(
        webhooks.map(webhook => this.sendWebhook(webhook, payload))
      );
    } catch (error) {
      logger.error(`Error triggering webhooks: ${this.errorName(error)}`);
    }
  }

  /**
   * Send webhook request
   */
  private async sendWebhook(
    webhook: IWebhookDocument,
    payload: WebhookPayload,
    attempt: number = 1
  ): Promise<void> {
    const startTime = Date.now();

    try {
      // Update last triggered
      webhook.lastTriggeredAt = new Date();
      await webhook.save({ validateModifiedOnly: true });

      const response = await this.postPayload(webhook, payload, DELIVERY_TIMEOUT_MS);

      const duration = Date.now() - startTime;
      const success = response.status >= 200 && response.status < 300;

      // Log delivery
      await WebhookDelivery.create({
        webhookId: webhook._id,
        event: payload.event,
        payload: payload.data,
        statusCode: response.status,
        responseBody: String(response.data ?? '').slice(0, MAX_RESPONSE_EXCERPT),
        duration,
        success,
        attempt,
      });

      if (success) {
        await webhook.resetFailures();
        logger.info(`Webhook delivered successfully: ${webhook.name} (${payload.event})`);
      } else {
        // Retry on failure
        await this.handleFailure(webhook, payload, attempt, `HTTP_${response.status}`);
      }
    } catch (error) {
      const duration = Date.now() - startTime;
      const errorMessage = this.describeError(error);

      // Log failed delivery
      await WebhookDelivery.create({
        webhookId: webhook._id,
        event: payload.event,
        payload: payload.data,
        duration,
        success: false,
        error: errorMessage,
        attempt,
      });

      await this.handleFailure(webhook, payload, attempt, failureReason(error));
    }
  }

  /**
   * Sign and POST a payload to a webhook, through the outbound request guard.
   *
   * The signature covers the exact body sent. The body includes the timestamp,
   * so a receiver can reject replays by checking the age of the signed
   * `timestamp` field.
   */
  private async postPayload(
    webhook: IWebhookDocument,
    payload: WebhookPayload,
    timeoutMs: number
  ): Promise<{ status: number; data: unknown }> {
    assertSafeUrl(webhook.url);

    const body = JSON.stringify(payload);
    const customHeaders = webhook.headers instanceof Map
      ? [...(webhook.headers as Map<string, string>)].filter(([name]) => !RESERVED_HEADER.test(name))
      : [];

    return axios.post(webhook.url, payload, {
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Signature': webhook.generateSignature(body),
        'X-Webhook-Event': payload.event,
        'X-Webhook-Timestamp': payload.timestamp,
        ...Object.fromEntries(customHeaders),
      },
      transformRequest: [() => body], // Send the signed bytes, not a re-serialisation
      timeout: timeoutMs,
      validateStatus: () => true, // Don't throw on any status code
      ...safeRequestConfig({ totalTimeoutMs: timeoutMs, maxResponseBytes: MAX_RESPONSE_BYTES }),
    });
  }

  /** Cancel pending retries, which are then lost. For use on shutdown. */
  clearTimers(): void {
    this.retryTimers.forEach((timer) => clearTimeout(timer));
    this.retryTimers.clear();
  }

  /** For logs: database error messages can quote stored values */
  private errorName(error: unknown): string {
    return error instanceof Error ? error.name : 'unknown error';
  }

  private describeError(error: unknown): string {
    if (!(error instanceof Error)) {
      return 'Unknown error';
    }
    // The total timeout aborts the request, which axios reports as "canceled"
    return (error as { code?: string }).code === 'ERR_CANCELED' ? 'Request timed out' : error.message;
  }

  /**
   * Handle webhook failure with retry logic
   */
  private async handleFailure(
    webhook: IWebhookDocument,
    payload: WebhookPayload,
    attempt: number,
    reason: string
  ): Promise<void> {
    await webhook.incrementFailure();
    logger.warn(`Webhook delivery failed: ${webhook.name} reason=${reason} (attempt ${attempt})`);

    // Retry if under max retries
    if (attempt < webhook.maxRetries) {
      const delay = this.retryDelays[attempt - 1] || this.retryDelays[this.retryDelays.length - 1];
      const timer = setTimeout(() => {
        this.retryTimers.delete(timer);
        this.retry(webhook._id as Types.ObjectId, payload, attempt + 1).catch((retryError) => {
          logger.error(`Webhook retry could not be recorded: ${webhook.name} (${this.errorName(retryError)})`);
        });
      }, delay);
      timer.unref();
      this.retryTimers.add(timer);
    } else {
      logger.error(`Webhook delivery failed after ${attempt} attempts: ${webhook.name}`);
    }
  }

  /**
   * Send a payload again, by the webhook as it is by now: signed with its current
   * secret, to its current address, and not at all once it is deleted or switched off.
   */
  private async retry(
    webhookId: Types.ObjectId,
    payload: WebhookPayload,
    attempt: number
  ): Promise<void> {
    const webhook = await Webhook.findOne({ _id: webhookId, isActive: true });
    if (webhook) {
      await this.sendWebhook(webhook, payload, attempt);
    }
  }

  /**
   * Create a new webhook
   */
  async createWebhook(
    userId: string,
    data: {
      name: string;
      url: string;
      events: WebhookEventType[];
      headers?: Record<string, string>;
    }
  ): Promise<IWebhookDocument> {
    await assertSafeUrlResolved(data.url);

    const webhook = new Webhook({
      userId,
      name: data.name,
      url: data.url,
      events: data.events,
      headers: data.headers,
    });

    await webhook.save();
    logger.info(`Webhook created: ${webhook.name} for user ${userId}`);
    return webhook;
  }

  /**
   * Get all webhooks for a user
   */
  async getUserWebhooks(userId: string): Promise<IWebhookDocument[]> {
    return Webhook.find({ userId }).sort({ createdAt: -1 });
  }

  /**
   * Get webhook by ID
   */
  async getWebhook(webhookId: string, userId: string): Promise<IWebhookDocument | null> {
    return Webhook.findOne({ _id: webhookId, userId });
  }

  /**
   * Update webhook
   */
  async updateWebhook(
    webhookId: string,
    userId: string,
    data: Partial<{
      name: string;
      url: string;
      events: WebhookEventType[];
      isActive: boolean;
      headers: Record<string, string>;
    }>
  ): Promise<IWebhookDocument | null> {
    if (data.url !== undefined) {
      await assertSafeUrlResolved(data.url);
    }

    const webhook = await Webhook.findOneAndUpdate(
      { _id: webhookId, userId },
      { $set: data },
      { new: true }
    );

    if (webhook) {
      logger.info(`Webhook updated: ${webhook.name}`);
    }

    return webhook;
  }

  /**
   * Replace the signing secret of a webhook. The old secret is gone with this one
   * write: every delivery and retry sent from then on is signed with the new one.
   * @returns The webhook with its new secret, or null if the user has no such webhook
   */
  async rotateSecret(webhookId: string, userId: string): Promise<IWebhookDocument | null> {
    const webhook = await Webhook.findOneAndUpdate(
      { _id: webhookId, userId },
      { $set: { secret: generateWebhookSecret() } },
      { new: true }
    );

    if (webhook) {
      logger.info(`Webhook secret rotated: ${webhook.name}`);
    }

    return webhook;
  }

  /**
   * Delete webhook
   */
  async deleteWebhook(webhookId: string, userId: string): Promise<boolean> {
    const result = await Webhook.deleteOne({ _id: webhookId, userId });
    return result.deletedCount > 0;
  }

  /**
   * Get webhook delivery history
   */
  async getDeliveryHistory(webhookId: string, limit: number = 50): Promise<typeof WebhookDelivery[]> {
    return WebhookDelivery.find({ webhookId })
      .sort({ createdAt: -1 })
      .limit(limit) as unknown as typeof WebhookDelivery[];
  }

  /**
   * Test webhook with sample payload
   */
  async testWebhook(webhook: IWebhookDocument): Promise<{
    success: boolean;
    statusCode?: number;
    error?: string;
  }> {
    const testPayload: WebhookPayload = {
      event: 'link.clicked',
      timestamp: new Date().toISOString(),
      data: {
        test: true,
        message: 'This is a test webhook delivery',
      },
    };

    try {
      const response = await this.postPayload(webhook, testPayload, TEST_TIMEOUT_MS);

      return {
        success: response.status >= 200 && response.status < 300,
        statusCode: response.status,
      };
    } catch (error) {
      return {
        success: false,
        error: this.describeError(error),
      };
    }
  }
}

export const webhookService = new WebhookService();
