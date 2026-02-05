import mongoose from 'mongoose';
import Payment from '../../../src/models/payment.model';
import User from '../../../src/models/user.model';
import Plan from '../../../src/models/plan.model';

describe('Payment Model Validation', () => {
  let testUserId: mongoose.Types.ObjectId;
  let testPlanId: mongoose.Types.ObjectId;

  beforeAll(async () => {
    // Ensure Plan model is registered (needed for populate)
    expect(Plan).toBeDefined();

    // Clean up any existing test user
    await User.deleteMany({ email: 'payment-test@example.com' });

    // Create test user
    const user = await User.create({
      email: 'payment-test@example.com',
      password: 'password123',
      name: 'Test User',
    });
    testUserId = user._id as mongoose.Types.ObjectId;
    testPlanId = new mongoose.Types.ObjectId();
  });

  afterAll(async () => {
    // Clean up test data
    await Payment.deleteMany({});
    await User.deleteMany({ email: 'payment-test@example.com' });
  });

  beforeEach(async () => {
    await Payment.deleteMany({});
  });

  describe('required fields', () => {
    it('should require userId', async () => {
      const payment = new Payment({
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
      });
      await expect(payment.validate()).rejects.toThrow(/user id/i);
    });

    it('should require planId', async () => {
      const payment = new Payment({
        userId: testUserId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
      });
      await expect(payment.validate()).rejects.toThrow(/plan id/i);
    });

    it('should require transactionId', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        amount: 99.99,
        currency: 'USD',
      });
      await expect(payment.validate()).rejects.toThrow(/transaction id/i);
    });

    it('should require amount', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        currency: 'USD',
      });
      await expect(payment.validate()).rejects.toThrow(/amount/i);
    });

    it('should default currency to USD when not provided', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
      });
      await payment.save();
      expect(payment.currency).toBe('USD');
    });

    it('should create payment with all required fields', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
      });
      await expect(payment.validate()).resolves.not.toThrow();
    });
  });

  describe('amount validation', () => {
    it('should accept positive amount', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
      });
      await expect(payment.validate()).resolves.not.toThrow();
    });

    it('should accept zero amount (free trial)', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 0,
        currency: 'USD',
      });
      await expect(payment.validate()).resolves.not.toThrow();
    });

    it('should reject negative amount', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: -10,
        currency: 'USD',
      });
      await expect(payment.validate()).rejects.toThrow(/cannot be negative/i);
    });

    it('should accept decimal amounts', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 19.99,
        currency: 'USD',
      });
      await payment.save();

      expect(payment.amount).toBe(19.99);
    });
  });

  describe('currency validation', () => {
    it('should convert currency to uppercase', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'usd',
      });
      await payment.save();

      expect(payment.currency).toBe('USD');
    });

    it('should enforce currency code max length of 3', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USDT',
      });
      await expect(payment.validate()).rejects.toThrow(/must be 3 characters/i);
    });

    it('should default currency to USD', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
      });
      await payment.save();

      expect(payment.currency).toBe('USD');
    });
  });

  describe('status validation', () => {
    it('should default status to pending', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
      });
      await payment.save();

      expect(payment.status).toBe('pending');
    });

    it('should accept completed status', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        status: 'completed',
      });
      await payment.save();

      expect(payment.status).toBe('completed');
    });

    it('should accept failed status', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        status: 'failed',
      });
      await payment.save();

      expect(payment.status).toBe('failed');
    });

    it('should accept refunded status', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        status: 'refunded',
      });
      await payment.save();

      expect(payment.status).toBe('refunded');
    });

    it('should accept cancelled status', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        status: 'cancelled',
      });
      await payment.save();

      expect(payment.status).toBe('cancelled');
    });

    it('should reject invalid status', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        status: 'processing' as never,
      });
      await expect(payment.validate()).rejects.toThrow(/status must be/i);
    });
  });

  describe('payment method validation', () => {
    it('should default to credit_card', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
      });
      await payment.save();

      expect(payment.paymentMethod).toBe('credit_card');
    });

    it('should accept debit_card', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        paymentMethod: 'debit_card',
      });
      await payment.save();

      expect(payment.paymentMethod).toBe('debit_card');
    });

    it('should accept paypal', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        paymentMethod: 'paypal',
      });
      await payment.save();

      expect(payment.paymentMethod).toBe('paypal');
    });

    it('should accept bank_transfer', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        paymentMethod: 'bank_transfer',
      });
      await payment.save();

      expect(payment.paymentMethod).toBe('bank_transfer');
    });

    it('should reject invalid payment method', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        paymentMethod: 'crypto' as never,
      });
      await expect(payment.validate()).rejects.toThrow(/payment method must be/i);
    });
  });

  describe('payment gateway validation', () => {
    it('should default to 2checkout', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
      });
      await payment.save();

      expect(payment.paymentGateway).toBe('2checkout');
    });

    it('should accept stripe', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        paymentGateway: 'stripe',
      });
      await payment.save();

      expect(payment.paymentGateway).toBe('stripe');
    });

    it('should accept paypal', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        paymentGateway: 'paypal',
      });
      await payment.save();

      expect(payment.paymentGateway).toBe('paypal');
    });

    it('should reject invalid payment gateway', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        paymentGateway: 'square' as never,
      });
      await expect(payment.validate()).rejects.toThrow(/payment gateway must be/i);
    });
  });

  describe('transactionId uniqueness', () => {
    it('should enforce unique transaction ID', async () => {
      const uniqueTxnId = `TXN-UNIQUE-${Date.now()}`;

      const payment1 = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: uniqueTxnId,
        amount: 99.99,
        currency: 'USD',
      });
      await payment1.save();

      // Verify payment1 was saved
      const saved = await Payment.findByTransactionId(uniqueTxnId);
      expect(saved).toBeTruthy();

      const payment2 = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: uniqueTxnId,
        amount: 49.99,
        currency: 'USD',
      });
      await expect(payment2.save()).rejects.toThrow(/duplicate key/i);
    });

    it('should trim transactionId', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: '  TXN-123  ',
        amount: 99.99,
        currency: 'USD',
      });
      await payment.save();

      expect(payment.transactionId).toBe('TXN-123');
    });
  });

  describe('invoice number generation', () => {
    it('should auto-generate invoice number on save', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
      });
      await payment.save();

      expect(payment.invoiceNumber).toBeTruthy();
      expect(payment.invoiceNumber).toMatch(/^INV-\d{8}-[A-Z0-9]{6}$/);
    });

    it('should not overwrite existing invoice number', async () => {
      const customInvoice = 'CUSTOM-INV-001';
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        invoiceNumber: customInvoice,
      });
      await payment.save();

      expect(payment.invoiceNumber).toBe(customInvoice);
    });
  });

  describe('refund functionality', () => {
    it('should reject refund on non-completed payment', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        status: 'pending',
      });
      await payment.save();

      await expect(payment.processRefund(50, 'Customer request')).rejects.toThrow(
        /only refund completed/i
      );
    });

    it('should process partial refund', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        status: 'completed',
      });
      await payment.save();

      await payment.processRefund(50, 'Partial refund requested');

      expect(payment.status).toBe('refunded');
      expect(payment.refundAmount).toBe(50);
      expect(payment.refundReason).toBe('Partial refund requested');
      expect(payment.refundedAt).toBeInstanceOf(Date);
    });

    it('should process full refund', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        status: 'completed',
      });
      await payment.save();

      await payment.processRefund(99.99, 'Full refund');

      expect(payment.status).toBe('refunded');
      expect(payment.refundAmount).toBe(99.99);
    });

    it('should reject refund exceeding payment amount', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        status: 'completed',
      });
      await payment.save();

      await expect(payment.processRefund(150, 'Exceeds amount')).rejects.toThrow(
        /cannot exceed payment amount/i
      );
    });

    it('should validate refund amount is non-negative', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        refundAmount: -10,
      });
      await expect(payment.validate()).rejects.toThrow(/cannot be negative/i);
    });

    it('should enforce refund reason max length', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        refundReason: 'A'.repeat(501),
      });
      await expect(payment.validate()).rejects.toThrow(/cannot exceed 500 characters/i);
    });
  });

  describe('instance methods', () => {
    it('should mark payment as completed', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        status: 'pending',
      });
      await payment.save();

      await payment.markAsCompleted();

      expect(payment.status).toBe('completed');
    });

    it('should mark payment as failed with reason', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        status: 'pending',
      });
      await payment.save();

      await payment.markAsFailed('Insufficient funds');

      expect(payment.status).toBe('failed');
      expect(payment.notes).toBe('Insufficient funds');
    });
  });

  describe('static methods', () => {
    it('should find payments by user ID', async () => {
      // Create test payments for this specific test
      const timestamp = Date.now();
      const created = await Payment.create([
        {
          userId: testUserId,
          planId: testPlanId,
          transactionId: `TXN-FIND-1-${timestamp}`,
          amount: 99.99,
          currency: 'USD',
          status: 'completed',
        },
        {
          userId: testUserId,
          planId: testPlanId,
          transactionId: `TXN-FIND-2-${timestamp}`,
          amount: 49.99,
          currency: 'USD',
          status: 'completed',
        },
        {
          userId: testUserId,
          planId: testPlanId,
          transactionId: `TXN-FIND-3-${timestamp}`,
          amount: 19.99,
          currency: 'USD',
          status: 'failed',
        },
      ]);

      // Verify all payments were created
      expect(created).toHaveLength(3);
      expect(created[0]._id).toBeDefined();
      expect(created[1]._id).toBeDefined();
      expect(created[2]._id).toBeDefined();

      const payments = await Payment.findByUserId(testUserId.toString());
      expect(payments.length).toBeGreaterThanOrEqual(3);

      // Filter to only our test payments
      const testPayments = payments.filter(p =>
        p.transactionId.includes(`FIND-`) && p.transactionId.includes(`${timestamp}`)
      );
      expect(testPayments).toHaveLength(3);

      if (testPayments.length >= 2) {
        expect(testPayments[0].createdAt?.getTime()).toBeGreaterThanOrEqual(
          testPayments[1].createdAt!.getTime()
        ); // Sorted by createdAt desc
      }
    });

    it('should find payment by transaction ID', async () => {
      const uniqueTxnId = `TXN-SPECIFIC-${Date.now()}`;
      const created = await Payment.create({
        userId: testUserId,
        planId: testPlanId,
        transactionId: uniqueTxnId,
        amount: 99.99,
        currency: 'USD',
        status: 'completed',
      });

      // Verify it was created
      expect(created._id).toBeDefined();
      expect(created.transactionId).toBe(uniqueTxnId);

      const payment = await Payment.findByTransactionId(uniqueTxnId);
      expect(payment).toBeTruthy();
      expect(payment?.amount).toBe(99.99);
    });

    it('should calculate total revenue', async () => {
      await Payment.create([
        {
          userId: testUserId,
          planId: testPlanId,
          transactionId: 'TXN-REV-1',
          amount: 99.99,
          currency: 'USD',
          status: 'completed',
        },
        {
          userId: testUserId,
          planId: testPlanId,
          transactionId: 'TXN-REV-2',
          amount: 49.99,
          currency: 'USD',
          status: 'completed',
        },
        {
          userId: testUserId,
          planId: testPlanId,
          transactionId: 'TXN-REV-3',
          amount: 19.99,
          currency: 'USD',
          status: 'failed',
        },
      ]);

      const revenue = await Payment.getTotalRevenue();
      expect(revenue).toBe(149.98); // 99.99 + 49.99 (only completed)
    });

    it('should calculate total revenue with date range', async () => {
      // Create a payment with a past date
      await Payment.create({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-PAST',
        amount: 25.00,
        currency: 'USD',
        status: 'completed',
        createdAt: new Date('2020-01-01'),
      });

      // Create recent payments
      await Payment.create([
        {
          userId: testUserId,
          planId: testPlanId,
          transactionId: 'TXN-RECENT-1',
          amount: 99.99,
          currency: 'USD',
          status: 'completed',
        },
        {
          userId: testUserId,
          planId: testPlanId,
          transactionId: 'TXN-RECENT-2',
          amount: 49.99,
          currency: 'USD',
          status: 'completed',
        },
      ]);

      // Calculate revenue only for recent payments (exclude the past one)
      const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);

      const revenue = await Payment.getTotalRevenue(yesterday, tomorrow);
      expect(revenue).toBe(149.98); // Only recent completed payments
    });

    it('should calculate revenue by plan', async () => {
      await Payment.create([
        {
          userId: testUserId,
          planId: testPlanId,
          transactionId: 'TXN-PLAN-1',
          amount: 99.99,
          currency: 'USD',
          status: 'completed',
        },
        {
          userId: testUserId,
          planId: testPlanId,
          transactionId: 'TXN-PLAN-2',
          amount: 49.99,
          currency: 'USD',
          status: 'completed',
        },
      ]);

      const revenue = await Payment.getRevenueByPlan(testPlanId.toString());
      expect(revenue).toBe(149.98); // All completed payments for this plan
    });
  });

  describe('virtual properties', () => {
    it('should have isSuccessful virtual for completed payment', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        status: 'completed',
      });
      await payment.save();

      expect(payment.isSuccessful).toBe(true);
    });

    it('should have isSuccessful false for non-completed payment', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
        status: 'failed',
      });
      await payment.save();

      expect(payment.isSuccessful).toBe(false);
    });

    it('should format amount with currency', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
      });
      await payment.save();

      expect(payment.formattedAmount).toBe('USD 99.99');
    });
  });

  describe('timestamps', () => {
    it('should automatically add createdAt and updatedAt', async () => {
      const payment = new Payment({
        userId: testUserId,
        planId: testPlanId,
        transactionId: 'TXN-123',
        amount: 99.99,
        currency: 'USD',
      });
      await payment.save();

      expect(payment.createdAt).toBeInstanceOf(Date);
      expect(payment.updatedAt).toBeInstanceOf(Date);
    });
  });
});
