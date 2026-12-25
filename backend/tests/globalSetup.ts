import { MongoMemoryServer } from 'mongodb-memory-server';

/**
 * Jest `globalSetup`.
 *
 * Starts one throwaway in-memory MongoDB for the whole test run and publishes
 * its connection string through `process.env.TEST_MONGODB_URI`, which
 * tests/setup.ts reads.
 *
 * To run the suite against a MongoDB you manage yourself, set
 * `TEST_MONGODB_URI` before invoking Jest; no in-memory server is started in
 * that case. Point it at a disposable database only: the tests delete data.
 */
export default async function globalSetup(): Promise<void> {
  if (process.env.TEST_MONGODB_URI) {
    return;
  }

  const mongod = await MongoMemoryServer.create({
    instance: { dbName: 'smartlinks_test' },
  });

  process.env.TEST_MONGODB_URI = mongod.getUri('smartlinks_test');
  (globalThis as { __SMARTLINKS_MONGOD__?: MongoMemoryServer }).__SMARTLINKS_MONGOD__ = mongod;
}
