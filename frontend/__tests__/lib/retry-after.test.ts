import { parseRetryAfter } from '@/lib/axios';
import { describeBillingError } from '@/lib/api/billing';

describe('parseRetryAfter', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');

  it.each([
    ['seconds', { 'retry-after': '900' }, 900],
    ['an HTTP date', { 'retry-after': 'Thu, 01 Jan 2026 00:02:00 GMT' }, 120],
    ['a past date', { 'retry-after': 'Wed, 31 Dec 2025 23:00:00 GMT' }, 0],
    ['RateLimit-Reset as fallback', { 'ratelimit-reset': '42' }, 42],
    ['Retry-After before RateLimit-Reset', { 'retry-after': '5', 'ratelimit-reset': '42' }, 5],
    ['no headers', {}, undefined],
    ['garbage', { 'retry-after': 'soon', 'ratelimit-reset': '-5' }, undefined],
    ['a negative number', { 'retry-after': '-1' }, undefined],
    ['garbage with a usable reset', { 'retry-after': '1.5', 'ratelimit-reset': '7' }, 7],
  ])('reads %s', (_name, headers, expected) => {
    expect(parseRetryAfter(headers, now)).toBe(expected);
  });

  it('is used in the billing message when present', () => {
    expect(
      describeBillingError({ status: 429, code: 'PAYMENT_LIMIT_EXCEEDED', retryAfterSeconds: 130 })
        .message
    ).toContain('Please wait 3 minutes');
    expect(describeBillingError({ status: 429 }).message).toContain('a few minutes');
  });
});
