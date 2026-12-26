import mongoose, { Schema, Document, Model, Types } from 'mongoose';

export const AUDIT_EVENT_TYPES = [
  'USER_BANNED',
  'USER_UNBANNED',
  'USER_DELETED',
  'LINK_FLAGGED',
  'LINK_UNFLAGGED',
  'LINK_DELETED',
  'CONFIG_CREATED',
  'CONFIG_UPDATED',
  'CONFIG_DELETED',
  'TICKET_UPDATED',
  'BACKUP_CREATED',
  'BACKUP_RESTORED',
  'BACKUP_DELETED',
  'DOMAIN_TRANSFERRED',
] as const;

export const AUDIT_TARGET_TYPES = ['user', 'link', 'config', 'ticket', 'backup', 'domain'] as const;

export type AuditEventType = (typeof AUDIT_EVENT_TYPES)[number];
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];

// Audit log interface - one administrative action. Entries are append-only.
export interface IAuditLog {
  event: AuditEventType;
  performedBy: Types.ObjectId;
  // A string because targets are not always documents (config keys, backup ids)
  targetId?: string;
  targetType: AuditTargetType;
  details?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
  createdAt?: Date;
}

// Audit log document interface
export interface IAuditLogDocument extends IAuditLog, Document<Types.ObjectId> {}

// Audit log model interface
export type IAuditLogModel = Model<IAuditLogDocument>;

// Audit log schema definition
const AuditLogSchema = new Schema<IAuditLogDocument, IAuditLogModel>(
  {
    event: {
      type: String,
      required: [true, 'Event is required'],
      enum: {
        values: [...AUDIT_EVENT_TYPES],
        message: 'Invalid audit event type',
      },
      immutable: true,
    },
    performedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Performer is required'],
      immutable: true,
    },
    targetId: {
      type: String,
      trim: true,
      maxlength: [200, 'Target ID cannot exceed 200 characters'],
      immutable: true,
    },
    targetType: {
      type: String,
      required: [true, 'Target type is required'],
      enum: {
        values: [...AUDIT_TARGET_TYPES],
        message: 'Invalid audit target type',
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
      maxlength: [64, 'IP address cannot exceed 64 characters'],
      immutable: true,
    },
    userAgent: {
      type: String,
      trim: true,
      maxlength: [500, 'User agent cannot exceed 500 characters'],
      immutable: true,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false }, // Entries never change
    collection: 'audit_logs',
  }
);

// Indexes
AuditLogSchema.index({ createdAt: -1 });
AuditLogSchema.index({ event: 1, createdAt: -1 });
AuditLogSchema.index({ performedBy: 1, createdAt: -1 });
AuditLogSchema.index({ targetId: 1, createdAt: -1 });

// Create and export the AuditLog model
const AuditLog = mongoose.model<IAuditLogDocument, IAuditLogModel>('AuditLog', AuditLogSchema);

export default AuditLog;
