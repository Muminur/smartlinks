import mongoose, { Schema, Document, Model, Types } from 'mongoose';
import crypto from 'crypto';

/** Every method a stored domain may carry; 'email' was never completed and is only kept for old documents */
export const VERIFICATION_METHODS = ['dns', 'http', 'meta', 'email'] as const;
export type VerificationMethod = (typeof VERIFICATION_METHODS)[number];


/** Name of the tag a home page carries for verification by meta tag */
export const VERIFICATION_META_NAME = 'domain-verification';

/** An offer by the owner to hand the domain to whoever holds this email address */
export interface IDomainTransferOffer {
  toEmail: string;
  offeredAt: Date;
  expiresAt: Date;
}

// Domain interface - represents a custom domain document in MongoDB
export interface IDomain {
  domain: string;
  userId: Types.ObjectId;
  isVerified: boolean;
  verificationToken: string;
  verificationMethod?: VerificationMethod;
  dnsRecords: {
    type: 'A' | 'CNAME' | 'TXT';
    name: string;
    value: string;
    verified: boolean;
  }[];
  sslEnabled: boolean;
  /** The certificate last found valid for the domain, or the expired one that answers now */
  sslCertificate?: {
    issuer?: string | null;
    expiresAt?: Date | null;
    autoRenew: boolean;
  };
  isActive: boolean;
  lastVerifiedAt?: Date;
  /** Set while the owner's offer to another account is open */
  pendingTransfer?: IDomainTransferOffer | null;
  createdAt?: Date;
  updatedAt?: Date;
}

// Domain document interface with methods
export interface IDomainDocument extends IDomain, Document {
  generateVerificationToken(): string;
  markAsVerified(): Promise<IDomainDocument>;
  isExpiringSoon(): boolean;
  // Virtual properties
  verificationUrl: string;
  verificationMetaTag: string;
  dnsVerificationInstructions: Array<{
    type: string;
    name: string;
    value: string;
    instruction: string;
  }>;
}

// Domain model interface with static methods
export interface IDomainModel extends Model<IDomainDocument> {
  findByDomain(domain: string): Promise<IDomainDocument | null>;
  findByUserId(userId: string): Promise<IDomainDocument[]>;
}

// Domain schema definition
const DomainSchema = new Schema<IDomainDocument, IDomainModel>(
  {
    domain: {
      type: String,
      required: [true, 'Domain is required'],
      lowercase: true,
      trim: true,
      validate: {
        validator: function (domain: string) {
          // Domain validation supporting subdomains
          // Allows: example.com, api.example.com, staging.api.example.com
          const domainRegex = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/;

          // Additional checks for invalid patterns
          if (domain.includes('..')) return false;
          if (domain.startsWith('.')) return false;
          if (domain.endsWith('.')) return false;
          if (domain.startsWith('-')) return false;
          if (domain.endsWith('-')) return false;
          if (domain.includes('*')) return false; // No wildcards

          return domainRegex.test(domain);
        },
        message: 'Please provide a valid domain name (subdomains are supported)',
      },
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User ID is required'],
      index: true,
    },
    isVerified: {
      type: Boolean,
      default: false,
      index: true,
    },
    verificationToken: {
      type: String,
      unique: true,
    },
    verificationMethod: {
      type: String,
      enum: {
        values: [...VERIFICATION_METHODS],
        message: `Verification method must be one of: ${VERIFICATION_METHODS.join(', ')}`,
      },
      default: 'dns',
    },
    dnsRecords: {
      type: [
        {
          type: {
            type: String,
            enum: {
              values: ['A', 'CNAME', 'TXT'],
              message: 'DNS record type must be A, CNAME, or TXT',
            },
            required: [true, 'DNS record type is required'],
          },
          name: {
            type: String,
            required: [true, 'DNS record name is required'],
            trim: true,
          },
          value: {
            type: String,
            required: [true, 'DNS record value is required'],
            trim: true,
          },
          verified: {
            type: Boolean,
            default: false,
          },
        },
      ],
      default: [],
    },
    sslEnabled: {
      type: Boolean,
      default: false,
    },
    sslCertificate: {
      issuer: {
        type: String,
        trim: true,
        default: null,
      },
      expiresAt: {
        type: Date,
        default: null,
      },
      autoRenew: {
        type: Boolean,
        default: true,
      },
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    lastVerifiedAt: {
      type: Date,
      default: null,
    },
    pendingTransfer: {
      type: new Schema<IDomainTransferOffer>(
        {
          toEmail: { type: String, required: true, lowercase: true, trim: true },
          offeredAt: { type: Date, required: true },
          expiresAt: { type: Date, required: true },
        },
        { _id: false }
      ),
      default: null,
    },
  },
  {
    timestamps: true, // Automatically adds createdAt and updatedAt
    collection: 'domains',
  }
);

// Compound indexes (individual field indexes are defined in the schema)
DomainSchema.index({ isVerified: 1, isActive: 1 });

// A hostname belongs to one account only once that account has proven control of it.
// Until then any number of accounts may hold a claim, each account at most one.
DomainSchema.index(
  { domain: 1 },
  { unique: true, partialFilterExpression: { isVerified: true } }
);
DomainSchema.index({ domain: 1, userId: 1 }, { unique: true });

// Offers are looked up by the address they were made to
DomainSchema.index({ 'pendingTransfer.toEmail': 1 }, { sparse: true });

// Pre-save middleware to generate verification token if not present
DomainSchema.pre('save', function (next) {
  const domain = this as IDomainDocument;

  if (!domain.verificationToken) {
    domain.verificationToken = domain.generateVerificationToken();
  }

  next();
});

// Method to generate verification token
DomainSchema.methods.generateVerificationToken = function (): string {
  return crypto.randomBytes(32).toString('hex');
};

// Method to mark domain as verified
DomainSchema.methods.markAsVerified = async function (): Promise<IDomainDocument> {
  const domain = this as IDomainDocument;

  domain.isVerified = true;
  domain.lastVerifiedAt = new Date();

  // Mark all DNS records as verified
  domain.dnsRecords = domain.dnsRecords.map((record) => ({
    ...record,
    verified: true,
  }));

  return await domain.save();
};

// Method to check if SSL certificate is expiring soon (within 30 days)
DomainSchema.methods.isExpiringSoon = function (): boolean {
  const domain = this as IDomainDocument;

  if (!domain.sslCertificate || !domain.sslCertificate.expiresAt) {
    return false;
  }

  const thirtyDaysFromNow = new Date();
  thirtyDaysFromNow.setDate(thirtyDaysFromNow.getDate() + 30);

  return domain.sslCertificate.expiresAt <= thirtyDaysFromNow;
};

// Static method to find the verified domain of a hostname, or else one of its claims
DomainSchema.statics.findByDomain = async function (
  domain: string
): Promise<IDomainDocument | null> {
  return await this.findOne({ domain: domain.toLowerCase() }).sort({ isVerified: -1 });
};

// Static method to find all domains by user ID
DomainSchema.statics.findByUserId = async function (
  userId: string
): Promise<IDomainDocument[]> {
  return await this.find({ userId: new Types.ObjectId(userId) }).sort({ createdAt: -1 });
};

// Virtual property to get verification URL
DomainSchema.virtual('verificationUrl').get(function () {
  const domain = this as IDomainDocument;
  return `http://${domain.domain}/.well-known/domain-verification.txt`;
});

// Virtual property to get the tag for verification by meta tag
DomainSchema.virtual('verificationMetaTag').get(function () {
  const domain = this as IDomainDocument;
  return `<meta name="${VERIFICATION_META_NAME}" content="${domain.verificationToken}">`;
});

// Virtual property to get DNS verification instructions
DomainSchema.virtual('dnsVerificationInstructions').get(function () {
  const domain = this as IDomainDocument;
  return domain.dnsRecords.map((record) => ({
    type: record.type,
    name: record.name,
    value: record.value,
    instruction: `Add a ${record.type} record with name "${record.name}" and value "${record.value}"`,
  }));
});

// Ensure virtuals are included in JSON output. An offer that has run out is no offer.
DomainSchema.set('toJSON', {
  virtuals: true,
  transform: (_doc, ret) => {
    const json = ret as { pendingTransfer?: IDomainTransferOffer | null };
    const offer = json.pendingTransfer;
    json.pendingTransfer = offer && new Date(offer.expiresAt) > new Date() ? offer : null;
    return json;
  },
});
DomainSchema.set('toObject', { virtuals: true });

// Create and export the Domain model
const Domain = mongoose.model<IDomainDocument, IDomainModel>('Domain', DomainSchema);

export default Domain;
