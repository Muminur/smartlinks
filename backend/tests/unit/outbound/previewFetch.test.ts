import { gzipSync } from 'zlib';
import { urlPreviewService } from '../../../src/services/urlPreview.service';
import { extractUrlMetadata, isSafeUrl } from '../../../src/utils/metadataExtractor';
import { LITERAL_URLS, NON_PUBLIC_ADDRESSES, PUBLIC_IP, SandboxNetwork } from './network';

const network = new SandboxNetwork();
const PAGE = '<html><head><title>Secret page</title></head></html>';

const fetchers: Array<[string, (url: string) => Promise<{ title?: string }>]> = [
  ['urlPreviewService.getUrlPreview', (url) => urlPreviewService.getUrlPreview(url)],
  ['extractUrlMetadata', (url) => extractUrlMetadata(url)],
];

beforeAll(() => network.start());
afterAll(() => network.stop());
beforeEach(() => {
  network.install();
  network.handler = (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(PAGE);
  };
});

describe.each(fetchers)('%s', (_name, fetchTitle) => {
  it('reads a public page', async () => {
    expect((await fetchTitle('http://public.test/')).title).toBe('Secret page');
  });

  it.each(NON_PUBLIC_ADDRESSES)('does not contact a host resolving to %s (%s)', async (_label, address) => {
    network.hosts['internal.test'] = [[address]];
    expect((await fetchTitle('http://internal.test/')).title).toBeUndefined();
    expect(network.connections).toEqual([]);
  });

  it.each([...LITERAL_URLS, 'http://user:pass@public.test/', 'data:text/html,<title>x</title>'])(
    'does not contact %s',
    async (url) => {
      expect((await fetchTitle(url)).title).toBeUndefined();
      expect(network.connections).toEqual([]);
    }
  );

  it.each(['http://127.0.0.1/admin', 'http://internal.test/admin', 'http://[::1]/', 'http://2130706433/'])(
    'does not follow a public page redirecting to %s',
    async (location) => {
      network.hosts['internal.test'] = [['10.0.0.5']];
      network.handler = (req, res) => {
        if (req.url === '/start') res.writeHead(302, { Location: location }).end();
        else res.end(PAGE);
      };
      expect((await fetchTitle('http://public.test/start')).title).toBeUndefined();
      expect(network.connections.map((c) => c.address)).toEqual([PUBLIC_IP]);
    }
  );

  it('follows a public redirect, but not an endless chain', async () => {
    network.handler = (req, res) => {
      if (req.url === '/start') res.writeHead(302, { Location: 'http://public.test/page' }).end();
      else if (req.url === '/page') res.setHeader('Content-Type', 'text/html').end(PAGE);
      else res.writeHead(302, { Location: '/loop' }).end();
    };
    expect((await fetchTitle('http://public.test/start')).title).toBe('Secret page');

    network.requests = [];
    expect((await fetchTitle('http://public.test/loop')).title).toBeUndefined();
    expect(network.requests.length).toBeLessThanOrEqual(4);
  });

  it('ignores content that is not HTML', async () => {
    network.handler = (_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(PAGE);
    };
    expect((await fetchTitle('http://public.test/')).title).toBeUndefined();
  });

  it('gives up on a decompression bomb', async () => {
    const bomb = gzipSync(Buffer.concat([Buffer.from(PAGE), Buffer.alloc(20 * 1024 * 1024)]));
    network.handler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip' });
      res.end(bomb);
    };
    expect((await fetchTitle('http://public.test/')).title).toBeUndefined();
  });

  it('ignores proxy settings from the environment', async () => {
    const saved = process.env.http_proxy;
    process.env.http_proxy = 'http://10.0.0.9:8080';
    try {
      await fetchTitle('http://public.test/');
    } finally {
      if (saved === undefined) delete process.env.http_proxy;
      else process.env.http_proxy = saved;
    }
    expect(network.connections.map((c) => c.address)).toEqual([PUBLIC_IP]);
  });
});

describe('isSafeUrl', () => {
  it.each([
    'http://127.0.0.2/',
    'http://0.0.0.0/',
    'http://100.64.0.1/',
    'http://224.0.0.1/',
    'http://app.localhost/',
    'http://user:pass@public.test/',
  ])('rejects %s', (url) => {
    expect(isSafeUrl(url)).toBe(false);
  });
});
