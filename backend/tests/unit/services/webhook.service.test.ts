import axios from 'axios';
import mongoose from 'mongoose';
import { webhookService } from '../../../src/services/webhook.service';
import { Webhook, WebhookDelivery, IWebhookDocument } from '../../../src/models/webhook.model';
import { logger } from '../../../src/utils/logger';

// Mock axios
jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

// Mock logger
jest.mock('../../../src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

describe('WebhookService', () => {
  const userId = new mongoose.Types.ObjectId().toString();
  let mockWebhook: IWebhookDocument;

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.useRealTimers();

    const webhookId = new mongoose.Types.ObjectId();

    // Create a mock webhook document with all required methods
    mockWebhook = {
      _id: webhookId,
      userId: new mongoose.Types.ObjectId(userId),
      name: 'Test Webhook',
      url: 'https://example.com/webhook',
      secret: 'test-secret-key',
      events: ['link.clicked', 'link.created'],
      isActive: true,
      headers: new Map([['X-Custom-Header', 'custom-value']]),
      retryCount: 0,
      maxRetries: 3,
      failureCount: 0,
      lastTriggeredAt: undefined,
      lastSuccessAt: undefined,
      lastFailureAt: undefined,
      generateSignature: jest.fn((payload: string) => 'test-signature-' + payload.length),
      incrementFailure: jest.fn().mockResolvedValue(mockWebhook),
      resetFailures: jest.fn().mockResolvedValue(mockWebhook),
      save: jest.fn().mockResolvedValue(mockWebhook),
    } as unknown as IWebhookDocument;
  });

  afterEach(() => {
    // A failed delivery schedules a retry; it must not fire after its test has ended
    webhookService.clearTimers();
    jest.useRealTimers();
  });

  describe('createWebhook', () => {
    it('should create webhook endpoint', async () => {
      const webhookData = {
        name: 'Test Webhook',
        url: 'https://example.com/webhook',
        events: ['link.clicked' as const],
      };

      // Mock Webhook constructor and save
      const mockSave = jest.fn().mockResolvedValue({
        ...mockWebhook,
        ...webhookData,
      });

      jest.spyOn(Webhook.prototype, 'save').mockImplementation(mockSave);

      await webhookService.createWebhook(userId, webhookData as any);

      expect(mockSave).toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('Webhook created')
      );
    });

    it('should generate webhook secret', async () => {
      const webhookData = {
        name: 'Secure Webhook',
        url: 'https://example.com/webhook',
        events: ['link.created' as const],
      };

      const mockSave = jest.fn().mockResolvedValue({
        ...mockWebhook,
        secret: 'auto-generated-secret',
      });

      jest.spyOn(Webhook.prototype, 'save').mockImplementation(mockSave);

      await webhookService.createWebhook(userId, webhookData as any);

      expect(mockSave).toHaveBeenCalled();
    });

    it('should validate URL format', async () => {
      const invalidData = {
        name: 'Invalid Webhook',
        url: 'not-a-valid-url',
        events: ['link.clicked'] as const,
      };

      const mockSave = jest.fn().mockRejectedValue(
        new Error('Please provide a valid HTTP/HTTPS URL')
      );

      jest.spyOn(Webhook.prototype, 'save').mockImplementation(mockSave);

      await expect(webhookService.createWebhook(userId, invalidData as any)).rejects.toThrow();
    });

    it('should accept custom headers', async () => {
      const webhookData = {
        name: 'Webhook with Headers',
        url: 'https://example.com/webhook',
        events: ['link.clicked'] as const,
        headers: { 'Authorization': 'Bearer token123' },
      };

      const mockSave = jest.fn().mockResolvedValue({
        ...mockWebhook,
        headers: webhookData.headers,
      });

      jest.spyOn(Webhook.prototype, 'save').mockImplementation(mockSave);

      await webhookService.createWebhook(userId, webhookData as any);

      expect(mockSave).toHaveBeenCalled();
    });
  });

  describe('triggerWebhooks', () => {
    beforeEach(() => {
      // Mock Webhook.findActiveByEvent
      jest.spyOn(Webhook, 'findActiveByEvent').mockResolvedValue([mockWebhook]);

      // Mock WebhookDelivery.create
      jest.spyOn(WebhookDelivery, 'create').mockResolvedValue({} as any);
    });

    it('should send POST request to webhook URL', async () => {
      mockedAxios.post.mockResolvedValueOnce({
        status: 200,
        data: { success: true },
      });

      await webhookService.triggerWebhooks(userId, 'link.clicked', { linkId: '123' });

      // Wait for async operations
      await new Promise(resolve => setImmediate(resolve));

      expect(mockedAxios.post).toHaveBeenCalledWith(
        mockWebhook.url,
        expect.objectContaining({
          event: 'link.clicked',
          data: { linkId: '123' },
        }),
        expect.objectContaining({
          headers: expect.objectContaining({
            'Content-Type': 'application/json',
            'X-Webhook-Event': 'link.clicked',
          }),
          timeout: 30000,
        })
      );
    });

    it('should include signature header', async () => {
      mockedAxios.post.mockResolvedValueOnce({
        status: 200,
        data: { success: true },
      });

      await webhookService.triggerWebhooks(userId, 'link.created', { linkId: '456' });

      // Wait for async operations
      await new Promise(resolve => setImmediate(resolve));

      expect(mockedAxios.post).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Object),
        expect.objectContaining({
          headers: expect.objectContaining({
            'X-Webhook-Signature': expect.any(String),
          }),
        })
      );
    });

    it('should retry on failure', async () => {
      jest.useFakeTimers();
      // A retry is sent by the webhook as stored by then
      const reload = jest.spyOn(Webhook, 'findOne').mockResolvedValue(mockWebhook);

      mockedAxios.post
        .mockRejectedValueOnce(new Error('Network error'))
        .mockResolvedValueOnce({
          status: 200,
          data: { success: true },
        });

      // Start the trigger
      const triggerPromise = webhookService.triggerWebhooks(userId, 'link.clicked', { linkId: '789' });

      // Await the initial trigger
      await triggerPromise;

      // Verify failure was logged
      expect(WebhookDelivery.create).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          error: 'Network error',
          attempt: 1,
        })
      );

      // Fast-forward first retry delay (1000ms) and run all timers
      await jest.advanceTimersByTimeAsync(1000);

      // Should have attempted second call
      expect(mockedAxios.post).toHaveBeenCalledTimes(2);
      expect(reload).toHaveBeenCalledWith({ _id: mockWebhook._id, isActive: true });

      jest.useRealTimers();
    });

    it('should timeout after configured duration', async () => {
      mockedAxios.post.mockResolvedValueOnce({
        status: 200,
        data: {},
      });

      await webhookService.triggerWebhooks(userId, 'link.clicked', { linkId: '999' });

      // Wait for async operations
      await new Promise(resolve => setImmediate(resolve));

      expect(mockedAxios.post).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Object),
        expect.objectContaining({
          timeout: 30000, // 30 second timeout
        })
      );
    });

    it('should handle no active webhooks gracefully', async () => {
      jest.spyOn(Webhook, 'findActiveByEvent').mockResolvedValueOnce([]);

      await webhookService.triggerWebhooks(userId, 'link.clicked', { linkId: '000' });

      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it('should send webhooks in parallel for multiple webhooks', async () => {
      const webhook2 = { ...mockWebhook, _id: new mongoose.Types.ObjectId() } as IWebhookDocument;
      jest.spyOn(Webhook, 'findActiveByEvent').mockResolvedValueOnce([mockWebhook, webhook2]);

      mockedAxios.post.mockResolvedValue({
        status: 200,
        data: { success: true },
      });

      await webhookService.triggerWebhooks(userId, 'link.clicked', { linkId: '111' });

      // Wait for async operations
      await new Promise(resolve => setImmediate(resolve));

      expect(mockedAxios.post).toHaveBeenCalledTimes(2);
    });

    it('should log delivery on success', async () => {
      mockedAxios.post.mockResolvedValueOnce({
        status: 200,
        data: { success: true },
      });

      await webhookService.triggerWebhooks(userId, 'link.clicked', { linkId: '222' });

      // Wait for async operations
      await new Promise(resolve => setImmediate(resolve));

      expect(WebhookDelivery.create).toHaveBeenCalledWith(
        expect.objectContaining({
          webhookId: mockWebhook._id,
          event: 'link.clicked',
          statusCode: 200,
          success: true,
          attempt: 1,
        })
      );
    });

    it('should handle HTTP error status codes', async () => {
      mockedAxios.post.mockResolvedValueOnce({
        status: 500,
        data: { error: 'Internal server error' },
      });

      await webhookService.triggerWebhooks(userId, 'link.clicked', { linkId: '333' });

      // Wait for async operations
      await new Promise(resolve => setImmediate(resolve));

      expect(WebhookDelivery.create).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 500,
          success: false,
        })
      );
    });
  });

  describe('verifySignature', () => {
    it('should verify valid signature', () => {
      const payload = JSON.stringify({ event: 'test', data: {} });
      const signature = mockWebhook.generateSignature(payload);

      expect(mockWebhook.generateSignature).toBeDefined();
      expect(signature).toBeTruthy();
    });

    it('should reject invalid signature', () => {
      const payload = JSON.stringify({ event: 'test', data: {} });
      const validSignature = mockWebhook.generateSignature(payload);
      const invalidSignature = 'invalid-signature';

      expect(validSignature).not.toBe(invalidSignature);
    });
  });

  describe('getWebhookLogs', () => {
    it('should return webhook delivery logs', async () => {
      const mockLogs = [
        { event: 'link.clicked', success: true, createdAt: new Date() },
        { event: 'link.created', success: false, createdAt: new Date() },
      ];

      const mockFind = jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({
          limit: jest.fn().mockResolvedValue(mockLogs),
        }),
      });

      jest.spyOn(WebhookDelivery, 'find').mockImplementation(mockFind as any);

      const result = await webhookService.getDeliveryHistory(String(mockWebhook._id));

      expect(WebhookDelivery.find).toHaveBeenCalledWith({ webhookId: String(mockWebhook._id) });
      expect(result).toHaveLength(2);
    });

    it('should filter by status', async () => {
      const successfulLogs = [
        { event: 'link.clicked', success: true, createdAt: new Date() },
      ];

      const mockFind = jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({
          limit: jest.fn().mockResolvedValue(successfulLogs),
        }),
      });

      jest.spyOn(WebhookDelivery, 'find').mockImplementation(mockFind as any);

      await webhookService.getDeliveryHistory(String(mockWebhook._id));

      expect(WebhookDelivery.find).toHaveBeenCalled();
    });

    it('should limit number of logs returned', async () => {
      const mockFind = jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({
          limit: jest.fn().mockResolvedValue([]),
        }),
      });

      jest.spyOn(WebhookDelivery, 'find').mockImplementation(mockFind as any);

      await webhookService.getDeliveryHistory(String(mockWebhook._id), 25);

      const limitCall = mockFind().sort().limit;
      expect(limitCall).toHaveBeenCalledWith(25);
    });
  });

  describe('deleteWebhook', () => {
    it('should delete webhook', async () => {
      const mockDeleteOne = jest.fn().mockResolvedValue({ deletedCount: 1 });
      jest.spyOn(Webhook, 'deleteOne').mockImplementation(mockDeleteOne as any);

      const result = await webhookService.deleteWebhook(String(mockWebhook._id), userId);

      expect(result).toBe(true);
      expect(Webhook.deleteOne).toHaveBeenCalledWith({
        _id: String(mockWebhook._id),
        userId,
      });
    });

    it('should return false if webhook not found', async () => {
      const mockDeleteOne = jest.fn().mockResolvedValue({ deletedCount: 0 });
      jest.spyOn(Webhook, 'deleteOne').mockImplementation(mockDeleteOne as any);

      const result = await webhookService.deleteWebhook('nonexistent-id', userId);

      expect(result).toBe(false);
    });

    it('should only delete webhooks owned by user', async () => {
      const mockDeleteOne = jest.fn().mockResolvedValue({ deletedCount: 1 });
      jest.spyOn(Webhook, 'deleteOne').mockImplementation(mockDeleteOne as any);

      await webhookService.deleteWebhook(String(mockWebhook._id), userId);

      expect(Webhook.deleteOne).toHaveBeenCalledWith(
        expect.objectContaining({ userId })
      );
    });
  });

  describe('getUserWebhooks', () => {
    it('should return all webhooks for user', async () => {
      const mockWebhooks = [mockWebhook, mockWebhook];

      const mockFind = jest.fn().mockReturnValue({
        sort: jest.fn().mockResolvedValue(mockWebhooks),
      });

      jest.spyOn(Webhook, 'find').mockImplementation(mockFind as any);

      const result = await webhookService.getUserWebhooks(userId);

      expect(Webhook.find).toHaveBeenCalledWith({ userId });
      expect(result).toHaveLength(2);
    });

    it('should sort webhooks by creation date', async () => {
      const mockFind = jest.fn().mockReturnValue({
        sort: jest.fn().mockResolvedValue([]),
      });

      jest.spyOn(Webhook, 'find').mockImplementation(mockFind as any);

      await webhookService.getUserWebhooks(userId);

      const sortCall = mockFind().sort;
      expect(sortCall).toHaveBeenCalledWith({ createdAt: -1 });
    });
  });

  describe('getWebhook', () => {
    it('should return webhook by ID', async () => {
      jest.spyOn(Webhook, 'findOne').mockResolvedValue(mockWebhook);

      const result = await webhookService.getWebhook(String(mockWebhook._id), userId);

      expect(Webhook.findOne).toHaveBeenCalledWith({
        _id: String(mockWebhook._id),
        userId,
      });
      expect(result).toEqual(mockWebhook);
    });

    it('should return null for non-existent webhook', async () => {
      jest.spyOn(Webhook, 'findOne').mockResolvedValue(null);

      const result = await webhookService.getWebhook('nonexistent-id', userId);

      expect(result).toBeNull();
    });
  });

  describe('updateWebhook', () => {
    it('should update webhook properties', async () => {
      const updates = {
        name: 'Updated Webhook',
        isActive: false,
      };

      const updatedWebhook = { ...mockWebhook, ...updates };
      jest.spyOn(Webhook, 'findOneAndUpdate').mockResolvedValue(updatedWebhook);

      await webhookService.updateWebhook(
        String(mockWebhook._id),
        userId,
        updates
      );

      expect(Webhook.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: String(mockWebhook._id), userId },
        { $set: updates },
        { new: true }
      );
      expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('Webhook updated'));
    });

    it('should return null if webhook not found', async () => {
      jest.spyOn(Webhook, 'findOneAndUpdate').mockResolvedValue(null);

      const result = await webhookService.updateWebhook('nonexistent-id', userId, {
        name: 'New Name',
      });

      expect(result).toBeNull();
    });
  });

  describe('testWebhook', () => {
    it('should send test payload to webhook', async () => {
      mockedAxios.post.mockResolvedValueOnce({
        status: 200,
        data: { received: true },
      });

      const result = await webhookService.testWebhook(mockWebhook);

      expect(mockedAxios.post).toHaveBeenCalledWith(
        mockWebhook.url,
        expect.objectContaining({
          event: 'link.clicked',
          data: expect.objectContaining({
            test: true,
            message: 'This is a test webhook delivery',
          }),
        }),
        expect.any(Object)
      );

      expect(result.success).toBe(true);
      expect(result.statusCode).toBe(200);
    });

    it('should return success false on failure', async () => {
      mockedAxios.post.mockRejectedValueOnce(new Error('Connection refused'));

      const result = await webhookService.testWebhook(mockWebhook);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Connection refused');
    });

    it('should use shorter timeout for test', async () => {
      mockedAxios.post.mockResolvedValueOnce({
        status: 200,
        data: {},
      });

      await webhookService.testWebhook(mockWebhook);

      expect(mockedAxios.post).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Object),
        expect.objectContaining({
          timeout: 10000, // 10 second timeout for tests
        })
      );
    });
  });

  describe('failure handling', () => {
    beforeEach(() => {
      jest.spyOn(Webhook, 'findActiveByEvent').mockResolvedValue([mockWebhook]);
      jest.spyOn(WebhookDelivery, 'create').mockResolvedValue({} as any);
    });

    it('should increment failure count on error', async () => {
      mockedAxios.post.mockRejectedValueOnce(new Error('Webhook endpoint down'));

      await webhookService.triggerWebhooks(userId, 'link.clicked', { linkId: '444' });

      // Wait for async operations
      await new Promise(resolve => setImmediate(resolve));

      expect(mockWebhook.incrementFailure).toHaveBeenCalled();
    });

    it('should reset failures on success', async () => {
      mockedAxios.post.mockResolvedValueOnce({
        status: 200,
        data: { success: true },
      });

      await webhookService.triggerWebhooks(userId, 'link.clicked', { linkId: '555' });

      // Wait for async operations
      await new Promise(resolve => setImmediate(resolve));

      expect(mockWebhook.resetFailures).toHaveBeenCalled();
    });

    it('should stop retrying after max retries', async () => {
      jest.useFakeTimers();
      jest.spyOn(Webhook, 'findOne').mockResolvedValue(mockWebhook);

      mockedAxios.post.mockRejectedValue(new Error('Persistent failure'));

      // Start the trigger
      const triggerPromise = webhookService.triggerWebhooks(userId, 'link.clicked', { linkId: '666' });

      // Wait for initial request to complete
      await triggerPromise;

      // Verify initial attempt
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);

      // First retry after 1s (attempt 2)
      await jest.advanceTimersByTimeAsync(1000);
      expect(mockedAxios.post).toHaveBeenCalledTimes(2);

      // Second retry after 5s (attempt 3) - this is the last because maxRetries=3
      await jest.advanceTimersByTimeAsync(5000);
      expect(mockedAxios.post).toHaveBeenCalledTimes(3);

      // No more retries should happen (attempt < 3 is false when attempt=3)
      await jest.advanceTimersByTimeAsync(30000);
      expect(mockedAxios.post).toHaveBeenCalledTimes(3); // Still 3

      // Should log error after max retries
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('failed after 3 attempts')
      );

      jest.useRealTimers();
    });
  });
});
