import { inspect } from 'util';
import { logger } from '../../../src/utils/logger';

const LEVELS = ['error', 'warn', 'info', 'debug'] as const;

/** Every call to the (globally mocked) logger, with nested values spelled out */
export const loggedLines = (): string[] =>
  LEVELS.flatMap((level) =>
    (logger[level] as unknown as jest.Mock).mock.calls.map(
      (args: unknown[]) => `${level}: ${args.map((arg) => (typeof arg === 'string' ? arg : inspect(arg, { depth: 8 }))).join(' ')}`
    )
  );
