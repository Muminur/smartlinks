/**
 * How many times a visitor clicked on average: all clicks divided by the
 * visitors they came from, to one decimal. There is no figure without visitors.
 */
export function clicksPerVisitor(totalClicks: number, uniqueVisitors: number): string {
  return uniqueVisitors > 0 ? (totalClicks / uniqueVisitors).toFixed(1) : '—';
}
