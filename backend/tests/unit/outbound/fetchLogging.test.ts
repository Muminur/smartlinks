import * as redisConfig from '../../../src/config/redis';
import { blockMaliciousBots } from '../../../src/middleware/botDetection.middleware';
import { urlPreviewService } from '../../../src/services/urlPreview.service';
import { hashIp } from '../../../src/utils/analytics.utils';
import { extractUrlMetadata, extractUrlMetadataWithCache } from '../../../src/utils/metadataExtractor';
import { loggedLines } from './logs';
import { SandboxNetwork } from './network';

const network = new SandboxNetwork();
const SECRET = 'tok3n-secret';
const PATH = `/private/path?token=${SECRET}#frag`;

beforeAll(() => network.start());
afterAll(() => network.stop());
beforeEach(() => {
  network.install();
  network.hosts['internal.test'] = [['10.0.0.5']];
});

describe.each([
  ['urlPreviewService.getUrlPreview', (url: string): Promise<unknown> => urlPreviewService.getUrlPreview(url)],
  ['extractUrlMetadata', (url: string): Promise<unknown> => extractUrlMetadata(url)],
])('%s failure log', (_name, fetchPage) => {
  const respond = (status: number, headers: Record<string, string>, body: string | Buffer = SECRET) => () => {
    network.handler = (_req, res) => {
      res.writeHead(status, { 'Set-Cookie': SECRET, ...headers }).end(body);
    };
  };

  it.each<[string, string, string, () => void]>([
    ['blocked address', `http://internal.test${PATH}`, 'http://internal.test reason=BLOCKED_ADDRESS', () => undefined],
    ['blocked literal', `http://127.0.0.1:8080${PATH}`, 'http://127.0.0.1:8080 reason=BLOCKED_ADDRESS', () => undefined],
    ['credentials', `http://user:${SECRET}@public.test${PATH}`, 'http://public.test reason=INVALID_URL', () => undefined],
    ['unparsable URL', `not a url ${SECRET}`, 'invalid-url reason=INVALID_URL', () => undefined],
    ['non-HTTP URL', `data:text/html,${SECRET}`, 'invalid-url reason=INVALID_URL', () => undefined],
    ['unknown host', `http://missing.test${PATH}`, 'http://missing.test reason=ENOTFOUND', () => undefined],
    ['HTTP error', `http://public.test${PATH}`, 'http://public.test reason=HTTP_404', respond(404, {})],
    [
      'content type',
      `http://public.test${PATH}`,
      'http://public.test reason=BAD_CONTENT_TYPE',
      respond(200, { 'Content-Type': 'application/json' }),
    ],
    [
      'oversize',
      `http://public.test${PATH}`,
      'http://public.test reason=TOO_LARGE',
      respond(200, { 'Content-Type': 'text/html' }, Buffer.alloc(6 * 1024 * 1024, 'x')),
    ],
    [
      'redirect to a blocked address',
      `http://public.test${PATH}`,
      'http://public.test reason=BLOCKED_ADDRESS',
      respond(302, { Location: `http://127.0.0.1${PATH}` }),
    ],
    [
      'redirect loop',
      `http://public.test${PATH}`,
      'http://public.test reason=ERR_FR_TOO_MANY_REDIRECTS',
      respond(302, { Location: PATH }),
    ],
  ])('is one info line without private data: %s', async (_label, url, expected, arrange) => {
    arrange();
    await fetchPage(url);
    expect(loggedLines()).toEqual([`info: Preview fetch failed: ${expected}`]);
  });

  it('names a timeout', async () => {
    jest.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    await fetchPage(`http://public.test${PATH}`);
    expect(loggedLines()).toEqual(['info: Preview fetch failed: http://public.test reason=TIMEOUT']);
  });
});

describe('metadata extraction logs', () => {
  it('leave out the URL details and the page content on success', async () => {
    network.handler = (_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end('<title>Private title</title>');
    };
    const store: Record<string, string> = {};
    const redis = {
      isReady: true,
      get: async (key: string) => store[key] ?? null,
      setEx: async (key: string, _ttl: number, value: string) => {
        store[key] = value;
      },
    };
    (redisConfig.getRedisClient as jest.Mock).mockReturnValue(redis);

    await extractUrlMetadataWithCache(`http://public.test${PATH}`);
    expect(await extractUrlMetadataWithCache(`http://public.test${PATH}`)).toEqual({ title: 'Private title' });

    expect(loggedLines().length).toBeGreaterThan(0);
    expect(loggedLines().join('\n')).not.toMatch(/tok3n|private/i);
  });

  it('leave out the error of a broken cache entry, which quotes its content', async () => {
    (redisConfig.getRedisClient as jest.Mock).mockReturnValue({
      isReady: true,
      get: async () => SECRET,
      setEx: async () => undefined,
    });
    await extractUrlMetadataWithCache(`http://public.test${PATH}`);
    expect(loggedLines()).toContain('warn: Metadata cache unavailable, fetching directly: SyntaxError');
    expect(loggedLines().join('\n')).not.toMatch(/tok3n|private/i);
  });
});

describe('blockMaliciousBots log', () => {
  it('contains the analytics hash of the IP, not the IP', () => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    blockMaliciousBots({ ip: '203.0.113.77', headers: { 'user-agent': 'sqlmap/1.0' } } as any, res as any, jest.fn());
    expect(loggedLines()).toEqual([`warn: Malicious bot blocked: sqlmap/1.0 ip=${hashIp('203.0.113.77')}`]);
  });
});
