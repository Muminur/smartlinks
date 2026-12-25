/**
 * Start-up checks that only apply in production: a server that would hand out
 * short links nobody can open must not start.
 */
const ORIGINAL_ENV = { ...process.env };

const PRODUCTION = {
  NODE_ENV: 'production',
  JWT_SECRET: 'a'.repeat(48),
  JWT_REFRESH_SECRET: 'b'.repeat(48),
  MONGODB_URI: 'mongodb://127.0.0.1:27017/unused',
};

/** Loads a fresh copy of the config module with the given environment */
const loadConfig = (env: Record<string, string | undefined>): unknown => {
  process.env = { ...ORIGINAL_ENV };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  let loaded: unknown;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    loaded = require('../../../src/config/env');
  });
  return loaded;
};

describe('production start-up checks for the short-link host', () => {
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it('refuses to start in production without SHORT_DOMAIN or BACKEND_URL', () => {
    expect(() =>
      loadConfig({ ...PRODUCTION, SHORT_DOMAIN: undefined, BACKEND_URL: undefined })
    ).toThrow(/SHORT_DOMAIN/);
  });

  it('starts in production with SHORT_DOMAIN', () => {
    expect(() =>
      loadConfig({ ...PRODUCTION, SHORT_DOMAIN: 'sho.rt', BACKEND_URL: undefined })
    ).not.toThrow();
  });

  it('accepts a host with a port', () => {
    expect(() =>
      loadConfig({ ...PRODUCTION, SHORT_DOMAIN: 'sho.rt:8443', BACKEND_URL: undefined })
    ).not.toThrow();
  });

  it('still starts with BACKEND_URL only, as before', () => {
    expect(() =>
      loadConfig({ ...PRODUCTION, SHORT_DOMAIN: undefined, BACKEND_URL: 'https://api.example.com' })
    ).not.toThrow();
  });

  it.each(['https://sho.rt', 'sho.rt/', 'sho.rt/path', 'sho rt', 'user@sho.rt'])(
    'rejects SHORT_DOMAIN "%s", which is not a bare host',
    (value) => {
      expect(() => loadConfig({ ...PRODUCTION, SHORT_DOMAIN: value })).toThrow(/SHORT_DOMAIN/);
      // A malformed value is wrong everywhere, not only in production
      expect(() => loadConfig({ NODE_ENV: 'development', SHORT_DOMAIN: value })).toThrow(
        /SHORT_DOMAIN/
      );
    }
  );

  it('does not ask for SHORT_DOMAIN outside production', () => {
    expect(() =>
      loadConfig({ NODE_ENV: 'development', SHORT_DOMAIN: undefined, BACKEND_URL: undefined })
    ).not.toThrow();
  });
});
