import { clicksPerVisitor } from '@/lib/utils/clicks-per-visitor';

describe('clicksPerVisitor', () => {
  it.each([
    [30, 12, '2.5'],
    [12, 12, '1.0'],
    [1000, 3, '333.3'],
    [7, 0, '—'],
    [0, 0, '—'],
  ])('%i clicks by %i visitors: %s', (clicks, visitors, expected) => {
    expect(clicksPerVisitor(clicks, visitors)).toBe(expected);
  });
});
