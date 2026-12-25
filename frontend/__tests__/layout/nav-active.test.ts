import { isNavItemActive } from '@/lib/nav';
import { ADMIN_NAVIGATION } from '@/components/admin/navigation';

const DASHBOARD = ['', '/links', '/analytics', '/domains', '/settings', '/billing', '/support']
  .map(path => `/dashboard${path}`)
  .concat('/admin');
const ADMIN = ADMIN_NAVIGATION.map(item => item.href);

describe('active sidebar item', () => {
  it.each([
    ['/dashboard', '/dashboard'],
    ['/dashboard/links', '/dashboard/links'],
    ['/dashboard/analytics', '/dashboard/analytics'],
    ['/dashboard/analytics/abc', '/dashboard/analytics'],
    ['/dashboard/domains/docs', '/dashboard/domains'],
    ['/dashboard/settings', '/dashboard/settings'],
    ['/dashboard/billing', '/dashboard/billing'],
    ['/dashboard/subscription', '/dashboard/billing'],
    ['/dashboard/support/abc', '/dashboard/support'],
  ])('on %s is only %s', (path, expected) => {
    expect(DASHBOARD.filter(href => isNavItemActive(path, href))).toEqual([expected]);
  });

  it.each([
    ['/admin', '/admin'],
    ['/admin/users', '/admin/users'],
    ['/admin/users/abc', '/admin/users'],
    ['/admin/audit-logs', '/admin/audit-logs'],
    ['/admin/tickets/abc', '/admin/tickets'],
    ['/admin/settings', '/admin/settings'],
  ])('in the console on %s is only %s', (path, expected) => {
    expect(ADMIN.filter(href => isNavItemActive(path, href))).toEqual([expected]);
  });

  it('does not match a mere prefix of the name', () => {
    expect(isNavItemActive('/dashboard/links-archive', '/dashboard/links')).toBe(false);
  });
});
