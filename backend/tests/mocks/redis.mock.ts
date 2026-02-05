const mockStore = new Map<string, string>();

const getImpl = (key: string) => {
  const value = mockStore.get(key);
  return Promise.resolve(value !== undefined ? value : null);
};

const setImpl = (key: string, value: string, _options?: { EX?: number }) => {
  mockStore.set(key, value);
  return Promise.resolve('OK');
};

const setexImpl = (key: string, _ttl: number, value: string) => {
  mockStore.set(key, value);
  return Promise.resolve('OK');
};

const delImpl = (key: string) => {
  mockStore.delete(key);
  return Promise.resolve(1);
};

const existsImpl = (key: string) => {
  return Promise.resolve(mockStore.has(key) ? 1 : 0);
};

const incrImpl = (key: string) => {
  const currentValue = mockStore.get(key);
  const val = parseInt(currentValue !== undefined ? currentValue : '0') + 1;
  mockStore.set(key, val.toString());
  return Promise.resolve(val);
};

const keysImpl = (pattern: string) => {
  const regex = new RegExp(pattern.replace(/\*/g, '.*'));
  return Promise.resolve([...mockStore.keys()].filter(k => regex.test(k)));
};

const setExMock = jest.fn().mockImplementation(setexImpl);

export const redisMock = {
  get: jest.fn().mockImplementation(getImpl),
  set: jest.fn().mockImplementation(setImpl),
  setex: setExMock, // lowercase version
  setEx: setExMock, // uppercase E version (alias to same mock)
  del: jest.fn().mockImplementation(delImpl),
  exists: jest.fn().mockImplementation(existsImpl),
  expire: jest.fn().mockImplementation(() => Promise.resolve(1)),
  ttl: jest.fn().mockImplementation(() => Promise.resolve(3600)),
  incr: jest.fn().mockImplementation(incrImpl),
  keys: jest.fn().mockImplementation(keysImpl),
  zadd: jest.fn().mockImplementation(() => Promise.resolve(1)),
  zrange: jest.fn().mockImplementation(() => Promise.resolve([])),
  zrangebyscore: jest.fn().mockImplementation(() => Promise.resolve([])),
  zrem: jest.fn().mockImplementation(() => Promise.resolve(1)),
  sadd: jest.fn().mockImplementation(() => Promise.resolve(1)),
  sismember: jest.fn().mockImplementation(() => Promise.resolve(0)),
  smembers: jest.fn().mockImplementation(() => Promise.resolve([])),
  scard: jest.fn().mockImplementation(() => Promise.resolve(0)),
  publish: jest.fn().mockImplementation(() => Promise.resolve(1)),
  subscribe: jest.fn().mockImplementation(() => Promise.resolve()),
  on: jest.fn(),
  connect: jest.fn().mockImplementation(() => Promise.resolve()),
  quit: jest.fn().mockImplementation(() => Promise.resolve()),
  clear: () => mockStore.clear(),
};

export default redisMock;
