import dotenv from 'dotenv';
import path from 'path';

// Load environment variables from backend/.env. Variables that are already set
// in the real environment always win over the file.
dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });

interface EnvConfig {
  NODE_ENV: string;
  PORT: number;
  MONGODB_URI: string;
  /** Empty string when Redis is not configured; the app then runs without a cache. */
  REDIS_URL: string;
  JWT_SECRET: string;
  JWT_EXPIRE: string;
  JWT_REFRESH_SECRET: string;
  JWT_REFRESH_EXPIRE: string;
  FRONTEND_URL: string;
  CORS_ORIGIN?: string;
  // Link shortening domain configuration
  SHORT_DOMAIN?: string;
  DEFAULT_DOMAIN?: string;
  ALLOWED_DOMAINS?: string;
  ENABLE_EMAIL: boolean;
  EMAIL_HOST: string;
  EMAIL_PORT: number;
  EMAIL_USER: string;
  EMAIL_PASSWORD: string;
  EMAIL_FROM: string;
}

const MIN_PRODUCTION_SECRET_LENGTH = 32;

/** Matches the placeholder secrets shipped in the example env and compose files. */
const PLACEHOLDER_SECRET = /your-super-secret|change-in-production|change-?me/i;

const fail = (message: string): never => {
  const error = new Error(message);
  error.name = 'EnvironmentError';
  // The stack only points at this file, which does not help whoever is fixing
  // their .env; keep the console output down to the message itself.
  error.stack = `EnvironmentError: ${message}`;
  throw error;
};

const missingVariables: string[] = [];

/**
 * Read a variable. An empty value counts as unset. Any default, including the
 * empty string, makes the variable optional; without a default a missing
 * variable is collected so that all of them can be reported at once.
 */
const getEnvVariable = (key: string, defaultValue?: string): string => {
  const value = process.env[key];
  if (value !== undefined && value !== '') {
    return value;
  }
  if (defaultValue === undefined) {
    missingVariables.push(key);
    return '';
  }
  return defaultValue;
};

const parsePort = (key: string, defaultValue: string): number => {
  const raw = getEnvVariable(key, defaultValue).trim();
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || port > 65535) {
    return fail(`${key} must be a port number between 0 and 65535, but it is "${raw}".`);
  }
  return port;
};

export const config: EnvConfig = {
  NODE_ENV: getEnvVariable('NODE_ENV', 'development'),
  PORT: parsePort('PORT', '5000'),
  MONGODB_URI: getEnvVariable('MONGODB_URI'), // Required - no default
  REDIS_URL: getEnvVariable('REDIS_URL', ''),
  JWT_SECRET: getEnvVariable('JWT_SECRET'), // Required - no default
  // JWT_EXPIRES_IN / JWT_REFRESH_EXPIRES_IN are the documented names; the
  // JWT_EXPIRE / JWT_REFRESH_EXPIRE spellings are still accepted.
  JWT_EXPIRE: getEnvVariable('JWT_EXPIRES_IN', getEnvVariable('JWT_EXPIRE', '15m')),
  JWT_REFRESH_SECRET: getEnvVariable('JWT_REFRESH_SECRET'), // Required - no default
  JWT_REFRESH_EXPIRE: getEnvVariable(
    'JWT_REFRESH_EXPIRES_IN',
    getEnvVariable('JWT_REFRESH_EXPIRE', '7d')
  ),
  FRONTEND_URL: getEnvVariable('FRONTEND_URL', 'http://localhost:3000'),
  // Empty means "not set", so that consumers fall back to FRONTEND_URL
  CORS_ORIGIN: process.env.CORS_ORIGIN || undefined,
  // Link shortening domain configuration
  SHORT_DOMAIN: process.env.SHORT_DOMAIN,
  DEFAULT_DOMAIN: process.env.DEFAULT_DOMAIN,
  ALLOWED_DOMAINS: process.env.ALLOWED_DOMAINS,
  ENABLE_EMAIL: getEnvVariable('ENABLE_EMAIL', 'false').toLowerCase() === 'true',
  EMAIL_HOST: getEnvVariable('EMAIL_HOST', 'smtp.gmail.com'),
  EMAIL_PORT: parsePort('EMAIL_PORT', '587'),
  EMAIL_USER: getEnvVariable('EMAIL_USER', ''),
  EMAIL_PASSWORD: getEnvVariable('EMAIL_PASSWORD', ''),
  EMAIL_FROM: getEnvVariable('EMAIL_FROM', 'noreply@localhost'),
};

if (missingVariables.length > 0) {
  fail(
    `Missing required environment variable(s): ${missingVariables.join(', ')}.\n` +
      'Copy backend/.env.example to backend/.env and fill them in, ' +
      'or run "npm run dev:memory" for a setup that needs no configuration.'
  );
}

// SHORT_DOMAIN goes straight into every short URL: "https://<SHORT_DOMAIN>/<slug>"
if (config.SHORT_DOMAIN && !/^[a-z0-9.-]+(:\d{1,5})?$/i.test(config.SHORT_DOMAIN.trim())) {
  fail(
    `SHORT_DOMAIN must be a host name, optionally with a port (for example "sho.rt"), ` +
      `without "https://" or a path, but it is "${config.SHORT_DOMAIN}".`
  );
}

if (config.NODE_ENV === 'production' && !config.SHORT_DOMAIN && !process.env.BACKEND_URL) {
  fail(
    'Refusing to start in production without SHORT_DOMAIN: short links would be created for ' +
      '"localhost" and nobody could open them. Set SHORT_DOMAIN to the host that serves short ' +
      'links, for example SHORT_DOMAIN=sho.rt.'
  );
}

if (config.NODE_ENV === 'production') {
  const secretNames = ['JWT_SECRET', 'JWT_REFRESH_SECRET'] as const;
  const insecure = secretNames.filter(
    (name) =>
      config[name].length < MIN_PRODUCTION_SECRET_LENGTH || PLACEHOLDER_SECRET.test(config[name])
  );

  if (insecure.length > 0) {
    fail(
      `Refusing to start in production with insecure ${insecure.join(' and ')}: ` +
        `use a random value of at least ${MIN_PRODUCTION_SECRET_LENGTH} characters, ` +
        'not the placeholder from the example file.\n' +
        `Generate one with: node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`
    );
  }
}
