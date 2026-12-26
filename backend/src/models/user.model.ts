import mongoose, { Schema, Document, Model } from 'mongoose';
import bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'crypto';

/** How secrets that only have to be recognised, not read back, are stored */
export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

/** One logged-in browser or device */
export interface IUserSession {
  sid: string;
  /** Hash of the refresh token currently valid for this session */
  tokenHash: string;
  /** Hash of the token it replaced, still accepted for a moment after lastUsedAt */
  previousHash?: string;
  /** When the session was created or its token last rotated */
  lastUsedAt: Date;
}

// User interface - represents a user document in MongoDB
export interface IUser {
  email: string;
  password: string;
  name: string;
  avatar?: string;
  role: 'user' | 'admin';
  plan: {
    type: 'free' | 'pro' | 'business' | 'enterprise';
    startDate: Date;
    endDate?: Date;
    autoRenew: boolean;
  };
  /**
   * Only `linksCreated` takes part in decisions: it is the number of active links, kept up
   * to date by the link service. The three limits are a record of the tier in `plan.type`,
   * written when the plan changes; what applies is the plan table (getEffectivePlan), which
   * also knows when a paid plan has ended. Nothing maintains `clicksTracked` and
   * `domainsUsed`: clicks and domains are counted from the data (subscription service).
   */
  quota: {
    linksCreated: number;
    linksLimit: number;
    clicksTracked: number;
    clicksLimit: number;
    domainsUsed: number;
    domainsLimit: number;
  };
  emailVerified: boolean;
  emailVerificationToken?: string;
  emailVerificationExpires?: Date;
  resetPasswordToken?: string;
  resetPasswordExpires?: Date;
  /** Legacy, no longer written: see sessions */
  refreshToken?: string;
  sessions?: IUserSession[];
  twoFactorSecret?: string;
  lastLogin?: Date;
  // Admin moderation fields
  isBanned?: boolean;
  banReason?: string;
  bannedAt?: Date;
  bannedBy?: mongoose.Types.ObjectId;
  // Admin RBAC permissions
  adminPermissions?: string[];
  isSuperAdmin?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// Admin permission sets for RBAC
export const ADMIN_PERMISSION_SETS = {
  support: ['tickets:read', 'tickets:update', 'users:read'],
  moderator: ['links:read', 'links:flag', 'links:unflag', 'links:delete', 'users:read', 'users:ban', 'users:unban', 'tickets:read', 'tickets:update'],
  admin: ['users:read', 'users:ban', 'users:unban', 'users:delete', 'links:read', 'links:flag', 'links:unflag', 'links:delete', 'config:read', 'tickets:read', 'tickets:update', 'audit:read', 'backup:create'],
  superadmin: ['users:read', 'users:ban', 'users:unban', 'users:delete', 'links:read', 'links:flag', 'links:unflag', 'links:delete', 'config:read', 'config:update', 'tickets:read', 'tickets:update', 'audit:read', 'backup:create', 'backup:restore', 'system:manage', 'payments:refund'],
} as const;

// Sensitive fields that should never be exposed in API responses
export const SENSITIVE_USER_FIELDS = '-password -refreshToken -emailVerificationToken -emailVerificationExpires -resetPasswordToken -resetPasswordExpires -twoFactorSecret -sessions';

// Utility function to mask email for logging (PII protection)
export const maskEmail = (email: string): string => {
  if (!email || !email.includes('@')) return '***@***';
  const [localPart, domain] = email.split('@');
  const maskedLocal = localPart.length > 2
    ? localPart[0] + '*'.repeat(Math.min(localPart.length - 2, 5)) + localPart[localPart.length - 1]
    : '*'.repeat(localPart.length);
  return `${maskedLocal}@${domain}`;
};

// User document interface with methods
export interface IUserDocument extends IUser, Document {
  comparePassword(candidatePassword: string): Promise<boolean>;
  generateEmailVerificationToken(): string;
  generatePasswordResetToken(): string;
}

// User model interface with static methods
export type IUserModel = Model<IUserDocument>;

// User schema definition
const UserSchema = new Schema<IUserDocument, IUserModel>(
  {
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [
        /^\w+([\.-]?\w+)*@\w+([\.-]?\w+)*(\.\w{2,3})+$/,
        'Please provide a valid email address',
      ],
    },
    password: {
      type: String,
      required: [true, 'Password is required'],
      minlength: [8, 'Password must be at least 8 characters long'],
      select: false, // Don't return password by default
    },
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
      maxlength: [100, 'Name cannot exceed 100 characters'],
    },
    avatar: {
      type: String,
      default: null,
    },
    role: {
      type: String,
      enum: {
        values: ['user', 'admin'],
        message: 'Role must be either user or admin',
      },
      default: 'user',
    },
    plan: {
      type: {
        type: String,
        enum: {
          values: ['free', 'pro', 'business', 'enterprise'],
          message: 'Plan type must be free, pro, business, or enterprise',
        },
        default: 'free',
      },
      startDate: {
        type: Date,
        default: Date.now,
      },
      endDate: {
        type: Date,
        default: null,
      },
      autoRenew: {
        type: Boolean,
        default: false,
      },
    },
    quota: {
      linksCreated: {
        type: Number,
        default: 0,
        min: [0, 'Links created cannot be negative'],
      },
      linksLimit: {
        type: Number,
        default: 50, // Free tier limit
      },
      clicksTracked: {
        type: Number,
        default: 0,
        min: [0, 'Clicks tracked cannot be negative'],
      },
      clicksLimit: {
        type: Number,
        default: 1000, // Free tier limit
      },
      domainsUsed: {
        type: Number,
        default: 0,
        min: [0, 'Domains used cannot be negative'],
      },
      domainsLimit: {
        type: Number,
        default: 0, // Free tier has no custom domains
      },
    },
    emailVerified: {
      type: Boolean,
      default: false,
    },
    emailVerificationToken: {
      type: String,
      default: null,
      select: false,
    },
    emailVerificationExpires: {
      type: Date,
      default: null,
      select: false,
    },
    resetPasswordToken: {
      type: String,
      default: null,
      select: false,
    },
    resetPasswordExpires: {
      type: Date,
      default: null,
      select: false,
    },
    refreshToken: {
      type: String,
      default: null,
      select: false,
    },
    sessions: {
      type: [
        {
          _id: false,
          sid: { type: String, required: true },
          tokenHash: { type: String, required: true },
          previousHash: String,
          lastUsedAt: { type: Date, required: true },
        },
      ],
      select: false,
    },
    twoFactorSecret: {
      type: String,
      default: null,
    },
    lastLogin: {
      type: Date,
      default: null,
    },
    // Admin moderation fields
    isBanned: {
      type: Boolean,
      default: false,
      index: true,
    },
    banReason: {
      type: String,
      trim: true,
      maxlength: [500, 'Ban reason cannot exceed 500 characters'],
      default: null,
    },
    bannedAt: {
      type: Date,
      default: null,
    },
    bannedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    // Admin RBAC permissions
    adminPermissions: {
      type: [String],
      default: [],
      select: false, // Don't expose by default
    },
    isSuperAdmin: {
      type: Boolean,
      default: false,
      index: true,
    },
  },
  {
    timestamps: true, // Automatically adds createdAt and updatedAt
    collection: 'users',
  }
);

// Indexes
// email index is already created by unique: true constraint on line 59
UserSchema.index({ 'plan.type': 1 });
UserSchema.index({ emailVerificationToken: 1 });
UserSchema.index({ resetPasswordToken: 1 });

// Pre-save middleware to hash password
UserSchema.pre('save', async function (next) {
  const user = this as IUserDocument;

  // Only hash password if it has been modified
  if (!user.isModified('password')) {
    return next();
  }

  try {
    // Generate salt and hash password
    const salt = await bcrypt.genSalt(10);
    user.password = await bcrypt.hash(user.password, salt);
    next();
  } catch (err) {
    next(err as Error);
  }
});

// Never part of a user's JSON form, whichever way the document was loaded:
// `select: false` does not apply to documents created or modified in memory
const JSON_HIDDEN_FIELDS = [
  ...SENSITIVE_USER_FIELDS.split(' ').map((field) => field.slice(1)),
  'adminPermissions',
  '__v',
];

UserSchema.set('toJSON', {
  transform: (_doc, ret) => {
    const json = ret as unknown as Record<string, unknown>;
    JSON_HIDDEN_FIELDS.forEach((field) => delete json[field]);
    return json;
  },
});

// Method to compare password for login
UserSchema.methods.comparePassword = async function (
  candidatePassword: string
): Promise<boolean> {
  try {
    const user = this as IUserDocument;
    return await bcrypt.compare(candidatePassword, user.password);
  } catch {
    return false;
  }
};

// Generate email verification token. Only its hash is stored; the caller gets the token.
UserSchema.methods.generateEmailVerificationToken = function (): string {
  const user = this as IUserDocument;
  const token = randomBytes(32).toString('hex');

  user.emailVerificationToken = hashToken(token);
  user.emailVerificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

  return token;
};

// Generate password reset token. Only its hash is stored; the caller gets the token.
UserSchema.methods.generatePasswordResetToken = function (): string {
  const user = this as IUserDocument;
  const token = randomBytes(32).toString('hex');

  user.resetPasswordToken = hashToken(token);
  user.resetPasswordExpires = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

  return token;
};

// Create and export the User model
const User = mongoose.model<IUserDocument, IUserModel>('User', UserSchema);

export default User;
