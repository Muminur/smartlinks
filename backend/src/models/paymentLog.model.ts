import mongoose, { Schema, Document, Model, Types } from 'mongoose';

/**
 * Every billing event that is written to the audit trail.
 */
export const PAYMENT_LOG_ACTIONS = [
  // Payments
  'CHECKOUT_INITIATED',
  'PAYMENT_INITIATED',
  'PAYMENT_COMPLETED',
  'PAYMENT_FAILED',
  'PAYMENT_RETRIED',
  'PAYMENT_REVIEW_REQUIRED',
  'REFUND_PROCESSED',
  'REFUND_FAILED',
  // Gateway notifications
  'WEBHOOK_RECEIVED',
  'WEBHOOK_DUPLICATE',
  'WEBHOOK_REJECTED',
  'RECURRING_BILLING_DISABLED',
  'RECURRING_BILLING_DISABLE_FAILED',
  // Subscription lifecycle
  'SUBSCRIPTION_ACTIVATED',
  'SUBSCRIPTION_CANCELLED',
  'SUBSCRIPTION_REACTIVATED',
  'SUBSCRIPTION_EXPIRED',
  'DOWNGRADE_SCHEDULED',
  'TRIAL_STARTED',
  'RENEWAL_FAILED',
  'PAYMENT_METHOD_UPDATED',
] as const;

export type PaymentLogAction = (typeof PAYMENT_LOG_ACTIONS)[number];

// PaymentLog interface - one immutable entry of the billing audit trail
export interface IPaymentLog {
  paymentId?: Types.ObjectId;
  userId?: Types.ObjectId;
  action: PaymentLogAction;
  details: Record<string, unknown>;
  /** Hash of the address the request came from (hashIp), not the address */
  ipAddress?: string;
  userAgent?: string;
  timestamp: Date;
}

export interface IPaymentLogDocument extends IPaymentLog, Document {}

export type IPaymentLogModel = Model<IPaymentLogDocument>;

const PaymentLogSchema = new Schema<IPaymentLogDocument, IPaymentLogModel>(
  {
    // Subscription events (trial, cancellation, ...) are not tied to a payment
    paymentId: {
      type: Schema.Types.ObjectId,
      ref: 'Payment',
      immutable: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      immutable: true,
    },
    action: {
      type: String,
      required: [true, 'Action is required'],
      enum: {
        values: [...PAYMENT_LOG_ACTIONS],
        message: 'Unknown payment log action: {VALUE}',
      },
      immutable: true,
    },
    details: {
      type: Schema.Types.Mixed,
      default: {},
      immutable: true,
    },
    ipAddress: {
      type: String,
      trim: true,
      maxlength: [45, 'IP address cannot exceed 45 characters'],
      immutable: true,
    },
    userAgent: {
      type: String,
      trim: true,
      maxlength: [500, 'User agent cannot exceed 500 characters'],
      immutable: true,
    },
    timestamp: {
      type: Date,
      default: Date.now,
      immutable: true,
    },
  },
  {
    collection: 'payment_logs',
  }
);

// Indexes
PaymentLogSchema.index({ paymentId: 1, timestamp: -1 });
PaymentLogSchema.index({ userId: 1, action: 1, timestamp: -1 });

const PaymentLog = mongoose.model<IPaymentLogDocument, IPaymentLogModel>(
  'PaymentLog',
  PaymentLogSchema
);

export default PaymentLog;
