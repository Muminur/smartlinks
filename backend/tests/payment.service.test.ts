/**
 * Payment Service Unit Tests
 * Following TDD approach - tests written first
 */
import { Types } from 'mongoose';

// Mock dependencies before importing the service
jest.mock('../src/models/payment.model');
jest.mock('../src/models/plan.model');
jest.mock('../src/models/user.model');
jest.mock('../src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  },
}));

// Mock 2Checkout service
jest.mock('../src/services/twocheckout.service', () => ({
  twoCheckoutService: {
    createOrder: jest.fn(),
    verifyPayment: jest.fn(),
    processRefund: jest.fn(),
    getOrderDetails: jest.fn(),
    validateIPNSignature: jest.fn(),
    generateCheckoutUrl: jest.fn(),
    generateIPNResponse: jest.fn().mockReturnValue('<EPAYMENT>test</EPAYMENT>'),
  },
}));

import { paymentService } from '../src/services/payment.service';
import { twoCheckoutService } from '../src/services/twocheckout.service';
import Payment from '../src/models/payment.model';
import Plan from '../src/models/plan.model';
import User from '../src/models/user.model';
import { ValidationError, NotFoundError } from '../src/utils/errorHandler';

describe('PaymentService', () => {
  const mockUserId = new Types.ObjectId().toString();
  const mockPlanId = new Types.ObjectId().toString();
  const mockPaymentId = new Types.ObjectId().toString();
  const mockTransactionId = 'TXN_123456789';

  const mockUser = {
    _id: new Types.ObjectId(mockUserId),
    email: 'test@example.com',
    name: 'Test User',
    plan: {
      type: 'free',
      startDate: new Date(),
      endDate: null,
      autoRenew: false,
    },
    save: jest.fn().mockResolvedValue(true),
  };

  const mockPlan = {
    _id: new Types.ObjectId(mockPlanId),
    name: 'Pro Plan',
    tier: 'pro',
    price: 9.99,
    currency: 'USD',
    billingCycle: 'monthly',
    twoCheckoutPlanId: '2CO_PRO_MONTHLY',
    features: {
      linksLimit: 1000,
      clicksLimit: 50000,
      customDomains: 3,
      analyticsRetention: 365,
    },
    isActive: true,
  };

  const mockPayment = {
    _id: new Types.ObjectId(mockPaymentId),
    userId: new Types.ObjectId(mockUserId),
    planId: new Types.ObjectId(mockPlanId),
    transactionId: mockTransactionId,
    amount: 9.99,
    currency: 'USD',
    status: 'pending',
    paymentMethod: 'credit_card',
    paymentGateway: '2checkout',
    billingDetails: {
      name: 'Test User',
      email: 'test@example.com',
    },
    invoiceNumber: 'INV-20240101-ABC123',
    save: jest.fn().mockResolvedValue(true),
    markAsCompleted: jest.fn(),
    markAsFailed: jest.fn(),
    processRefund: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('createCheckoutSession', () => {
    it('should create a checkout session successfully', async () => {
      (User.findById as jest.Mock).mockResolvedValue({
        ...mockUser,
        plan: { type: 'free', startDate: new Date(), autoRenew: false },
      });
      (Plan.findById as jest.Mock).mockResolvedValue(mockPlan);
      (twoCheckoutService.generateCheckoutUrl as jest.Mock).mockResolvedValue({
        url: 'https://secure.2checkout.com/checkout/buy',
        token: 'checkout_token_123',
        expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      });
      (Payment.create as jest.Mock).mockResolvedValue(mockPayment);

      const result = await paymentService.createCheckoutSession(mockUserId, mockPlanId, {
        billingDetails: {
          name: 'Test User',
          email: 'test@example.com',
        },
      });

      expect(result).toHaveProperty('checkoutUrl');
      expect(result).toHaveProperty('paymentId');
      expect(User.findById).toHaveBeenCalledWith(mockUserId);
      expect(Plan.findById).toHaveBeenCalledWith(mockPlanId);
    });

    it('should throw NotFoundError if user not found', async () => {
      (User.findById as jest.Mock).mockResolvedValue(null);

      await expect(
        paymentService.createCheckoutSession(mockUserId, mockPlanId, {})
      ).rejects.toThrow(NotFoundError);
    });

    it('should throw NotFoundError if plan not found', async () => {
      (User.findById as jest.Mock).mockResolvedValue(mockUser);
      (Plan.findById as jest.Mock).mockResolvedValue(null);

      await expect(
        paymentService.createCheckoutSession(mockUserId, mockPlanId, {})
      ).rejects.toThrow(NotFoundError);
    });

    it('should throw ValidationError for inactive plan', async () => {
      (User.findById as jest.Mock).mockResolvedValue(mockUser);
      (Plan.findById as jest.Mock).mockResolvedValue({ ...mockPlan, isActive: false });

      await expect(
        paymentService.createCheckoutSession(mockUserId, mockPlanId, {})
      ).rejects.toThrow(ValidationError);
    });

    it('should throw ValidationError for free plan', async () => {
      (User.findById as jest.Mock).mockResolvedValue(mockUser);
      (Plan.findById as jest.Mock).mockResolvedValue({ ...mockPlan, tier: 'free', price: 0 });

      await expect(
        paymentService.createCheckoutSession(mockUserId, mockPlanId, {})
      ).rejects.toThrow(ValidationError);
    });
  });

  describe('processPayment', () => {
    it('should process a payment successfully', async () => {
      const pendingPayment = {
        ...mockPayment,
        status: 'pending',
        markAsCompleted: jest.fn().mockImplementation(async function(this: { status: string }) {
          this.status = 'completed';
          return this;
        }),
      };
      (Payment.findOne as jest.Mock).mockResolvedValue(pendingPayment);
      (twoCheckoutService.verifyPayment as jest.Mock).mockResolvedValue({
        verified: true,
        status: 'completed',
        transactionId: mockTransactionId,
      });
      (User.findById as jest.Mock).mockResolvedValue({
        ...mockUser,
        quota: { linksCreated: 0, linksLimit: 50, clicksTracked: 0, clicksLimit: 1000, domainsUsed: 0, domainsLimit: 0 },
        save: jest.fn().mockResolvedValue(true),
      });
      (Plan.findById as jest.Mock).mockResolvedValue(mockPlan);

      const result = await paymentService.processPayment(mockTransactionId);

      expect(result.status).toBe('completed');
      expect(twoCheckoutService.verifyPayment).toHaveBeenCalledWith(mockTransactionId);
    });

    it('should throw NotFoundError if payment not found', async () => {
      (Payment.findOne as jest.Mock).mockResolvedValue(null);

      await expect(paymentService.processPayment(mockTransactionId)).rejects.toThrow(
        NotFoundError
      );
    });

    it('should mark payment as failed if verification fails', async () => {
      const pendingPayment = {
        ...mockPayment,
        status: 'pending',
        markAsFailed: jest.fn().mockImplementation(function(this: { status: string }) {
          this.status = 'failed';
          return Promise.resolve(this);
        }),
      };
      (Payment.findOne as jest.Mock).mockResolvedValue(pendingPayment);
      (twoCheckoutService.verifyPayment as jest.Mock).mockResolvedValue({
        verified: false,
        status: 'failed',
        error: 'Card declined',
      });

      const result = await paymentService.processPayment(mockTransactionId);

      expect(result.status).toBe('failed');
      expect(pendingPayment.markAsFailed).toHaveBeenCalled();
    });
  });

  describe('handleWebhook', () => {
    const mockWebhookPayload = {
      REFNO: mockTransactionId,
      ORDERSTATUS: 'COMPLETE',
      IPN_PID: ['PROD123'],
      IPN_PNAME: ['Pro Plan'],
      IPN_PRICE: ['9.99'],
      IPN_QTY: ['1'],
      IPN_DATE: '20240101120000',
      HASH: 'valid_hash_signature',
    };

    it('should handle IPN webhook successfully', async () => {
      (twoCheckoutService.validateIPNSignature as jest.Mock).mockReturnValue(true);
      const pendingPayment = {
        ...mockPayment,
        status: 'pending',
        markAsCompleted: jest.fn().mockResolvedValue({ ...mockPayment, status: 'completed' }),
      };
      (Payment.findOne as jest.Mock).mockResolvedValue(pendingPayment);
      (User.findById as jest.Mock).mockResolvedValue({
        ...mockUser,
        quota: { linksCreated: 0, linksLimit: 50, clicksTracked: 0, clicksLimit: 1000, domainsUsed: 0, domainsLimit: 0 },
        save: jest.fn().mockResolvedValue(true),
      });
      (Plan.findById as jest.Mock).mockResolvedValue(mockPlan);

      const result = await paymentService.handleWebhook(mockWebhookPayload);

      expect(result.success).toBe(true);
      expect(twoCheckoutService.validateIPNSignature).toHaveBeenCalled();
    });

    it('should throw ValidationError for invalid IPN signature', async () => {
      (twoCheckoutService.validateIPNSignature as jest.Mock).mockReturnValue(false);

      await expect(paymentService.handleWebhook(mockWebhookPayload)).rejects.toThrow(
        ValidationError
      );
    });

    it('should handle refund webhook', async () => {
      const refundPayload = { ...mockWebhookPayload, ORDERSTATUS: 'REFUND' };
      (twoCheckoutService.validateIPNSignature as jest.Mock).mockReturnValue(true);
      const completedPayment = {
        ...mockPayment,
        status: 'completed',
        processRefund: jest.fn().mockResolvedValue({ ...mockPayment, status: 'refunded' }),
      };
      (Payment.findOne as jest.Mock).mockResolvedValue(completedPayment);
      (User.findById as jest.Mock).mockResolvedValue({
        ...mockUser,
        quota: { linksCreated: 0, linksLimit: 50, clicksTracked: 0, clicksLimit: 1000, domainsUsed: 0, domainsLimit: 0 },
        save: jest.fn().mockResolvedValue(true),
      });
      (Plan.findOne as jest.Mock).mockResolvedValue({ ...mockPlan, tier: 'free', features: mockPlan.features });

      const result = await paymentService.handleWebhook(refundPayload);

      expect(result.success).toBe(true);
    });
  });

  describe('processRefund', () => {
    it('should process a refund successfully', async () => {
      const completedPayment = {
        ...mockPayment,
        status: 'completed',
        amount: 9.99,
      };
      (Payment.findById as jest.Mock).mockResolvedValue(completedPayment);
      (twoCheckoutService.processRefund as jest.Mock).mockResolvedValue({
        success: true,
        refundId: 'REF_123',
      });
      completedPayment.save = jest.fn().mockResolvedValue({
        ...completedPayment,
        status: 'refunded',
      });

      const result = await paymentService.processRefund(mockPaymentId, {
        amount: 9.99,
        reason: 'Customer request',
      });

      expect(result.status).toBe('refunded');
      expect(twoCheckoutService.processRefund).toHaveBeenCalled();
    });

    it('should throw NotFoundError if payment not found', async () => {
      (Payment.findById as jest.Mock).mockResolvedValue(null);

      await expect(
        paymentService.processRefund(mockPaymentId, { amount: 9.99, reason: 'Test' })
      ).rejects.toThrow(NotFoundError);
    });

    it('should throw ValidationError for non-completed payment', async () => {
      (Payment.findById as jest.Mock).mockResolvedValue({ ...mockPayment, status: 'pending' });

      await expect(
        paymentService.processRefund(mockPaymentId, { amount: 9.99, reason: 'Test' })
      ).rejects.toThrow(ValidationError);
    });

    it('should throw ValidationError if refund amount exceeds payment amount', async () => {
      (Payment.findById as jest.Mock).mockResolvedValue({
        ...mockPayment,
        status: 'completed',
        amount: 9.99,
      });

      await expect(
        paymentService.processRefund(mockPaymentId, { amount: 20.00, reason: 'Test' })
      ).rejects.toThrow(ValidationError);
    });
  });

  describe('getUserPaymentHistory', () => {
    it('should return paginated payment history', async () => {
      const mockPayments = [mockPayment, { ...mockPayment, _id: new Types.ObjectId() }];
      (Payment.find as jest.Mock).mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        populate: jest.fn().mockResolvedValue(mockPayments),
      });
      (Payment.countDocuments as jest.Mock).mockResolvedValue(2);

      const result = await paymentService.getUserPaymentHistory(mockUserId, {
        page: 1,
        limit: 10,
      });

      expect(result.data).toHaveLength(2);
      expect(result.pagination).toHaveProperty('total', 2);
    });
  });

  describe('getPaymentById', () => {
    it('should return payment by ID for owner', async () => {
      (Payment.findById as jest.Mock).mockReturnValue({
        populate: jest.fn().mockResolvedValue(mockPayment),
      });

      const result = await paymentService.getPaymentById(mockPaymentId, mockUserId);

      expect((result._id as { toString: () => string }).toString()).toBe(mockPaymentId);
    });

    it('should throw NotFoundError if payment not found', async () => {
      (Payment.findById as jest.Mock).mockReturnValue({
        populate: jest.fn().mockResolvedValue(null),
      });

      await expect(paymentService.getPaymentById(mockPaymentId, mockUserId)).rejects.toThrow(
        NotFoundError
      );
    });
  });

  describe('generateInvoice', () => {
    it('should generate invoice for completed payment', async () => {
      const completedPayment = {
        ...mockPayment,
        status: 'completed',
        planId: mockPlan,
        userId: { ...mockUser, _id: new Types.ObjectId(mockUserId) },
      };
      const mockPopulate = jest.fn()
        .mockReturnValueOnce({
          populate: jest.fn().mockResolvedValue(completedPayment),
        });
      (Payment.findById as jest.Mock).mockReturnValue({
        populate: mockPopulate,
      });

      const result = await paymentService.generateInvoice(mockPaymentId, mockUserId);

      expect(result).toHaveProperty('invoiceNumber');
      expect(result).toHaveProperty('items');
      expect(result).toHaveProperty('total');
    });

    it('should throw ValidationError for non-completed payment', async () => {
      const pendingPayment = {
        ...mockPayment,
        status: 'pending',
        userId: { ...mockUser, _id: new Types.ObjectId(mockUserId) },
      };
      const mockPopulate = jest.fn()
        .mockReturnValueOnce({
          populate: jest.fn().mockResolvedValue(pendingPayment),
        });
      (Payment.findById as jest.Mock).mockReturnValue({
        populate: mockPopulate,
      });

      await expect(paymentService.generateInvoice(mockPaymentId, mockUserId)).rejects.toThrow(
        ValidationError
      );
    });
  });

  describe('retryFailedPayment', () => {
    it('should retry failed payment successfully', async () => {
      const failedPayment = {
        ...mockPayment,
        status: 'failed',
        save: jest.fn().mockResolvedValue({ ...mockPayment, status: 'pending' }),
      };
      (Payment.findById as jest.Mock).mockResolvedValue(failedPayment);
      (twoCheckoutService.createOrder as jest.Mock).mockResolvedValue({
        success: true,
        transactionId: 'NEW_TXN_123',
      });
      // User should have a different plan than the one being purchased
      (User.findById as jest.Mock).mockResolvedValue({
        ...mockUser,
        plan: { type: 'free', startDate: new Date(), autoRenew: false },
      });
      (Plan.findById as jest.Mock).mockResolvedValue(mockPlan);
      (twoCheckoutService.generateCheckoutUrl as jest.Mock).mockResolvedValue({
        url: 'https://secure.2checkout.com/checkout/buy',
        token: 'checkout_token_retry',
        expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      });
      (Payment.create as jest.Mock).mockResolvedValue({
        ...mockPayment,
        _id: new Types.ObjectId(),
      });

      const result = await paymentService.retryFailedPayment(mockPaymentId);

      expect(result).toHaveProperty('checkoutUrl');
    });

    it('should throw ValidationError for non-failed payment', async () => {
      (Payment.findById as jest.Mock).mockResolvedValue({ ...mockPayment, status: 'completed' });

      await expect(paymentService.retryFailedPayment(mockPaymentId)).rejects.toThrow(
        ValidationError
      );
    });
  });

  describe('getPaymentStats', () => {
    it('should return payment statistics', async () => {
      // First aggregate call returns main stats
      // Second aggregate call returns revenue by plan
      // Third aggregate call returns revenue by month
      (Payment.aggregate as jest.Mock)
        .mockResolvedValueOnce([
          {
            _id: null,
            totalRevenue: 1000,
            totalRefunded: 100,
            totalPayments: 100,
            completedPayments: 95,
            failedPayments: 5,
            refundedPayments: 2,
          },
        ])
        .mockResolvedValueOnce([
          { _id: mockPlanId, revenue: 1000, plan: { tier: 'pro' } },
        ])
        .mockResolvedValueOnce([
          { _id: { year: 2024, month: 1 }, revenue: 500 },
          { _id: { year: 2024, month: 2 }, revenue: 500 },
        ]);

      const result = await paymentService.getPaymentStats();

      expect(result).toHaveProperty('totalRevenue');
      expect(result).toHaveProperty('totalPayments');
      expect(result).toHaveProperty('successRate');
    });
  });

  describe('createPaymentLog', () => {
    it('should create audit log entry', async () => {
      const result = await paymentService.createPaymentLog({
        paymentId: mockPaymentId,
        action: 'CHECKOUT_INITIATED',
        details: { amount: 9.99, currency: 'USD' },
        ipAddress: '127.0.0.1',
      });

      expect(result).toHaveProperty('timestamp');
      expect(result.action).toBe('CHECKOUT_INITIATED');
    });
  });
});
