/**
 * `npm run dev:memory`: run the API with nothing installed but Node.
 *
 * Starts an in-memory MongoDB, then runs the normal dev server (nodemon) as a
 * child process pointed at it, with Redis disabled and random JWT secrets. The
 * database lives in this process, so data survives hot reloads but not Ctrl+C.
 */
const { spawn } = require('child_process');
const { randomBytes } = require('crypto');
const path = require('path');

const DB_NAME = 'smartlinks_dev';
// Longer than the server's own 10 s shutdown limit
const CHILD_EXIT_TIMEOUT_MS = 12000;
const backendRoot = path.resolve(__dirname, '..');

if ((process.env.NODE_ENV || '').trim().toLowerCase() === 'production') {
  console.error(
    'dev:memory refuses to run with NODE_ENV=production: it keeps all data in memory and loses it on exit.'
  );
  process.exit(1);
}

process.chdir(backendRoot);

let mongod;
let child;
let stopping = false;

const cleanUpAndExit = async (code) => {
  try {
    if (mongod) {
      await mongod.stop();
      console.log('In-memory MongoDB stopped, its data is gone.');
    }
  } catch (error) {
    console.error(`Could not stop the in-memory MongoDB cleanly: ${error.message}`);
  }
  process.exit(code);
};

const onSignal = (signal) => {
  if (stopping) {
    return;
  }
  stopping = true;

  if (!child) {
    void cleanUpAndExit(0);
    return;
  }

  // The database is stopped by the child's exit handler, after the API has
  // disconnected from it. On Windows the console delivers Ctrl+C to the child
  // itself, and kill() would terminate it without a graceful shutdown.
  if (process.platform !== 'win32') {
    child.kill(signal);
  }
  setTimeout(() => child.kill('SIGKILL'), CHILD_EXIT_TIMEOUT_MS).unref();
};

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => onSignal(signal));
}

const main = async () => {
  const { MongoMemoryServer } = require('mongodb-memory-server');

  console.log('Starting in-memory MongoDB (the first run may download the MongoDB binary)...');
  mongod = await MongoMemoryServer.create({ instance: { dbName: DB_NAME } });
  if (stopping) {
    return;
  }

  const env = {
    // Not needed for a local trial; can still be switched on from the shell
    ENABLE_EMAIL: 'false',
    QR_CODE_ENABLED: 'true',
    ...process.env,
    // These win over the shell and over backend/.env
    NODE_ENV: 'development',
    MONGODB_URI: mongod.getUri(DB_NAME),
    MONGODB_DIRECT_CONNECTION: '',
    REDIS_ENABLED: 'false',
    REDIS_URL: '',
    JWT_SECRET: randomBytes(48).toString('hex'),
    JWT_REFRESH_SECRET: randomBytes(48).toString('hex'),
  };

  const line = '='.repeat(70);
  console.log(
    [
      '',
      line,
      '  IN-MEMORY DEVELOPMENT MODE - ALL DATA IS LOST WHEN YOU STOP IT',
      line,
      `  MongoDB : ${env.MONGODB_URI}`,
      '  Redis   : disabled',
      '  JWT     : random secrets for this run (you are logged out on restart)',
      '  Stop    : Ctrl+C',
      line,
      '',
    ].join('\n')
  );

  child = spawn(process.execPath, [require.resolve('nodemon/bin/nodemon.js')], {
    cwd: backendRoot,
    env,
    stdio: 'inherit',
  });
  child.on('error', (error) => {
    console.error(`Could not start the dev server: ${error.message}`);
    void cleanUpAndExit(1);
  });
  child.on('exit', (code) => void cleanUpAndExit(stopping ? 0 : (code ?? 1)));
};

main().catch((error) => {
  if (stopping) {
    return;
  }
  console.error(`Could not start the in-memory MongoDB: ${error.message}`);
  console.error(
    'If the MongoDB binary could not be downloaded, check your internet connection or proxy, ' +
      'or set MONGOMS_SYSTEM_BINARY to the path of an installed mongod.'
  );
  void cleanUpAndExit(1);
});
