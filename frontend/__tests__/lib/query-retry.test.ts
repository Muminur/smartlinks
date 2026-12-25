import { shouldRetryQuery } from '@/lib/query-retry';
import { errorWithWait } from '@/lib/utils/format-wait';
import { rangeNotice } from '@/lib/api/analytics';

describe('shouldRetryQuery', () => {
  it.each([400, 401, 403, 404, 409, 422, 429])('never retries a %i', (status) => {
    expect(shouldRetryQuery(0, { status })).toBe(false);
    expect(shouldRetryQuery(0, { response: { status } })).toBe(false);
  });

  it.each([
    ['a network error', { message: 'Network Error' }],
    ['a 500', { status: 500 }],
    ['a 503', { response: { status: 503 } }],
  ])('retries %s at most three times', (_name, error) => {
    expect([0, 1, 2, 3].map((n) => shouldRetryQuery(n, error))).toEqual([true, true, true, false]);
  });
});

describe('account analytics timeouts', () => {
  it.each(['/analytics/user', '/analytics/user/timeline'])('are not retried (%s)', (url) => {
    expect(shouldRetryQuery(0, { status: 503, url })).toBe(false);
  });

  it('still retries network errors there, and 503 elsewhere', () => {
    expect(shouldRetryQuery(0, { url: '/analytics/user/timeline' })).toBe(true);
    expect(shouldRetryQuery(0, { status: 503, url: '/analytics/link/1/devices' })).toBe(true);
  });

  it('show the server message with a hint', () => {
    const error = { status: 503, url: '/analytics/user/devices', message: 'It took too long.' };
    expect(errorWithWait(error, 'x')).toBe(
      'It took too long. Choose a shorter date range and try again.'
    );
  });

  it('tells the user when a range is shortened', () => {
    const end = new Date('2026-01-01');
    expect(rangeNotice({ start: new Date('2025-12-01'), end })).toBeNull();
    expect(rangeNotice({ start: new Date('2024-06-01'), end })).toMatch(/365 days/);
    expect(rangeNotice({ start: new Date('2020-01-01'), end })).toMatch(/2 years/);
  });
});
