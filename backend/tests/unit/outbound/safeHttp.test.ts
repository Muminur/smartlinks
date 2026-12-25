import axios from 'axios';
import net from 'net';
import { gzipSync } from 'zlib';
import {
  assertSafeUrl,
  assertSafeUrlResolved,
  isPublicAddress,
  safeRequestConfig,
  UnsafeUrlError,
} from '../../../src/utils/safeHttp';
import { LITERAL_URLS, NON_PUBLIC_ADDRESSES, PUBLIC_IP, SandboxNetwork } from './network';

const network = new SandboxNetwork();
const limits = { totalTimeoutMs: 5000, maxResponseBytes: 64 * 1024 };
const get = (url: string, overrides = {}) => axios.get(url, safeRequestConfig({ ...limits, ...overrides }));

beforeAll(() => network.start());
afterAll(() => network.stop());
beforeEach(() => network.install());

describe('isPublicAddress', () => {
  it.each(NON_PUBLIC_ADDRESSES)('rejects %s (%s)', (_label, address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(['', 'example.com', 'fe80::1%eth0', '2001:db8::1', '3fff::1', '172.16.0.0', '100.127.255.255'])(
    'rejects %p',
    (address) => {
      expect(isPublicAddress(address)).toBe(false);
    }
  );

  it.each([
    '8.8.8.8',
    PUBLIC_IP,
    '172.15.255.255',
    '172.32.0.0',
    '100.63.255.255',
    '100.128.0.0',
    '223.255.255.255',
    '2606:4700:4700::1111',
    '2001:4860:4860::8888',
    '::ffff:8.8.8.8',
    '64:ff9b::8.8.8.8',
    '2002:808:808::1',
  ])('accepts %s', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });
});

describe('assertSafeUrl', () => {
  it.each([
    ...LITERAL_URLS,
    'file:///etc/passwd',
    'gopher://public.test/',
    'ftp://public.test/',
    'data:text/plain,x',
    'http://u:p@public.test/',
    '',
  ])('rejects %p', (url) => {
    expect(() => assertSafeUrl(url)).toThrow(UnsafeUrlError);
  });

  it('accepts http and https on any port', () => {
    expect(assertSafeUrl('https://public.test:8443/x').port).toBe('8443');
    expect(assertSafeUrl('http://8.8.8.8/').hostname).toBe('8.8.8.8');
  });
});

describe('requests', () => {
  it('checks literal addresses at connection level, even without assertSafeUrl', async () => {
    for (const url of ['http://127.0.0.1/', 'http://[::1]/', 'https://10.0.0.5/']) {
      await expect(get(url)).rejects.toThrow(/non-public/);
    }
    expect(network.connections).toEqual([]);
  });

  it('checks the addresses behind https hosts too', async () => {
    network.hosts['internal.test'] = [['10.0.0.5']];
    await expect(get('https://internal.test/')).rejects.toThrow(/non-public/);
    expect(network.connections).toEqual([]);
  });

  it('keeps the host name for TLS while connecting to the validated address', async () => {
    let hello = Buffer.alloc(0);
    const received = new Promise<void>((resolve) => {
      const server = net.createServer((socket) => {
        socket.on('error', () => undefined);
        socket.once('data', (data) => {
          hello = data;
          socket.destroy();
          server.close(() => resolve());
        });
      });
      server.listen(0, '127.0.0.1', () => {
        const httpPort = network.port;
        network.port = (server.address() as net.AddressInfo).port;
        server.once('close', () => (network.port = httpPort));
        get('https://public.test/').catch(() => undefined);
      });
    });
    await received;
    expect(hello.includes('public.test')).toBe(true); // SNI
    expect(network.connections).toEqual([{ host: 'public.test', address: PUBLIC_IP, port: 443 }]);
  });

  it('checks every redirect hop, resolving each once', async () => {
    network.hosts['second.test'] = [[PUBLIC_IP]];
    network.hosts['internal.test'] = [['192.168.1.1']];
    network.handler = (req, res) => {
      const next = req.headers.host === 'public.test' ? 'http://second.test/' : 'http://internal.test/';
      res.writeHead(302, { Location: next }).end();
    };
    await expect(get('http://public.test/', { maxRedirects: 3 })).rejects.toThrow(/non-public/);
    expect(network.dnsCalls).toEqual(['public.test', 'second.test', 'internal.test']);
    expect(network.connections.map((c) => c.host)).toEqual(['public.test', 'second.test']);
  });

  it('refuses redirects to other schemes or to URLs with credentials', async () => {
    for (const location of ['file:///etc/passwd', 'ftp://public.test/', 'http://u:p@public.test/']) {
      network.requests = [];
      network.handler = (_req, res) => {
        res.writeHead(302, { Location: location }).end();
      };
      await expect(get('http://public.test/', { maxRedirects: 3 })).rejects.toThrow();
      expect(network.requests).toHaveLength(1);
    }
  });

  it('stops reading a response that never ends once it is over the limit', async () => {
    let sent = 0;
    network.handler = (_req, res) => {
      const timer = setInterval(() => {
        sent += 16 * 1024;
        res.write(Buffer.alloc(16 * 1024));
      }, 1);
      res.on('close', () => clearInterval(timer));
    };
    await expect(get('http://public.test/')).rejects.toThrow(/maxContentLength/);
    expect(sent).toBeLessThan(1024 * 1024);
  });

  it('applies the size limit to decompressed data', async () => {
    const compressed = gzipSync(Buffer.alloc(10 * 1024 * 1024));
    expect(compressed.length).toBeLessThan(limits.maxResponseBytes);
    network.handler = (_req, res) => {
      res.writeHead(200, { 'Content-Encoding': 'gzip' }).end(compressed);
    };
    await expect(get('http://public.test/')).rejects.toThrow(/maxContentLength/);
  });

  it('applies the total timeout to a response that trickles in', async () => {
    network.handler = (_req, res) => {
      const timer = setInterval(() => res.write('x'), 20);
      res.on('close', () => clearInterval(timer));
    };
    const start = Date.now();
    await expect(get('http://public.test/', { totalTimeoutMs: 300 })).rejects.toMatchObject({
      code: 'ERR_CANCELED',
    });
    expect(Date.now() - start).toBeLessThan(3000);
  });
});

describe('ALLOW_PRIVATE_WEBHOOK_TARGETS', () => {
  const saved = { ...process.env };
  afterEach(() => {
    delete process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS;
    process.env.NODE_ENV = saved.NODE_ENV;
  });

  it('allows private targets outside production, on the real network stack', async () => {
    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = 'true';
    // The first answer is the local server; a second lookup would fail
    network.hosts['local.test'] = [['127.0.0.1'], ['10.255.255.1']];
    const response = await get(`http://local.test:${network.port}/`);
    expect(response.data).toBe('ok');
    expect(network.dnsCalls).toEqual(['local.test']);
    await expect(assertSafeUrlResolved('http://localhost:3000/')).resolves.toBeUndefined();
    expect(() => assertSafeUrl('file:///etc/passwd')).toThrow(UnsafeUrlError);
  });

  it('is ignored in production, and for any value but "true"', async () => {
    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = '1';
    expect(() => assertSafeUrl('http://127.0.0.1/')).toThrow(UnsafeUrlError);

    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = 'true';
    process.env.NODE_ENV = 'production';
    expect(() => assertSafeUrl('http://127.0.0.1/')).toThrow(UnsafeUrlError);
    await expect(get(`http://127.0.0.1:${network.port}/`)).rejects.toThrow(/non-public/);
    expect(network.requests).toEqual([]);
  });
});
