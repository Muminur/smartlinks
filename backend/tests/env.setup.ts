/**
 * Jest `setupFiles` entry.
 *
 * Runs before the test framework is installed and before any application
 * module is imported, so `src/config/env.ts` always finds the variables it
 * requires. Values are only filled in when they are not already present, which
 * lets CI (or a developer) override any of them from the real environment.
 *
 * Nothing here is a real secret: these are throwaway values for the test run.
 */
const defaults: Record<string, string> = {
  NODE_ENV: 'test',
  PORT: '5001',
  // Never dialled directly: tests/setup.ts connects to the in-memory server
  // started by tests/globalSetup.ts (or to TEST_MONGODB_URI when provided).
  MONGODB_URI: 'mongodb://127.0.0.1:27017/smartlinks_test',
  REDIS_URL: 'redis://127.0.0.1:6379',
  REDIS_ENABLED: 'false',
  JWT_SECRET: 'test-only-jwt-secret-not-used-anywhere-else-0123456789',
  JWT_REFRESH_SECRET: 'test-only-jwt-refresh-secret-not-used-anywhere-else-0123456789',
  FRONTEND_URL: 'http://localhost:3000',
  ENABLE_EMAIL: 'false',
};

for (const [key, value] of Object.entries(defaults)) {
  if (!process.env[key]) {
    process.env[key] = value;
  }
}
