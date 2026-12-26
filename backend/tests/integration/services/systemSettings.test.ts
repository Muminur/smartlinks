import mongoose from 'mongoose';
import SystemConfig from '../../../src/models/systemConfig.model';
import {
  SETTINGS_CACHE_MS,
  SETTINGS_RETRY_MS,
  SETTING_DEFINITIONS,
  SystemSettingsService,
  getSettingDefinition,
  systemSettings,
} from '../../../src/services/systemSettings.service';
import { logger } from '../../../src/utils/logger';

const DEFAULTS = {
  maintenanceMode: false,
  registrationEnabled: true,
  announcement: '',
  maxWebhooksPerUser: 10,
};

/** Writes a row the way another instance, or an older version, would have */
const store = (key: string, value: unknown) =>
  SystemConfig.collection.updateOne(
    { key },
    { $set: { key, value, type: typeof value === 'object' ? 'json' : typeof value, category: 'general' } },
    { upsert: true }
  );

/** A query that answers when `release` is called */
const slowQuery = () => {
  let release!: (rows: unknown[]) => void;
  const rows = new Promise<unknown[]>((resolve) => {
    release = resolve;
  });
  const query = { select: () => query, lean: () => query, maxTimeMS: () => rows };
  return { query, release };
};

describe('system settings', () => {
  let now: number;
  const advance = (ms: number) => {
    now += ms;
  };

  // Settings apply to the whole site: a value left behind would steer the suites that run later
  afterAll(async () => {
    await SystemConfig.deleteMany({});
    systemSettings.invalidate();
  });

  beforeEach(async () => {
    await SystemConfig.deleteMany({});
    systemSettings.invalidate();
    now = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });

  it('are the defaults while nothing is stored', async () => {
    expect(await systemSettings.get()).toEqual(DEFAULTS);
    expect(Object.fromEntries(SETTING_DEFINITIONS.map(({ key, defaultValue }) => [key, defaultValue]))).toEqual({
      maintenance_mode: false,
      registration_enabled: true,
      announcement: '',
      max_webhooks_per_user: 10,
    });
  });

  it('are what is stored', async () => {
    await store('maintenance_mode', true);
    await store('registration_enabled', false);
    await store('announcement', 'Back at noon');
    await store('max_webhooks_per_user', 3);
    await store('something_else', 'ignored');
    systemSettings.invalidate();

    expect(await systemSettings.get()).toEqual({
      maintenanceMode: true,
      registrationEnabled: false,
      announcement: 'Back at noon',
      maxWebhooksPerUser: 3,
    });
  });

  it('are answered from memory, and read again after ten seconds', async () => {
    expect(SETTINGS_CACHE_MS).toBe(10_000);
    await systemSettings.get();
    const find = jest.spyOn(SystemConfig, 'find');

    // Written by another instance: this one has not been told
    await store('maintenance_mode', true);
    advance(SETTINGS_CACHE_MS - 1);
    expect((await systemSettings.get()).maintenanceMode).toBe(false);
    expect(find).not.toHaveBeenCalled();

    advance(1);
    expect((await systemSettings.get()).maintenanceMode).toBe(true);
    expect(find).toHaveBeenCalledTimes(1);
  });

  it('are read again at once after invalidate()', async () => {
    await systemSettings.get();
    await store('announcement', 'New');
    expect((await systemSettings.get()).announcement).toBe('');
    systemSettings.invalidate();
    expect((await systemSettings.get()).announcement).toBe('New');
  });

  it('are read once for requests that arrive together', async () => {
    const find = jest.spyOn(SystemConfig, 'find');
    const answers = await Promise.all(Array.from({ length: 20 }, () => systemSettings.get()));
    expect(find).toHaveBeenCalledTimes(1);
    expect(new Set(answers).size).toBe(1);
  });

  it.each<[string, unknown]>([
    ['maintenance_mode', 'yes'],
    ['maintenance_mode', 1],
    ['registration_enabled', 'false'],
    ['registration_enabled', null],
    ['announcement', 42],
    ['announcement', 'x'.repeat(501)],
    ['max_webhooks_per_user', -3],
    ['max_webhooks_per_user', 1.5],
    ['max_webhooks_per_user', 1000],
    ['max_webhooks_per_user', '5'],
  ])('fall back to the default when %s is stored as %p', async (key, value) => {
    await store(key, value);
    systemSettings.invalidate();
    expect(await systemSettings.get()).toEqual(DEFAULTS);
  });

  describe('when the database cannot be read', () => {
    const failing = () =>
      jest.spyOn(SystemConfig, 'find').mockImplementation(() => {
        throw new Error('connection lost to db.internal:27017');
      });

    it('keep their last values, and are tried again after five seconds', async () => {
      expect(SETTINGS_RETRY_MS).toBe(5_000);
      await store('maintenance_mode', true);
      await store('registration_enabled', false);
      systemSettings.invalidate();
      const last = await systemSettings.get();
      expect(last).toMatchObject({ maintenanceMode: true, registrationEnabled: false });

      advance(SETTINGS_CACHE_MS);
      const find = failing();
      expect(await systemSettings.get()).toEqual(last);
      expect(await systemSettings.get()).toEqual(last);
      expect(find).toHaveBeenCalledTimes(1);

      advance(SETTINGS_RETRY_MS - 1);
      await systemSettings.get();
      expect(find).toHaveBeenCalledTimes(1);

      // The database is back, with a change made in the meantime
      find.mockRestore();
      jest.spyOn(Date, 'now').mockImplementation(() => now);
      await store('maintenance_mode', false);
      advance(1);
      expect(await systemSettings.get()).toMatchObject({ maintenanceMode: false, registrationEnabled: false });
    });

    it('are the defaults in a process that has never read them', async () => {
      await store('maintenance_mode', true);
      failing();
      const fresh = new SystemSettingsService();
      expect(await fresh.get()).toEqual(DEFAULTS);
    });

    it('say so in the log once, without the error text or any value', async () => {
      failing();
      const fresh = new SystemSettingsService();
      await fresh.get();
      advance(SETTINGS_RETRY_MS);
      await fresh.get();

      const warnings = (logger.warn as jest.Mock).mock.calls.map((args) => args.join(' '));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/system settings could not be read/i);
      expect(warnings[0]).not.toMatch(/db\.internal|27017/);
    });

    it('are not asked for at all while the database is not connected', async () => {
      const find = jest.spyOn(SystemConfig, 'find');
      const fresh = new SystemSettingsService();
      // Shadows the connection's own state for the length of this test
      Object.defineProperty(mongoose.connection, 'readyState', { value: 0, configurable: true });
      try {
        expect(await fresh.get()).toEqual(DEFAULTS);
        expect(find).not.toHaveBeenCalled();
        expect(logger.warn).not.toHaveBeenCalled();
      } finally {
        delete (mongoose.connection as { readyState?: number }).readyState;
      }

      // Connected again: the stored values are read by the next request
      await store('announcement', 'Back');
      expect((await fresh.get()).announcement).toBe('Back');
    });

    it('do not hold requests up while the database is slow', async () => {
      await store('announcement', 'Stored');
      const { query, release } = slowQuery();
      const find = jest.spyOn(SystemConfig, 'find').mockReturnValue(query as never);
      const fresh = new SystemSettingsService({ readWaitMs: 30 });

      // The first request waits a moment, then goes on with what is known
      expect(await fresh.get()).toEqual(DEFAULTS);
      // Later requests do not wait, and do not start another read
      const before = process.hrtime.bigint();
      expect(await fresh.get()).toEqual(DEFAULTS);
      expect(Number(process.hrtime.bigint() - before) / 1e6).toBeLessThan(25);
      expect(find).toHaveBeenCalledTimes(1);

      // The read that was under way still counts when it arrives
      release([{ key: 'announcement', value: 'Stored' }]);
      await new Promise((resolve) => setImmediate(resolve));
      expect((await fresh.get()).announcement).toBe('Stored');
      expect(find).toHaveBeenCalledTimes(1);
    });
  });

  describe('are validated', () => {
    it.each<[string, unknown, unknown]>([
      ['maintenance_mode', true, true],
      ['maintenance_mode', false, false],
      ['registration_enabled', false, false],
      ['announcement', 'Hello', 'Hello'],
      ['announcement', '  padded \n', 'padded'],
      ['announcement', '', ''],
      ['announcement', 'x'.repeat(500), 'x'.repeat(500)],
      ['max_webhooks_per_user', 0, 0],
      ['max_webhooks_per_user', 25, 25],
      ['max_webhooks_per_user', 100, 100],
    ])('%s accepts %p', (key, value, stored) => {
      expect(getSettingDefinition(key)!.parse(value)).toBe(stored);
    });

    it.each<[string, unknown]>([
      ['maintenance_mode', 'true'],
      ['maintenance_mode', 1],
      ['maintenance_mode', null],
      ['maintenance_mode', {}],
      ['registration_enabled', 'no'],
      ['registration_enabled', 0],
      ['announcement', 5],
      ['announcement', null],
      ['announcement', ['a']],
      ['announcement', 'x'.repeat(501)],
      ['max_webhooks_per_user', -1],
      ['max_webhooks_per_user', 101],
      ['max_webhooks_per_user', 1.5],
      ['max_webhooks_per_user', '10'],
      ['max_webhooks_per_user', NaN],
      ['max_webhooks_per_user', Infinity],
    ])('%s refuses %p', (key, value) => {
      expect(() => getSettingDefinition(key)!.parse(value)).toThrow(
        expect.objectContaining({ statusCode: 400, code: 'INVALID_SETTING_VALUE' })
      );
    });

    it('know only the settings the server applies', () => {
      expect(SETTING_DEFINITIONS.map(({ key }) => key).sort()).toEqual([
        'announcement',
        'maintenance_mode',
        'max_webhooks_per_user',
        'registration_enabled',
      ]);
      expect(getSettingDefinition('max_links')).toBeUndefined();
      expect(getSettingDefinition('constructor')).toBeUndefined();
      for (const definition of SETTING_DEFINITIONS) {
        expect(definition.description.length).toBeGreaterThan(20);
        expect(definition.parse(definition.defaultValue)).toBe(definition.defaultValue);
      }
    });
  });
});
