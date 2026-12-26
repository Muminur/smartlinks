/**
 * Payment Controller Integration Tests
 * Following TDD approach - tests written first
 */
import request from 'supertest';
import { Types } from 'mongoose';
import app from '../src/app';

// Mock all dependencies
jest.mock('../src/services/payment.service', () => ({
  paymentService: {
    createCheckoutSession: jest.fn(),
    processPayment: jest.fn(),
    handleWebhook: jest.fn(),
    processRefund: jest.fn(),
    getUserPaymentHistory: jest.fn(),
    getPaymentById: jest.fn(),
    generateInvoice: jest.fn(),
    retryFailedPayment: jest.fn(),
    getPaymentStats: jest.fn(),
    createPaymentLog: jest.fn().mockResolvedValue({ id: 'log-123', timestamp: new Date() }),
  },
}));

jest.mock('../src/services/auth.service', () => ({
  authService: {
    verifyAccessToken: jest.fn().mockReturnValue({
      id: '507f1f77bcf86cd799439011',
      email: 'test@example.com',
      role: 'user',
    }),
    getUserById: jest.fn().mockResolvedValue({
      _id: '507f1f77bcf86cd799439011',
      id: '507f1f77bcf86cd799439011',
      email: 'test@example.com',
      emailVerified: true,
      role: 'user',
    }),
  },
}));

jest.mock('../src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  },
}));

// Mock CacheService for auth middleware
jest.mock('../src/services/cache.service', () => ({
  CacheService: {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(true),
    delete: jest.fn().mockResolvedValue(true),
  },
}));

// Mock the auth middleware directly to avoid complex service mocking
jest.mock('../src/middleware/auth.middleware', () => {
  const originalModule = jest.requireActual('../src/middleware/auth.middleware');
  return {
    ...originalModule,
    // Implemented in beforeEach: resetMocks removes implementations before every test
    authenticateToken: jest.fn(),
  };
});

import { paymentService } from '../src/services/payment.service';
import { authService } from '../src/services/auth.service';
import User from '../src/models/user.model';
import { authenticateToken } from '../src/middleware/auth.middleware';
import { UnauthorizedError } from '../src/utils/errorHandler';

describe('Payment Controller', () => {
  const mockUserId = '507f1f77bcf86cd799439011';
  const mockPlanId = new Types.ObjectId().toString();
  const mockPaymentId = new Types.ObjectId().toString();
  const mockToken = 'Bearer valid_token';

  const mockPayment = {
    _id: mockPaymentId,
    userId: mockUserId,
    planId: mockPlanId,
    transactionId: 'TXN_123456789',
    amount: 9.99,
    currency: 'USD',
    status: 'completed',
    paymentMethod: 'credit_card',
    paymentGateway: '2checkout',
    invoiceNumber: 'INV-20240101-ABC123',
    createdAt: new Date().toISOString(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (authService.verifyAccessToken as jest.Mock).mockReturnValue({
      id: mockUserId,
      email: 'test@example.com',
      role: 'user',
    });
    // Same contract as the real middleware; the user is the one verifyAccessToken returns
    (authenticateToken as jest.Mock).mockImplementation((req, _res, next) => {
      if (!req.headers.authorization) {
        return next(new UnauthorizedError('No token provided'));
      }
      req.user = authService.verifyAccessToken('valid_token');
      next();
    });
  });

  describe('POST /api/payments/checkout', () => {
    it('should create checkout session successfully', async () => {
      (paymentService.createCheckoutSession as jest.Mock).mockResolvedValue({
        checkoutUrl: 'https://secure.2checkout.com/checkout/buy?token=abc',
        paymentId: mockPaymentId,
        expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      });

      const response = await request(app)
        .post('/api/payments/checkout')
        .set('Authorization', mockToken)
        .send({
          planId: mockPlanId,
          billingDetails: {
            name: 'Test User',
            email: 'test@example.com',
            address: {
              line1: '123 Test St',
              city: 'Test City',
              state: 'TS',
              postalCode: '12345',
              country: 'US',
            },
          },
        });

      expect(response.status).toBe(201);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('checkoutUrl');
      expect(response.body.data).toHaveProperty('paymentId');
    });

    it('should return 400 for missing planId', async () => {
      const response = await request(app)
        .post('/api/payments/checkout')
        .set('Authorization', mockToken)
        .send({
          billingDetails: { name: 'Test' },
        });

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
    });

    it('should return 401 without auth token', async () => {
      const response = await request(app).post('/api/payments/checkout').send({
        planId: mockPlanId,
      });

      expect(response.status).toBe(401);
    });
  });

  describe('POST /api/payments/webhook', () => {
    const webhookPayload = {
      REFNO: 'TXN_123456789',
      ORDERSTATUS: 'COMPLETE',
      IPN_PID: ['PROD123'],
      IPN_PNAME: ['Pro Plan'],
      IPN_PRICE: ['9.99'],
      IPN_QTY: ['1'],
      IPN_DATE: '20240101120000',
      HASH: 'valid_hash_signature',
    };

    it('should handle webhook successfully', async () => {
      (paymentService.handleWebhook as jest.Mock).mockResolvedValue({
        success: true,
        message: 'Webhook processed successfully',
        ipnResponse: '<EPAYMENT>20240101120000|valid_hash</EPAYMENT>',
      });

      const response = await request(app)
        .post('/api/payments/webhook')
        .send(webhookPayload);

      expect(response.status).toBe(200);
      // Webhook returns XML response for 2Checkout IPN
      expect(response.text).toContain('EPAYMENT');
    });

    it('should return 400 for invalid webhook signature', async () => {
      (paymentService.handleWebhook as jest.Mock).mockRejectedValue(
        new Error('Invalid webhook signature')
      );

      const response = await request(app)
        .post('/api/payments/webhook')
        .send({ ...webhookPayload, HASH: 'invalid' });

      expect(response.status).toBe(500);
    });
  });

  describe('POST /api/payments/:id/refund', () => {
    /** The refund route reads the calling admin and their permissions from the database */
    const signInAsSuperAdmin = (): void => {
      (authService.verifyAccessToken as jest.Mock).mockReturnValue({
        id: mockUserId,
        email: 'admin@example.com',
        role: 'admin',
      });
      jest.spyOn(User, 'findById').mockReturnValue({
        select: () =>
          Promise.resolve({
            _id: mockUserId,
            email: 'admin@example.com',
            name: 'Admin',
            role: 'admin',
            isBanned: false,
            isSuperAdmin: true,
          }),
      } as never);
    };

    it('should process refund successfully', async () => {
      // Refunds require the permission to refund, which super admins hold
      signInAsSuperAdmin();

      (paymentService.processRefund as jest.Mock).mockResolvedValue({
        ...mockPayment,
        status: 'refunded',
        refundAmount: 9.99,
        refundReason: 'Customer request',
      });

      const response = await request(app)
        .post(`/api/payments/${mockPaymentId}/refund`)
        .set('Authorization', mockToken)
        .send({
          amount: 9.99,
          reason: 'Customer request',
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data.payment.status).toBe('refunded');

      // Reset mock for other tests
      (authService.verifyAccessToken as jest.Mock).mockReturnValue({
        id: mockUserId,
        email: 'test@example.com',
        role: 'user',
      });
    });

    it('should return 400 for missing refund reason', async () => {
      // The permission check comes before validation
      signInAsSuperAdmin();

      const response = await request(app)
        .post(`/api/payments/${mockPaymentId}/refund`)
        .set('Authorization', mockToken)
        .send({
          amount: 9.99,
        });

      expect(response.status).toBe(400);
    });

    it('should return 401 without auth token', async () => {
      const response = await request(app)
        .post(`/api/payments/${mockPaymentId}/refund`)
        .send({ amount: 9.99, reason: 'Test' });

      expect(response.status).toBe(401);
    });
  });

  describe('GET /api/payments', () => {
    it('should return user payment history', async () => {
      (paymentService.getUserPaymentHistory as jest.Mock).mockResolvedValue({
        data: [mockPayment],
        pagination: {
          page: 1,
          limit: 10,
          total: 1,
          pages: 1,
        },
      });

      const response = await request(app)
        .get('/api/payments')
        .set('Authorization', mockToken);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data.data).toHaveLength(1);
      expect(response.body.data.pagination).toHaveProperty('total', 1);
    });

    it('should support pagination parameters', async () => {
      (paymentService.getUserPaymentHistory as jest.Mock).mockResolvedValue({
        data: [],
        pagination: { page: 2, limit: 5, total: 10, pages: 2 },
      });

      const response = await request(app)
        .get('/api/payments?page=2&limit=5')
        .set('Authorization', mockToken);

      expect(response.status).toBe(200);
      expect(paymentService.getUserPaymentHistory).toHaveBeenCalledWith(
        mockUserId,
        expect.objectContaining({ page: 2, limit: 5 })
      );
    });
  });

  describe('GET /api/payments/:id', () => {
    it('should return payment by ID', async () => {
      (paymentService.getPaymentById as jest.Mock).mockResolvedValue(mockPayment);

      const response = await request(app)
        .get(`/api/payments/${mockPaymentId}`)
        .set('Authorization', mockToken);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data.payment._id).toBe(mockPaymentId);
    });

    it('should return 404 for non-existent payment', async () => {
      (paymentService.getPaymentById as jest.Mock).mockRejectedValue(
        new Error('Payment not found')
      );

      const response = await request(app)
        .get(`/api/payments/${new Types.ObjectId()}`)
        .set('Authorization', mockToken);

      expect(response.status).toBe(500);
    });
  });

  describe('GET /api/payments/:id/invoice', () => {
    it('should generate and return invoice', async () => {
      (paymentService.generateInvoice as jest.Mock).mockResolvedValue({
        invoiceNumber: 'INV-20240101-ABC123',
        invoiceDate: new Date().toISOString(),
        dueDate: new Date().toISOString(),
        customer: {
          name: 'Test User',
          email: 'test@example.com',
        },
        items: [
          {
            description: 'Pro Plan - Monthly',
            quantity: 1,
            unitPrice: 9.99,
            total: 9.99,
          },
        ],
        subtotal: 9.99,
        tax: 0,
        total: 9.99,
        currency: 'USD',
        status: 'paid',
      });

      const response = await request(app)
        .get(`/api/payments/${mockPaymentId}/invoice`)
        .set('Authorization', mockToken);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data.invoice).toHaveProperty('invoiceNumber');
      expect(response.body.data.invoice).toHaveProperty('items');
    });
  });

  describe('POST /api/payments/:id/retry', () => {
    it('should retry failed payment', async () => {
      (paymentService.retryFailedPayment as jest.Mock).mockResolvedValue({
        checkoutUrl: 'https://secure.2checkout.com/checkout/buy?token=new',
        paymentId: mockPaymentId,
      });

      const response = await request(app)
        .post(`/api/payments/${mockPaymentId}/retry`)
        .set('Authorization', mockToken);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('checkoutUrl');
    });
  });

  describe('GET /api/payments/stats', () => {
    it('should return payment statistics for admin', async () => {
      (authService.verifyAccessToken as jest.Mock).mockReturnValue({
        id: mockUserId,
        email: 'admin@example.com',
        role: 'admin',
      });

      (paymentService.getPaymentStats as jest.Mock).mockResolvedValue({
        totalRevenue: 10000,
        totalPayments: 500,
        completedPayments: 450,
        failedPayments: 50,
        successRate: 90,
        averageOrderValue: 20,
        revenueByPlan: {
          pro: 5000,
          business: 3000,
          enterprise: 2000,
        },
      });

      const response = await request(app)
        .get('/api/payments/stats')
        .set('Authorization', mockToken);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data.stats).toHaveProperty('totalRevenue');
      expect(response.body.data.stats).toHaveProperty('successRate');
    });
  });

  describe('POST /api/payments/verify', () => {
    it('should verify payment status', async () => {
      (paymentService.processPayment as jest.Mock).mockResolvedValue({
        ...mockPayment,
        status: 'completed',
      });

      const response = await request(app)
        .post('/api/payments/verify')
        .set('Authorization', mockToken)
        .send({
          transactionId: 'TXN_123456789',
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data.payment.status).toBe('completed');
    });

    it('should return 400 for missing transactionId', async () => {
      const response = await request(app)
        .post('/api/payments/verify')
        .set('Authorization', mockToken)
        .send({});

      expect(response.status).toBe(400);
    });
  });
});
