import { Request, Response, NextFunction } from 'express';

/**
 * Minimal in-memory stand-in for the node-redis v4+ client. Plain functions, not
 * jest mocks, so jest's resetMocks cannot strip the behaviour between tests.
 */
export const createFakeRedis = () => {
  const store = new Map<string, string>();
  return {
    store,
    isReady: true,
    isOpen: true,
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string, options?: { NX?: boolean }) => {
      if (options?.NX && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    },
    setEx: async (key: string, _ttl: number, value: string) => {
      store.set(key, value);
      return 'OK';
    },
    del: async (keys: string | string[]) =>
      (Array.isArray(keys) ? keys : [keys]).filter((key) => store.delete(key)).length,
    keys: async (pattern: string) =>
      [...store.keys()].filter((key) => key.startsWith(pattern.replace(/\*$/, ''))),
    ttl: async () => 3600,
    expire: async () => 1,
    incr: async () => 1,
    sAdd: async () => 1,
    zIncrBy: async () => 1,
    zCard: async () => 0,
    zRem: async () => 1,
  };
};

export interface MockResponse {
  statusCode: number;
  body: any;
  headers: Record<string, string>;
  redirectedTo?: string;
  responses: number;
}

export const createRes = (): { res: Response; sent: MockResponse } => {
  const sent: MockResponse = { statusCode: 200, body: undefined, headers: {}, responses: 0 };
  const respond = (body: unknown) => {
    sent.body = body;
    sent.responses += 1;
    return res;
  };
  const res: any = {
    status: (code: number) => {
      sent.statusCode = code;
      return res;
    },
    json: respond,
    send: respond,
    setHeader: (name: string, value: string) => {
      sent.headers[name.toLowerCase()] = value;
      return res;
    },
    redirect: (code: number, url: string) => {
      sent.statusCode = code;
      sent.redirectedTo = url;
      sent.responses += 1;
    },
  };
  return { res: res as Response, sent };
};

export const createReq = (overrides: Record<string, unknown> = {}): Request =>
  ({
    params: {},
    query: {},
    body: {},
    headers: { 'user-agent': 'Mozilla/5.0' },
    ip: '203.0.113.5',
    socket: {},
    ...overrides,
  }) as unknown as Request;

type Handler = (req: Request, res: Response, next: NextFunction) => unknown;

/** Runs a controller and reports what it sent and what it passed to next(). */
export const run = async (handler: Handler, overrides: Record<string, unknown> = {}) => {
  const { res, sent } = createRes();
  let error: any;
  await handler(createReq(overrides), res, (err?: unknown) => {
    error = err;
  });
  return { sent, error };
};
