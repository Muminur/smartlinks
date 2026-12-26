/**
 * In-memory stand-in for the node-redis commands that counters use, with expiry. Keys
 * expire by Date.now(), so jest's fake timers move them. Plain functions, not jest mocks,
 * so jest's resetMocks cannot strip the behaviour between tests.
 */

interface Entry {
  value: string;
  expiresAt?: number;
}

interface SetOptions {
  expiration?: { type: 'PX' | 'EX'; value: number };
  condition?: 'NX';
}

type Reply = string | number | null;

export const createCounterRedis = () => {
  const entries = new Map<string, Entry>();
  /** Every command that reached this server, in order */
  const calls: string[] = [];
  /** Requests sent to this server: a transaction is one */
  const stats = { roundTrips: 0 };
  /** How the next commands end: set one to make Redis fail or hang */
  const behaviour: { failWith?: Error; hang: boolean } = { hang: false };

  const live = (key: string): Entry | undefined => {
    const entry = entries.get(key);
    if (entry?.expiresAt !== undefined && entry.expiresAt <= Date.now()) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  };

  const add = (key: string, amount: number): number => {
    const entry = live(key);
    const value = Number(entry?.value ?? 0) + amount;
    if (!Number.isInteger(value)) {
      throw new Error('ERR value is not an integer or out of range');
    }
    entries.set(key, { value: String(value), expiresAt: entry?.expiresAt });
    return value;
  };

  const commands = {
    get: (key: string): Reply => live(key)?.value ?? null,
    set: (key: string, value: string, options: SetOptions = {}): Reply => {
      if (options.condition === 'NX' && live(key)) {
        return null;
      }
      const { expiration } = options;
      const lifetime = expiration && expiration.value * (expiration.type === 'EX' ? 1000 : 1);
      entries.set(key, {
        value,
        expiresAt: lifetime === undefined ? undefined : Date.now() + lifetime,
      });
      return 'OK';
    },
    incr: (key: string): Reply => add(key, 1),
    decr: (key: string): Reply => add(key, -1),
    pTTL: (key: string): Reply => {
      const entry = live(key);
      if (!entry) return -2;
      return entry.expiresAt === undefined ? -1 : entry.expiresAt - Date.now();
    },
    pExpire: (key: string, milliseconds: number): Reply => {
      const entry = live(key);
      if (!entry) return 0;
      entry.expiresAt = Date.now() + milliseconds;
      return 1;
    },
    del: (key: string): Reply => (entries.delete(key) ? 1 : 0),
  };
  type Name = keyof typeof commands;

  const answer = <T>(work: () => T): Promise<T> => {
    stats.roundTrips += 1;
    if (behaviour.hang) return new Promise<T>(() => undefined);
    if (behaviour.failWith) return Promise.reject(behaviour.failWith);
    try {
      return Promise.resolve(work());
    } catch (error) {
      return Promise.reject(error);
    }
  };

  const invoke = (name: Name, args: unknown[]): Reply => {
    calls.push(name);
    return (commands[name] as (...parameters: unknown[]) => Reply)(...args);
  };

  const direct = Object.fromEntries(
    (Object.keys(commands) as Name[]).map((name) => [
      name,
      (...args: unknown[]) => answer(() => invoke(name, args)),
    ])
  ) as { [K in Name]: (...args: Parameters<(typeof commands)[K]>) => Promise<Reply> };

  /** A transaction: the commands run together when exec() is called */
  const multi = () => {
    const queued: Array<() => Reply> = [];
    const chain: Record<string, unknown> = {
      exec: () => answer(() => queued.map((command) => command())),
    };
    for (const name of Object.keys(commands) as Name[]) {
      chain[name] = (...args: unknown[]) => {
        queued.push(() => invoke(name, args));
        return chain;
      };
    }
    return chain;
  };

  return {
    ...direct,
    multi,
    isReady: true,
    isOpen: true,
    calls,
    stats,
    behaviour,
    /** Keys that have not expired */
    keys: (): string[] => [...entries.keys()].filter((key) => live(key)),
    /** Value and remaining lifetime of a key, as Redis would report them */
    peek: (key: string) => ({ value: commands.get(key), ttl: commands.pTTL(key) }),
    /** Puts a key in place, without expiry unless one is given */
    seed: (key: string, value: string, lifetimeMs?: number): void => {
      entries.set(key, {
        value,
        expiresAt: lifetimeMs === undefined ? undefined : Date.now() + lifetimeMs,
      });
    },
  };
};

export type CounterRedis = ReturnType<typeof createCounterRedis>;
