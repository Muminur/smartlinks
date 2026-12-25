import mongoose, { Schema, Document, Model, Types } from 'mongoose';
import { ValidationError } from '../utils/errorHandler';

export const CONFIG_VALUE_TYPES = ['string', 'number', 'boolean', 'json'] as const;
export const CONFIG_CATEGORIES = [
  'general',
  'system',
  'features',
  'security',
  'limits',
  'email',
  'payments',
  'analytics',
] as const;

export const CONFIG_KEY_PATTERN = /^[a-z][a-z0-9_.-]{1,99}$/;
export const MAX_CONFIG_VALUE_LENGTH = 10000;
const MAX_CONFIG_JSON_DEPTH = 20;

export type ConfigValueType = (typeof CONFIG_VALUE_TYPES)[number];
export type ConfigCategory = (typeof CONFIG_CATEGORIES)[number];

/**
 * System config interface - one runtime setting.
 *
 * Values are visible to every admin with config:read and are copied into the
 * audit log and backups, so secrets belong in environment variables, not here.
 */
export interface ISystemConfig {
  key: string;
  value: unknown;
  type: ConfigValueType;
  description?: string;
  category: ConfigCategory;
  updatedBy?: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface ConfigOptions {
  type?: ConfigValueType;
  description?: string;
  category?: ConfigCategory;
  updatedBy?: Types.ObjectId;
}

// System config document interface
export interface ISystemConfigDocument extends ISystemConfig, Document<Types.ObjectId> {}

// System config model interface with static methods
export interface ISystemConfigModel extends Model<ISystemConfigDocument> {
  getByKey(key: string): Promise<ISystemConfigDocument | null>;
  upsertConfig(key: string, value: unknown, options?: ConfigOptions): Promise<ISystemConfigDocument>;
}

const inferConfigType = (value: unknown): ConfigValueType => {
  switch (typeof value) {
    case 'string':
    case 'number':
    case 'boolean':
      return typeof value as ConfigValueType;
    default:
      return 'json';
  }
};

// Depth is limited because MongoDB rejects deeply nested documents, and "$" keys
// because they could be read as operators
const isStorableJson = (value: unknown, depth = 0): boolean => {
  if (value === null || typeof value !== 'object') return true;
  if (depth >= MAX_CONFIG_JSON_DEPTH) return false;
  return Object.entries(value).every(
    ([key, child]) => !key.startsWith('$') && isStorableJson(child, depth + 1)
  );
};

/**
 * Explain why a value does not fit the declared type, or return null if it does
 */
const getConfigValueError = (value: unknown, type: ConfigValueType): string | null => {
  const tooLong = `Config value cannot exceed ${MAX_CONFIG_VALUE_LENGTH} characters`;

  switch (type) {
    case 'boolean':
      return typeof value === 'boolean' ? null : 'Config value must be a boolean';
    case 'number':
      return Number.isFinite(value) ? null : 'Config value must be a finite number';
    case 'string':
      if (typeof value !== 'string') return 'Config value must be a string';
      return value.length > MAX_CONFIG_VALUE_LENGTH ? tooLong : null;
    case 'json':
      if (value === null || typeof value !== 'object') {
        return 'Config value must be a JSON object or array';
      }
      if (!isStorableJson(value)) {
        return `Config value cannot nest deeper than ${MAX_CONFIG_JSON_DEPTH} levels or use keys starting with "$"`;
      }
      return JSON.stringify(value).length > MAX_CONFIG_VALUE_LENGTH ? tooLong : null;
    default:
      return 'Invalid config type';
  }
};

// System config schema definition
const SystemConfigSchema = new Schema<ISystemConfigDocument, ISystemConfigModel>(
  {
    key: {
      type: String,
      required: [true, 'Config key is required'],
      unique: true,
      trim: true,
      match: [
        CONFIG_KEY_PATTERN,
        'Config key must be 2-100 characters: lowercase letters, numbers, ".", "_" or "-", starting with a letter',
      ],
    },
    value: {
      type: Schema.Types.Mixed,
      // Not `required`: an empty string is a legitimate value. The pre-validate
      // hook below rejects null, undefined and anything not matching `type`.
    },
    type: {
      type: String,
      required: [true, 'Config type is required'],
      enum: {
        values: [...CONFIG_VALUE_TYPES],
        message: `Config type must be one of: ${CONFIG_VALUE_TYPES.join(', ')}`,
      },
    },
    description: {
      type: String,
      trim: true,
      maxlength: [500, 'Description cannot exceed 500 characters'],
    },
    category: {
      type: String,
      enum: {
        values: [...CONFIG_CATEGORIES],
        message: `Category must be one of: ${CONFIG_CATEGORIES.join(', ')}`,
      },
      default: 'general',
      index: true,
    },
    updatedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true, // Automatically adds createdAt and updatedAt
    collection: 'system_configs',
    minimize: false, // Keep `{}` as a JSON value instead of dropping it
  }
);

// Reject values that do not match the declared type, whichever way they are saved
SystemConfigSchema.pre('validate', function (next) {
  const systemConfig = this as ISystemConfigDocument;
  const valueError = getConfigValueError(systemConfig.value, systemConfig.type);

  if (valueError) {
    systemConfig.invalidate('value', valueError);
  }

  next();
});

// Static method to find a config by key
SystemConfigSchema.statics.getByKey = async function (
  key: string
): Promise<ISystemConfigDocument | null> {
  return await this.findOne({ key });
};

// Static method to update a config, creating it if needed. An existing config
// keeps its type, because the code reading it relies on that type.
SystemConfigSchema.statics.upsertConfig = async function (
  key: string,
  value: unknown,
  options: ConfigOptions = {}
): Promise<ISystemConfigDocument> {
  const existing: ISystemConfigDocument | null = await this.findOne({ key });

  if (existing && options.type && options.type !== existing.type) {
    throw new ValidationError(`Config ${key} is of type ${existing.type}; its type cannot be changed`);
  }

  const systemConfig: ISystemConfigDocument =
    existing ?? new this({ key, type: options.type ?? inferConfigType(value) });

  const valueError = getConfigValueError(value, systemConfig.type);
  if (valueError) {
    throw new ValidationError(valueError);
  }

  systemConfig.value = value;
  systemConfig.markModified('value');
  if (options.description !== undefined) systemConfig.description = options.description;
  if (options.category !== undefined) systemConfig.category = options.category;
  if (options.updatedBy !== undefined) systemConfig.updatedBy = options.updatedBy;

  return await systemConfig.save();
};

// Create and export the SystemConfig model
const SystemConfig = mongoose.model<ISystemConfigDocument, ISystemConfigModel>(
  'SystemConfig',
  SystemConfigSchema
);

export default SystemConfig;
