import net from 'net';
import type { AddressInfo } from 'net';

interface Entry {
  value: string;
  expiresAt?: number;
}

/**
 * A server on 127.0.0.1 that speaks the Redis protocol for the handful of commands the
 * tests use. With it the real client is tested, down to the commands on the wire and to a
 * connection that goes away and comes back; no Redis is installed for the tests.
 */
export const startRedisStandIn = async () => {
  const entries = new Map<string, Entry>();
  /** Every command the clients sent, without those of their handshake */
  const received: string[] = [];
  const sockets = new Set<net.Socket>();
  const subscribers = new Map<string, Set<net.Socket>>();
  const counts = { connections: 0 };

  const live = (key: string): Entry | undefined => {
    const entry = entries.get(key);
    if (entry?.expiresAt !== undefined && entry.expiresAt <= Date.now()) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  };
  const integer = (value: number): string => `:${value}\r\n`;
  const bulk = (text: string): string => `$${Buffer.byteLength(text)}\r\n${text}\r\n`;
  const array = (items: string[]): string => `*${items.length}\r\n${items.join('')}`;
  const add = (key: string, amount: number): string => {
    const entry = live(key);
    const value = Number(entry?.value ?? 0) + amount;
    entries.set(key, { value: String(value), expiresAt: entry?.expiresAt });
    return integer(value);
  };

  const run = ([name, key, ...rest]: string[]): string => {
    switch (name.toUpperCase()) {
      case 'PING':
        return '+PONG\r\n';
      case 'SET': {
        const [value, ...flags] = rest;
        if (flags.includes('NX') && live(key)) return '$-1\r\n';
        const px = flags.indexOf('PX');
        const ex = flags.indexOf('EX');
        let expiresAt: number | undefined;
        if (px >= 0) expiresAt = Date.now() + Number(flags[px + 1]);
        if (ex >= 0) expiresAt = Date.now() + Number(flags[ex + 1]) * 1000;
        entries.set(key, { value, expiresAt });
        return '+OK\r\n';
      }
      case 'SETEX':
        entries.set(key, { value: rest[1], expiresAt: Date.now() + Number(rest[0]) * 1000 });
        return '+OK\r\n';
      case 'GET': {
        const entry = live(key);
        return entry ? bulk(entry.value) : '$-1\r\n';
      }
      case 'INCR':
        return add(key, 1);
      case 'DECR':
        return add(key, -1);
      case 'PTTL': {
        const entry = live(key);
        if (!entry) return integer(-2);
        return integer(entry.expiresAt === undefined ? -1 : entry.expiresAt - Date.now());
      }
      case 'PEXPIRE': {
        const entry = live(key);
        if (entry) entry.expiresAt = Date.now() + Number(rest[0]);
        return integer(entry ? 1 : 0);
      }
      case 'DEL':
        return integer([key, ...rest].filter((name) => entries.delete(name)).length);
      case 'PUBLISH': {
        const listeners = subscribers.get(key) ?? new Set<net.Socket>();
        for (const listener of listeners) {
          listener.write(array([bulk('message'), bulk(key), bulk(rest[0])]));
        }
        return integer(listeners.size);
      }
      default:
        return `-ERR unknown command '${name}'\r\n`;
    }
  };

  /** One command of the request protocol: an array of bulk strings */
  const parse = (buffer: Buffer): { args: string[]; length: number } | null => {
    let offset = 0;
    const line = (): string | null => {
      const end = buffer.indexOf('\r\n', offset);
      if (end < 0) return null;
      const text = buffer.toString('utf8', offset, end);
      offset = end + 2;
      return text;
    };
    const header = line();
    if (header === null) return null;
    const args: string[] = [];
    for (let i = 0; i < Number(header.slice(1)); i++) {
      const size = line();
      if (size === null) return null;
      const length = Number(size.slice(1));
      if (buffer.length < offset + length + 2) return null;
      args.push(buffer.toString('utf8', offset, offset + length));
      offset += length + 2;
    }
    return { args, length: offset };
  };

  const server = net.createServer((socket) => {
    counts.connections++;
    sockets.add(socket);
    socket.on('close', () => {
      sockets.delete(socket);
      for (const listeners of subscribers.values()) listeners.delete(socket);
    });
    socket.on('error', () => undefined);
    let pending = Buffer.alloc(0);
    let transaction: string[][] | null = null;

    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      for (let command = parse(pending); command; command = parse(pending)) {
        pending = pending.subarray(command.length);
        const { args } = command;
        const name = args[0].toUpperCase();
        // What the client says about itself when it connects
        if (name === 'CLIENT' || name === 'SELECT' || name === 'AUTH') {
          socket.write('+OK\r\n');
          continue;
        }
        if (name === 'HELLO') {
          socket.write('-ERR unknown command\r\n');
          continue;
        }
        received.push(args.join(' '));
        if (name === 'MULTI') {
          transaction = [];
          socket.write('+OK\r\n');
        } else if (name === 'EXEC') {
          const replies = (transaction ?? []).map(run);
          transaction = null;
          socket.write(array(replies));
        } else if (transaction) {
          transaction.push(args);
          socket.write('+QUEUED\r\n');
        } else if (name === 'SUBSCRIBE' || name === 'UNSUBSCRIBE') {
          const channel = args[1];
          const listeners = subscribers.get(channel) ?? new Set<net.Socket>();
          subscribers.set(channel, listeners);
          if (name === 'SUBSCRIBE') listeners.add(socket);
          else listeners.delete(socket);
          const subscribed = [...subscribers.values()].filter((set) => set.has(socket)).length;
          socket.write(array([bulk(name.toLowerCase()), bulk(channel), integer(subscribed)]));
        } else if (name === 'QUIT') {
          socket.end('+OK\r\n');
        } else {
          socket.write(run(args));
        }
      }
    });
  });

  const listen = (port: number): Promise<void> =>
    new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });

  await listen(0);
  const { port } = server.address() as AddressInfo;

  return {
    port,
    received,
    entries,
    /** Number of connections accepted since the start */
    counts,
    /** Connections that are open now */
    openConnections: (): number => sockets.size,
    /** Connections that listen to a channel now */
    subscriberCount: (channel: string): number => subscribers.get(channel)?.size ?? 0,
    /** Drops every connection and refuses new ones, like a Redis that went down */
    stop: async (): Promise<void> => {
      if (!server.listening) return;
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
    /** Accepts connections again on the same port, like a Redis that came back */
    start: async (): Promise<void> => {
      if (!server.listening) await listen(port);
    },
  };
};

export type RedisStandIn = Awaited<ReturnType<typeof startRedisStandIn>>;
