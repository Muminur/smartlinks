/** The two home pages: every other page of their area lies below them */
const EXACT_ONLY = ['/dashboard', '/admin'];

/** Pages that belong to a sidebar item without lying below its address */
const ALSO_UNDER: Record<string, string> = {
  '/dashboard/billing': '/dashboard/subscription',
};

const isWithin = (pathname: string, href: string): boolean =>
  pathname === href || pathname.startsWith(`${href}/`);

/** Whether a sidebar item stands for the page at `pathname` */
export function isNavItemActive(pathname: string, href: string): boolean {
  if (EXACT_ONLY.includes(href)) return pathname === href;
  const also = ALSO_UNDER[href];
  return isWithin(pathname, href) || (also !== undefined && isWithin(pathname, also));
}
