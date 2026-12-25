import type { MongoMemoryServer } from 'mongodb-memory-server';

/**
 * Jest `globalTeardown`: stops the in-memory MongoDB started by
 * tests/globalSetup.ts (a no-op when the run used an external TEST_MONGODB_URI).
 */
export default async function globalTeardown(): Promise<void> {
  const holder = globalThis as { __SMARTLINKS_MONGOD__?: MongoMemoryServer };

  if (holder.__SMARTLINKS_MONGOD__) {
    await holder.__SMARTLINKS_MONGOD__.stop();
    holder.__SMARTLINKS_MONGOD__ = undefined;
  }
}
