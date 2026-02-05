import mongoose from 'mongoose';

// Remote MongoDB URL for all tests
const REMOTE_MONGO_URL = process.env.TEST_MONGODB_URI || 'mongodb://root:REDACTED_MONGO_PASSWORD@YOUR_SERVER_IP:54455/tinyurl_test?directConnection=true&authSource=admin';

// Mock Redis globally
jest.mock('../src/config/redis', () => ({
  redisClient: {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue('OK'),
    setex: jest.fn().mockResolvedValue('OK'),
    del: jest.fn().mockResolvedValue(1),
    exists: jest.fn().mockResolvedValue(0),
    expire: jest.fn().mockResolvedValue(1),
    ttl: jest.fn().mockResolvedValue(3600),
    incr: jest.fn().mockResolvedValue(1),
    keys: jest.fn().mockResolvedValue([]),
    zadd: jest.fn().mockResolvedValue(1),
    zrange: jest.fn().mockResolvedValue([]),
    zrangebyscore: jest.fn().mockResolvedValue([]),
    zrem: jest.fn().mockResolvedValue(1),
    sadd: jest.fn().mockResolvedValue(1),
    sismember: jest.fn().mockResolvedValue(0),
    smembers: jest.fn().mockResolvedValue([]),
    scard: jest.fn().mockResolvedValue(0),
    publish: jest.fn().mockResolvedValue(1),
    subscribe: jest.fn().mockResolvedValue(undefined),
    on: jest.fn(),
    connect: jest.fn().mockResolvedValue(undefined),
    quit: jest.fn().mockResolvedValue(undefined),
  },
  connectRedis: jest.fn().mockResolvedValue(true),
}));

// Mock logger to reduce noise
jest.mock('../src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  },
}));

beforeAll(async () => {
  // Determine if this test needs a database connection
  const testFile = expect.getState().testPath || '';

  // Tests that DON'T need database (pure unit tests)
  const noDatabaseNeeded = testFile.includes('utils/') ||
                           testFile.includes('middleware/') ||
                           testFile.includes('helpers.test') ||
                           testFile.includes('email.service') ||
                           testFile.includes('webhook.service');

  // Tests that DO need database (models, services, integration tests)
  const needsDatabase = !noDatabaseNeeded && (
                        testFile.includes('integration') ||
                        testFile.includes('infrastructure.test') ||
                        testFile.includes('db.helper') ||
                        testFile.includes('models/') ||
                        testFile.includes('services/') ||
                        testFile.includes('admin.service') ||
                        testFile.includes('backup.service') ||
                        testFile.includes('domain.service') ||
                        testFile.includes('payment.service') ||
                        testFile.includes('subscription.service'));

  if (!needsDatabase) {
    console.log('Skipping MongoDB setup for unit test');
    return;
  }

  try {
    // Disconnect if already connected
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }

    // Always connect to remote MongoDB
    await mongoose.connect(REMOTE_MONGO_URL, {
      serverSelectionTimeoutMS: 30000, // 30 second timeout
      socketTimeoutMS: 30000,
    });

    console.log('Connected to remote MongoDB for tests');
  } catch (error) {
    console.error('Failed to connect to remote MongoDB:', error);
    throw error; // Fail fast if we can't connect
  }
}, 60000); // 60 second timeout for setup

afterAll(async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
});

// NOTE: Database clearing is NOT done globally here.
// Each test file is responsible for clearing data in its own beforeEach if needed.
// This prevents conflicts where test-specific beforeEach creates data that global beforeEach would delete.

// Increase timeout for DB operations
jest.setTimeout(30000);
