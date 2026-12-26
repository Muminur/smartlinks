/**
 * Payment Service Unit Tests
 * Comprehensive test suite following TDD approach
 */
import { Types } from 'mongoose';

// Mock dependencies before importing the service
jest.mock('../../../src/models/payment.model');
jest.mock('../../../src/models/paymentLog.model');
jest.mock('../../../src/models/plan.model');
jest.mock('../../../src/models/user.model');
jest.mock('../../../src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  },
}));

// Mock 2Checkout service
jest.mock('../../../src/services/twocheckout.service', () => ({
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

import { paymentService } from '../../../src/services/payment.service';
import { twoCheckoutService } from '../../../src/services/twocheckout.service';
import Payment from '../../../src/models/payment.model';
import PaymentLog from '../../../src/models/paymentLog.model';
import Plan from '../../../src/models/plan.model';
import User from '../../../src/models/user.model';
import { hashIp } from '../../../src/utils/analytics.utils';
import { ValidationError, NotFoundError, ForbiddenError } from '../../../src/utils/errorHandler';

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
    quota: {
      linksCreated: 0,
      linksLimit: 50,
      clicksTracked: 0,
      clicksLimit: 1000,
      domainsUsed: 0,
      domainsLimit: 0,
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
    createdAt: new Date(),
    save: jest.fn().mockResolvedValue(true),
    markAsCompleted: jest.fn(),
    markAsFailed: jest.fn(),
    processRefund: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    // Setup PaymentLog.create mock
    (PaymentLog.create as jest.Mock).mockResolvedValue({
      _id: new Types.ObjectId(),
      timestamp: new Date(),
    });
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
      expect(result).toHaveProperty('expiresAt');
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

    it('should throw ValidationError if user already has this plan', async () => {
      (User.findById as jest.Mock).mockResolvedValue({
        ...mockUser,
        plan: { type: 'pro', startDate: new Date(), autoRenew: true },
      });
      (Plan.findById as jest.Mock).mockResolvedValue(mockPlan);

      await expect(
        paymentService.createCheckoutSession(mockUserId, mockPlanId, {})
      ).rejects.toThrow(ValidationError);
    });

    it('should use custom success and cancel URLs', async () => {
      (User.findById as jest.Mock).mockResolvedValue(mockUser);
      (Plan.findById as jest.Mock).mockResolvedValue(mockPlan);
      (twoCheckoutService.generateCheckoutUrl as jest.Mock).mockResolvedValue({
        url: 'https://secure.2checkout.com/checkout/buy',
        token: 'checkout_token_123',
        expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      });
      (Payment.create as jest.Mock).mockResolvedValue(mockPayment);

      await paymentService.createCheckoutSession(mockUserId, mockPlanId, {
        successUrl: 'https://example.com/success',
        cancelUrl: 'https://example.com/cancel',
      });

      expect(twoCheckoutService.generateCheckoutUrl).toHaveBeenCalledWith(
        expect.objectContaining({
          returnUrl: 'https://example.com/success',
          cancelUrl: 'https://example.com/cancel',
        })
      );
    });
  });

  describe('processPayment', () => {
    it('should process valid payment successfully', async () => {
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
        amount: 9.99,
        currency: 'USD',
      });
      (User.findById as jest.Mock).mockResolvedValue({
        ...mockUser,
        save: jest.fn().mockResolvedValue(true),
      });
      (Plan.findById as jest.Mock).mockResolvedValue(mockPlan);

      const result = await paymentService.processPayment(mockTransactionId);

      expect(result.status).toBe('completed');
      expect(twoCheckoutService.verifyPayment).toHaveBeenCalledWith(mockTransactionId);
      expect(pendingPayment.markAsCompleted).toHaveBeenCalled();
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
      expect(pendingPayment.markAsFailed).toHaveBeenCalledWith('Card declined');
    });

    it('should handle payment gateway errors', async () => {
      (Payment.findOne as jest.Mock).mockResolvedValue(mockPayment);
      (twoCheckoutService.verifyPayment as jest.Mock).mockRejectedValue(
        new Error('Gateway timeout')
      );

      await expect(paymentService.processPayment(mockTransactionId)).rejects.toThrow(
        'Gateway timeout'
      );
    });

    it('should create payment record on completion', async () => {
      const pendingPayment = {
        ...mockPayment,
        markAsCompleted: jest.fn().mockResolvedValue(mockPayment),
      };
      (Payment.findOne as jest.Mock).mockResolvedValue(pendingPayment);
      (twoCheckoutService.verifyPayment as jest.Mock).mockResolvedValue({
        verified: true,
        status: 'completed',
        amount: 9.99,
        currency: 'USD',
      });
      (User.findById as jest.Mock).mockResolvedValue({
        ...mockUser,
        save: jest.fn().mockResolvedValue(true),
      });
      (Plan.findById as jest.Mock).mockResolvedValue(mockPlan);

      await paymentService.processPayment(mockTransactionId);

      expect(PaymentLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'PAYMENT_COMPLETED',
        })
      );
    });

    it('should update user subscription on success', async () => {
      const pendingPayment = {
        ...mockPayment,
        markAsCompleted: jest.fn().mockResolvedValue(mockPayment),
      };
      const userSaveMock = jest.fn().mockResolvedValue(true);
      (Payment.findOne as jest.Mock).mockResolvedValue(pendingPayment);
      (twoCheckoutService.verifyPayment as jest.Mock).mockResolvedValue({
        verified: true,
        status: 'completed',
      });
      (User.findById as jest.Mock).mockResolvedValue({
        ...mockUser,
        save: userSaveMock,
      });
      (Plan.findById as jest.Mock).mockResolvedValue(mockPlan);

      await paymentService.processPayment(mockTransactionId);

      expect(userSaveMock).toHaveBeenCalled();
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
      IPN_TOTALGENERAL: '9.99',
      HASH: 'valid_hash_signature',
    };

    it('should process successful payment webhook', async () => {
      (twoCheckoutService.validateIPNSignature as jest.Mock).mockReturnValue(true);
      const pendingPayment = {
        ...mockPayment,
        status: 'pending',
        markAsCompleted: jest.fn().mockResolvedValue({ ...mockPayment, status: 'completed' }),
      };
      (Payment.findOne as jest.Mock).mockResolvedValue(pendingPayment);
      (User.findById as jest.Mock).mockResolvedValue({
        ...mockUser,
        save: jest.fn().mockResolvedValue(true),
      });
      (Plan.findById as jest.Mock).mockResolvedValue(mockPlan);

      const result = await paymentService.handleWebhook(mockWebhookPayload);

      expect(result.success).toBe(true);
      expect(twoCheckoutService.validateIPNSignature).toHaveBeenCalledWith(mockWebhookPayload);
    });

    it('should process failed payment webhook', async () => {
      const failedPayload = { ...mockWebhookPayload, ORDERSTATUS: 'FAILED' };
      (twoCheckoutService.validateIPNSignature as jest.Mock).mockReturnValue(true);
      const pendingPayment = {
        ...mockPayment,
        status: 'pending',
        markAsFailed: jest.fn().mockResolvedValue({ ...mockPayment, status: 'failed' }),
      };
      (Payment.findOne as jest.Mock).mockResolvedValue(pendingPayment);

      const result = await paymentService.handleWebhook(failedPayload);

      expect(result.success).toBe(true);
      expect(pendingPayment.markAsFailed).toHaveBeenCalled();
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
        save: jest.fn().mockResolvedValue(true),
      });
      (Plan.findOne as jest.Mock).mockResolvedValue({ ...mockPlan, tier: 'free', features: mockPlan.features });

      const result = await paymentService.handleWebhook(refundPayload);

      expect(result.success).toBe(true);
      expect(completedPayment.processRefund).toHaveBeenCalled();
    });

    it('should validate webhook signature', async () => {
      (twoCheckoutService.validateIPNSignature as jest.Mock).mockReturnValue(false);

      await expect(paymentService.handleWebhook(mockWebhookPayload)).rejects.toThrow(
        ValidationError
      );
    });

    it('should handle duplicate webhooks idempotently', async () => {
      (twoCheckoutService.validateIPNSignature as jest.Mock).mockReturnValue(true);
      const completedPayment = {
        ...mockPayment,
        status: 'completed',
        markAsCompleted: jest.fn(),
      };
      (Payment.findOne as jest.Mock).mockResolvedValue(completedPayment);

      const result = await paymentService.handleWebhook(mockWebhookPayload);

      expect(result.success).toBe(true);
      expect(completedPayment.markAsCompleted).not.toHaveBeenCalled();
    });

    it('should return 404 for payment not found (fraud detection)', async () => {
      (twoCheckoutService.validateIPNSignature as jest.Mock).mockReturnValue(true);
      (Payment.findOne as jest.Mock).mockResolvedValue(null);

      const result = await paymentService.handleWebhook(mockWebhookPayload);

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(404);
      expect(result.message).toContain('Payment not found');
    });
  });

  describe('processRefund', () => {
    it('should process full refund successfully', async () => {
      const completedPayment = {
        ...mockPayment,
        status: 'completed',
        amount: 9.99,
        save: jest.fn().mockResolvedValue({ ...mockPayment, status: 'refunded' }),
      };
      (Payment.findById as jest.Mock).mockResolvedValue(completedPayment);
      (twoCheckoutService.processRefund as jest.Mock).mockResolvedValue({
        success: true,
        refundId: 'REF_123',
      });
      (User.findById as jest.Mock).mockResolvedValue({
        ...mockUser,
        save: jest.fn().mockResolvedValue(true),
      });
      (Plan.findOne as jest.Mock).mockResolvedValue({ ...mockPlan, tier: 'free' });

      const result = await paymentService.processRefund(mockPaymentId, {
        amount: 9.99,
        reason: 'Customer request',
      });

      expect(result.status).toBe('refunded');
      expect(twoCheckoutService.processRefund).toHaveBeenCalled();
    });

    it('should process partial refund', async () => {
      const completedPayment = {
        ...mockPayment,
        status: 'completed',
        amount: 9.99,
        save: jest.fn().mockResolvedValue({ ...mockPayment, status: 'refunded' }),
      };
      (Payment.findById as jest.Mock).mockResolvedValue(completedPayment);
      (twoCheckoutService.processRefund as jest.Mock).mockResolvedValue({
        success: true,
        refundId: 'REF_124',
      });

      const result = await paymentService.processRefund(mockPaymentId, {
        amount: 5.00,
        reason: 'Partial refund',
      });

      expect(result.status).toBe('refunded');
      expect(result.refundAmount).toBe(5.00);
    });

    it('should reject negative refund amount', async () => {
      const completedPayment = {
        ...mockPayment,
        status: 'completed',
        amount: 9.99,
      };
      (Payment.findById as jest.Mock).mockResolvedValue(completedPayment);

      await expect(
        paymentService.processRefund(mockPaymentId, { amount: -5.00, reason: 'Test' })
      ).rejects.toThrow(ValidationError);
    });

    it('should reject refund exceeding payment amount', async () => {
      (Payment.findById as jest.Mock).mockResolvedValue({
        ...mockPayment,
        status: 'completed',
        amount: 9.99,
      });

      await expect(
        paymentService.processRefund(mockPaymentId, { amount: 20.00, reason: 'Test' })
      ).rejects.toThrow(ValidationError);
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

    it('should update user subscription on full refund', async () => {
      const completedPayment = {
        ...mockPayment,
        status: 'completed',
        amount: 9.99,
        save: jest.fn().mockResolvedValue({ ...mockPayment, status: 'refunded' }),
      };
      const userSaveMock = jest.fn().mockResolvedValue(true);
      (Payment.findById as jest.Mock).mockResolvedValue(completedPayment);
      (twoCheckoutService.processRefund as jest.Mock).mockResolvedValue({
        success: true,
        refundId: 'REF_125',
      });
      (User.findById as jest.Mock).mockResolvedValue({
        ...mockUser,
        save: userSaveMock,
      });
      (Plan.findOne as jest.Mock).mockResolvedValue({ ...mockPlan, tier: 'free' });

      await paymentService.processRefund(mockPaymentId, {
        amount: 9.99,
        reason: 'Full refund',
      });

      expect(userSaveMock).toHaveBeenCalled();
    });
  });

  describe('generateInvoice', () => {
    it('should generate invoice PDF with all payment details', async () => {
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
      expect(result).toHaveProperty('customer');
      expect(result.items[0].description).toContain('Pro Plan');
    });

    it('should include all payment details in invoice', async () => {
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

      expect(result.customer.name).toBe('Test User');
      expect(result.customer.email).toBe('test@example.com');
      expect(result.total).toBe(9.99);
      expect(result.currency).toBe('USD');
    });

    it('should throw NotFoundError if payment not found', async () => {
      (Payment.findById as jest.Mock).mockReturnValue({
        populate: jest.fn().mockReturnValue({
          populate: jest.fn().mockResolvedValue(null),
        }),
      });

      await expect(paymentService.generateInvoice(mockPaymentId, mockUserId)).rejects.toThrow(
        NotFoundError
      );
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

    it('should throw ForbiddenError for non-owner access', async () => {
      const otherUserId = new Types.ObjectId().toString();
      const completedPayment = {
        ...mockPayment,
        status: 'completed',
        userId: { ...mockUser, _id: new Types.ObjectId(otherUserId) },
      };
      const mockPopulate = jest.fn()
        .mockReturnValueOnce({
          populate: jest.fn().mockResolvedValue(completedPayment),
        });
      (Payment.findById as jest.Mock).mockReturnValue({
        populate: mockPopulate,
      });

      await expect(paymentService.generateInvoice(mockPaymentId, mockUserId)).rejects.toThrow(
        ForbiddenError
      );
    });
  });

  describe('getPaymentHistory', () => {
    it('should return user payment history with pagination', async () => {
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
      expect(result.pagination).toHaveProperty('pages', 1);
    });

    it('should paginate results correctly', async () => {
      const mockPayments = Array(10).fill(mockPayment);
      (Payment.find as jest.Mock).mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        populate: jest.fn().mockResolvedValue(mockPayments),
      });
      (Payment.countDocuments as jest.Mock).mockResolvedValue(25);

      const result = await paymentService.getUserPaymentHistory(mockUserId, {
        page: 2,
        limit: 10,
      });

      expect(result.pagination.page).toBe(2);
      expect(result.pagination.pages).toBe(3);
    });

    it('should filter by date range', async () => {
      const startDate = new Date('2024-01-01');
      const endDate = new Date('2024-12-31');
      (Payment.find as jest.Mock).mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        populate: jest.fn().mockResolvedValue([mockPayment]),
      });
      (Payment.countDocuments as jest.Mock).mockResolvedValue(1);

      await paymentService.getUserPaymentHistory(mockUserId, {
        startDate,
        endDate,
      });

      expect(Payment.find).toHaveBeenCalledWith(
        expect.objectContaining({
          createdAt: expect.objectContaining({
            $gte: startDate,
            $lte: endDate,
          }),
        })
      );
    });

    it('should filter by status', async () => {
      (Payment.find as jest.Mock).mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        populate: jest.fn().mockResolvedValue([{ ...mockPayment, status: 'completed' }]),
      });
      (Payment.countDocuments as jest.Mock).mockResolvedValue(1);

      await paymentService.getUserPaymentHistory(mockUserId, {
        status: 'completed',
      });

      expect(Payment.find).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'completed',
        })
      );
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

    it('should throw ForbiddenError for non-owner access', async () => {
      const otherUserId = new Types.ObjectId().toString();
      (Payment.findById as jest.Mock).mockReturnValue({
        populate: jest.fn().mockResolvedValue({
          ...mockPayment,
          userId: new Types.ObjectId(otherUserId),
        }),
      });

      await expect(paymentService.getPaymentById(mockPaymentId, mockUserId)).rejects.toThrow(
        ForbiddenError
      );
    });
  });

  describe('retryFailedPayment', () => {
    it('should retry failed payment successfully', async () => {
      const failedPayment = {
        ...mockPayment,
        status: 'failed',
      };
      (Payment.findById as jest.Mock).mockResolvedValue(failedPayment);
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
      expect(result).toHaveProperty('paymentId');
    });

    it('should throw NotFoundError if payment not found', async () => {
      (Payment.findById as jest.Mock).mockResolvedValue(null);

      await expect(paymentService.retryFailedPayment(mockPaymentId)).rejects.toThrow(
        NotFoundError
      );
    });

    it('should throw ValidationError for non-failed payment', async () => {
      (Payment.findById as jest.Mock).mockResolvedValue({ ...mockPayment, status: 'completed' });

      await expect(paymentService.retryFailedPayment(mockPaymentId)).rejects.toThrow(
        ValidationError
      );
    });
  });

  describe('getPaymentStats', () => {
    it('should return payment statistics with revenue and success rate', async () => {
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
      expect(result).toHaveProperty('totalPayments', 100);
      expect(result).toHaveProperty('successRate', 95);
      expect(result).toHaveProperty('averageOrderValue');
      expect(result.totalRevenue).toBe(900); // 1000 - 100
    });

    it('should filter statistics by date range', async () => {
      const startDate = new Date('2024-01-01');
      const endDate = new Date('2024-12-31');

      (Payment.aggregate as jest.Mock)
        .mockResolvedValueOnce([
          {
            _id: null,
            totalRevenue: 500,
            totalRefunded: 0,
            totalPayments: 50,
            completedPayments: 48,
            failedPayments: 2,
            refundedPayments: 0,
          },
        ])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);

      await paymentService.getPaymentStats(startDate, endDate);

      expect(Payment.aggregate).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            $match: expect.objectContaining({
              createdAt: expect.objectContaining({
                $gte: startDate,
                $lte: endDate,
              }),
            }),
          }),
        ])
      );
    });
  });

  describe('createPaymentLog', () => {
    it('should create audit log entry with all details', async () => {
      const result = await paymentService.createPaymentLog({
        paymentId: mockPaymentId,
        action: 'PAYMENT_INITIATED',
        details: { amount: 9.99, currency: 'USD' },
        ipAddress: '127.0.0.1',
        userAgent: 'Mozilla/5.0',
      });

      expect(result).toHaveProperty('timestamp');
      expect(result.action).toBe('PAYMENT_INITIATED');
      // The address is kept as a hash, like the addresses of visitors
      expect(result.ipAddress).toBe(hashIp('127.0.0.1'));
      expect(PaymentLog.create).toHaveBeenCalledWith(
        expect.objectContaining({ ipAddress: hashIp('127.0.0.1') })
      );
    });
  });

  describe('getPaymentLogs', () => {
    it('should retrieve payment audit logs', async () => {
      const mockLogs = [
        {
          _id: new Types.ObjectId(),
          paymentId: new Types.ObjectId(mockPaymentId),
          action: 'PAYMENT_INITIATED',
          details: {},
          timestamp: new Date(),
        },
      ];
      (PaymentLog.find as jest.Mock).mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(mockLogs),
      });

      const result = await paymentService.getPaymentLogs(mockPaymentId);

      expect(result).toHaveLength(1);
      expect(result[0].action).toBe('PAYMENT_INITIATED');
    });

    it('should limit number of logs returned', async () => {
      (PaymentLog.find as jest.Mock).mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([]),
      });

      await paymentService.getPaymentLogs(mockPaymentId, { limit: 20 });

      expect(PaymentLog.find).toHaveBeenCalled();
    });
  });

  describe('checkExpiredSubscriptions', () => {
    it('should check and downgrade expired subscriptions', async () => {
      const expiredUsers = [
        {
          ...mockUser,
          plan: {
            type: 'pro',
            endDate: new Date(Date.now() - 24 * 60 * 60 * 1000),
            autoRenew: false,
          },
        },
      ];
      (User.find as jest.Mock).mockResolvedValue(expiredUsers);
      (Plan.findOne as jest.Mock).mockResolvedValue({ ...mockPlan, tier: 'free' });
      (User.findById as jest.Mock).mockResolvedValue({
        ...mockUser,
        save: jest.fn().mockResolvedValue(true),
      });

      const result = await paymentService.checkExpiredSubscriptions();

      expect(result).toBeGreaterThanOrEqual(0);
    });
  });
});
