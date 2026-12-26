import type { Link } from '@/types';

/** Where the service answers its own short links: the backend, which does the redirects */
export const SHORT_URL_BASE = process.env.NEXT_PUBLIC_SHORT_URL_BASE || 'http://localhost:5000';

/** Stored by older versions of the server for "no custom domain" */
const PLACEHOLDER_DOMAIN = 'short.link';

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
};

/** The custom domain a link was created under, if any */
export function customDomainOf(
  link: Pick<Link, 'domain'>,
  base: string = SHORT_URL_BASE
): string | undefined {
  const domain = link.domain?.trim().toLowerCase();
  if (!domain || domain === PLACEHOLDER_DOMAIN || domain === hostOf(base)) return undefined;
  return domain;
}

/**
 * The address to show, copy and share for a link: under its custom domain if it
 * was created on one (no other custom domain serves it), otherwise under the
 * service's own address.
 */
export function shortUrlOf(
  link: Pick<Link, 'slug' | 'domain' | 'shortUrl'>,
  base: string = SHORT_URL_BASE
): string {
  const domain = customDomainOf(link, base);
  if (!domain) return `${base}/${link.slug}`;
  // The server stored the address with the scheme it serves the domain with
  return link.shortUrl && hostOf(link.shortUrl) === domain
    ? link.shortUrl
    : `https://${domain}/${link.slug}`;
}
