import type { Metric } from 'web-vitals';

const metric = (name: string) =>
  ({
    name,
    value: 1,
    rating: 'good',
    delta: 1,
    id: 'v1-1',
    navigationType: 'navigate',
  }) as unknown as Metric;

const beacon = jest.fn(() => true);
const define = (target: object, name: string, value: unknown) =>
  Object.defineProperty(target, name, { configurable: true, value });

/** A fresh module stands for a new page load */
function load({ hidden = false, doNotTrack = null as string | null } = {}) {
  define(document, 'visibilityState', hidden ? 'hidden' : 'visible');
  define(navigator, 'doNotTrack', doNotTrack);
  let report!: (metric: Metric) => void;
  jest.isolateModules(() => {
    report = jest.requireActual<typeof import('@/lib/vitals')>('@/lib/vitals')
      .reportWebVitals;
  });
  return report;
}

const env = process.env.NEXT_PUBLIC_API_URL;

beforeEach(() => {
  process.env.NEXT_PUBLIC_API_URL = 'http://api.test/api';
  beacon.mockClear();
  define(navigator, 'sendBeacon', beacon);
});

afterAll(() => {
  process.env.NEXT_PUBLIC_API_URL = env;
});

describe('web vitals reporting', () => {
  it('sends each of the five standard metrics once per page load', () => {
    const report = load();
    const names = ['CLS', 'LCP', 'INP', 'FCP', 'TTFB'];
    [...names, ...names].forEach(name => report(metric(name)));

    expect(beacon).toHaveBeenCalledTimes(5);
    const sent = beacon.mock.calls.map(
      call => JSON.parse((call as unknown as [string, string])[1]).name
    );
    expect(sent).toEqual(names);
    expect(beacon).toHaveBeenCalledWith('http://api.test/api/vitals', expect.any(String));
  });

  it('ignores other metrics', () => {
    const report = load();
    ['FID', 'Next.js-hydration'].forEach(name => report(metric(name)));
    expect(beacon).not.toHaveBeenCalled();
  });

  it.each([
    ['the page was loaded in a hidden tab', { hidden: true }],
    ['Do Not Track is on', { doNotTrack: '1' }],
  ])('sends nothing when %s', (_, options) => {
    load(options)(metric('LCP'));
    expect(beacon).not.toHaveBeenCalled();
  });

  it('falls back to a keepalive fetch and swallows its failure', async () => {
    define(navigator, 'sendBeacon', undefined);
    const fetchMock = jest.fn(() => Promise.reject(new Error('429')));
    define(window, 'fetch', fetchMock);

    const report = load();
    report(metric('LCP'));
    report(metric('LCP'));
    await Promise.resolve();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://api.test/api/vitals',
      expect.objectContaining({ method: 'POST', keepalive: true })
    );
  });
});
