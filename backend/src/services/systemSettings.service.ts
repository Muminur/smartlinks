import mongoose from 'mongoose';
import SystemConfig, { ConfigCategory, ConfigValueType } from '../models/systemConfig.model';
import { ForbiddenError, ValidationError } from '../utils/errorHandler';
import { logger } from '../utils/logger';

/** How long an instance answers from memory before it reads the settings again */
export const SETTINGS_CACHE_MS = 10_000;
/** How long an instance waits after a failed read before it tries again */
export const SETTINGS_RETRY_MS = 5_000;
/** The same, for an instance that has no values from an earlier read to go by */
const FIRST_READ_RETRY_MS = 1_000;
/** How long a request waits for a read before it goes on with the values at hand */
const READ_WAIT_MS = 2_000;
const QUERY_TIMEOUT_MS = 2_000;

export const MAX_ANNOUNCEMENT_LENGTH = 500;
export const MAX_WEBHOOKS_PER_USER = 100;

export const SETTING_ERROR = {
  UNKNOWN: 'UNKNOWN_SETTING',
  INVALID_VALUE: 'INVALID_SETTING_VALUE',
  REGISTRATION_CLOSED: 'REGISTRATION_CLOSED',
  MAINTENANCE: 'MAINTENANCE_MODE',
} as const;

/** The settings the server acts on, as the code reads them */
export interface SystemSettings {
  maintenanceMode: boolean;
  registrationEnabled: boolean;
  announcement: string;
  maxWebhooksPerUser: number;
}

/** A setting the server acts on, as it is stored and shown to administrators */
export interface SettingDefinition<T = unknown> {
  key: string;
  type: ConfigValueType;
  category: ConfigCategory;
  defaultValue: T;
  /** What the setting does, for those who change it */
  description: string;
  /**
   * The value as it is to be stored.
   * @throws ValidationError that says what is wrong with the value
   */
  parse(value: unknown): T;
}

const invalid = (message: string): ValidationError => {
  const error = new ValidationError(message);
  error.code = SETTING_ERROR.INVALID_VALUE;
  return error;
};

const onOrOff = (
  key: string,
  category: ConfigCategory,
  defaultValue: boolean,
  description: string
): SettingDefinition<boolean> => ({
  key,
  type: 'boolean',
  category,
  defaultValue,
  description,
  parse(value) {
    if (typeof value !== 'boolean') {
      throw invalid(`${key} must be true or false`);
    }
    return value;
  },
});

const DEFINITIONS: { [K in keyof SystemSettings]: SettingDefinition<SystemSettings[K]> } = {
  maintenanceMode: onOrOff(
    'maintenance_mode',
    'system',
    false,
    'While on, the API answers 503 to everything except signing in, the admin console, ' +
      'health checks and payment notifications. Short links keep redirecting.'
  ),
  registrationEnabled: onOrOff(
    'registration_enabled',
    'security',
    true,
    'While off, nobody can create an account, by email or through Google or GitHub. ' +
      'Existing accounts sign in as before.'
  ),
  announcement: {
    key: 'announcement',
    type: 'string',
    category: 'general',
    defaultValue: '',
    description:
      `A message for everyone who opens the site, in plain text of up to ${MAX_ANNOUNCEMENT_LENGTH} ` +
      'characters. Leave it empty to show none.',
    parse(value) {
      if (typeof value !== 'string') {
        throw invalid('announcement must be text');
      }
      const text = value.trim();
      if (text.length > MAX_ANNOUNCEMENT_LENGTH) {
        throw invalid(`announcement cannot be longer than ${MAX_ANNOUNCEMENT_LENGTH} characters`);
      }
      return text;
    },
  },
  maxWebhooksPerUser: {
    key: 'max_webhooks_per_user',
    type: 'number',
    category: 'limits',
    defaultValue: 10,
    description:
      `How many webhooks one account may have, from 0 to ${MAX_WEBHOOKS_PER_USER}. ` +
      'Webhooks that exist already are kept when the number is lowered.',
    parse(value) {
      if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > MAX_WEBHOOKS_PER_USER) {
        throw invalid(
          `max_webhooks_per_user must be a whole number from 0 to ${MAX_WEBHOOKS_PER_USER}`
        );
      }
      return value as number;
    },
  },
};

/** Every setting the server acts on. Nothing else in the settings store has any effect. */
export const SETTING_DEFINITIONS: readonly SettingDefinition[] = Object.values(DEFINITIONS);

const DEFINITIONS_BY_KEY = new Map(SETTING_DEFINITIONS.map((definition) => [definition.key, definition]));

export const getSettingDefinition = (key: string): SettingDefinition | undefined =>
  DEFINITIONS_BY_KEY.get(key);

/** The value in force for a setting: the stored one if it is usable, else the default */
export const effectiveValue = <T>(definition: SettingDefinition<T>, stored: unknown): T => {
  try {
    return definition.parse(stored);
  } catch {
    return definition.defaultValue;
  }
};

const toSettings = (rows: Array<{ key: string; value?: unknown }>): SystemSettings => {
  const stored = new Map(rows.map((row) => [row.key, row.value]));
  const valueOf = <T>(definition: SettingDefinition<T>): T =>
    stored.has(definition.key)
      ? effectiveValue(definition, stored.get(definition.key))
      : definition.defaultValue;

  return Object.freeze({
    maintenanceMode: valueOf(DEFINITIONS.maintenanceMode),
    registrationEnabled: valueOf(DEFINITIONS.registrationEnabled),
    announcement: valueOf(DEFINITIONS.announcement),
    maxWebhooksPerUser: valueOf(DEFINITIONS.maxWebhooksPerUser),
  });
};

/**
 * The settings in force, read from the database and kept in memory for a short time,
 * so that a change reaches every instance without a restart.
 *
 * A read that fails changes nothing: the values of the last successful read stay in
 * force, and an instance that has never read any uses the defaults.
 */
export class SystemSettingsService {
  private current: SystemSettings = toSettings([]);
  private hasRead = false;
  private readAgainAt = 0;
  private reading: Promise<void> | null = null;
  private invalidations = 0;
  private failureLogged = false;
  private readonly readWaitMs: number;

  constructor(options: { readWaitMs?: number } = {}) {
    this.readWaitMs = options.readWaitMs ?? READ_WAIT_MS;
  }

  async get(): Promise<SystemSettings> {
    // Twice at most: a read that was under way when the settings changed is followed
    // by one that is sure to see the change
    for (let reads = 0; reads < 2 && Date.now() >= this.readAgainAt; reads++) {
      await this.refresh();
    }
    return this.current;
  }

  /** Make the next request read the settings again; for use after changing them */
  invalidate(): void {
    this.invalidations += 1;
    this.readAgainAt = 0;
  }

  /** Wait for the read under way, or start one, but only for so long */
  private async refresh(): Promise<void> {
    this.reading ??= this.read().finally(() => {
      this.reading = null;
    });

    let timer: NodeJS.Timeout | undefined;
    const waitedLongEnough = new Promise<'slow'>((resolve) => {
      timer = setTimeout(() => resolve('slow'), this.readWaitMs);
    });
    const outcome = await Promise.race([this.reading, waitedLongEnough]);
    clearTimeout(timer);

    if (outcome === 'slow') {
      // The read goes on, but requests stop waiting for it
      this.readAgainAt = Date.now() + this.retryDelay();
    }
  }

  private async read(): Promise<void> {
    // Without a connection the query would only wait in a queue
    if (mongoose.connection.readyState !== mongoose.ConnectionStates.connected) {
      return;
    }

    const invalidations = this.invalidations;
    try {
      const rows = await SystemConfig.find({ key: { $in: [...DEFINITIONS_BY_KEY.keys()] } })
        .select('key value')
        .lean()
        .maxTimeMS(QUERY_TIMEOUT_MS);

      this.current = toSettings(rows);
      this.hasRead = true;
      this.failureLogged = false;
      // A change made during the read may have been missed by it
      this.readAgainAt = invalidations === this.invalidations ? Date.now() + SETTINGS_CACHE_MS : 0;
    } catch (error) {
      this.readAgainAt = Date.now() + this.retryDelay();
      if (!this.failureLogged) {
        this.failureLogged = true;
        const cause = error instanceof Error ? error.name : 'unknown error';
        logger.warn(
          `System settings could not be read (${cause}); ` +
            (this.hasRead ? 'the last values read stay in force' : 'the defaults are in force')
        );
      }
    }
  }

  private retryDelay(): number {
    return this.hasRead ? SETTINGS_RETRY_MS : FIRST_READ_RETRY_MS;
  }
}

export const systemSettings = new SystemSettingsService();

/** Refuse to create an account while registration is closed */
export const assertRegistrationOpen = async (): Promise<void> => {
  const { registrationEnabled } = await systemSettings.get();
  if (!registrationEnabled) {
    const error = new ForbiddenError('Registration is closed at the moment.');
    error.code = SETTING_ERROR.REGISTRATION_CLOSED;
    throw error;
  }
};
