import { isIP } from 'net';
import Domain from '../models/domain.model';
import { logger } from '../utils/logger';

/**
 * Which hostnames are custom domains, for the redirect path.
 *
 * All verified, active domains are kept in memory and reloaded together. Hosts are only
 * ever looked up in that map, so made-up Host headers cost neither queries nor memory:
 * there is at most one query per CACHE_TTL_MS, and memory is bounded by the domains that
 * customers have proven to own.
 */

const CACHE_TTL_MS = 60_000;
/** How long to keep using the last known domains before asking a failing database again */
const RETRY_DELAY_MS = 5_000;
const QUERY_TIMEOUT_MS = 5_000;

/** Same shape as the Domain model accepts */
const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/;
const MAX_HOSTNAME_LENGTH = 253;

/** Older clients send, and older links store, this for "no custom domain" */
export const PLACEHOLDER_DOMAIN = 'short.link';

type OwnersByHost = ReadonlyMap<string, string>;

let owners: OwnersByHost | undefined;
let validUntil = 0;
let generation = 0;
let loading: Promise<OwnersByHost> | undefined;

/**
 * Forget what is known about custom domains. Call after a domain was verified, activated,
 * deactivated, deleted or transferred. Affects this process only; others notice within
 * CACHE_TTL_MS.
 */
export const invalidateDomainHostCache = (): void => {
  generation += 1;
  validUntil = 0;
  loading = undefined;
};

const loadOwners = async (): Promise<OwnersByHost> => {
  const startedIn = generation;
  let loaded: OwnersByHost;
  let ttl = CACHE_TTL_MS;
  try {
    const domains = await Domain.find({ isVerified: true, isActive: true })
      .select('domain userId')
      .maxTimeMS(QUERY_TIMEOUT_MS)
      .lean();
    loaded = new Map(domains.map(({ domain, userId }) => [domain, String(userId)]));
  } catch (error) {
    if (!owners) throw error;
    logger.error('Could not refresh the custom domains, using the last known ones:', error);
    loaded = owners;
    ttl = RETRY_DELAY_MS;
  }

  // A result that was read before an invalidation answers the waiting requests only
  if (startedIn === generation) {
    owners = loaded;
    validUntil = Date.now() + ttl;
  }
  return loaded;
};

const getOwners = async (): Promise<OwnersByHost> => {
  if (owners && Date.now() < validUntil) return owners;
  if (!loading) {
    const current = loadOwners().finally(() => {
      if (loading === current) loading = undefined;
    });
    loading = current;
  }
  return loading;
};

/** Hosts of the platform itself, which can never be a customer's domain */
const isPlatformHost = (hostname: string): boolean =>
  [process.env.SHORT_DOMAIN, process.env.BACKEND_URL].some(
    (value) =>
      value
        ?.trim()
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .split(/[:/]/)[0] === hostname
  );

/**
 * Whether a link may be served to a request for `requestHost` (Express' `req.hostname`).
 * A custom domain serves only the links its owner created under it. Every other host
 * (the platform's own, localhost, an IP, an internal name) serves all links.
 */
export const isLinkServedOnHost = async (
  requestHost: string | undefined,
  link: { domain?: string; userId?: unknown }
): Promise<boolean> => {
  // "example.com." is the same host as "example.com"
  const hostname = (requestHost ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (
    hostname.length > MAX_HOSTNAME_LENGTH ||
    !HOSTNAME.test(hostname) ||
    isIP(hostname) ||
    isPlatformHost(hostname)
  ) {
    return true;
  }

  const ownerId = (await getOwners()).get(hostname);
  if (ownerId === undefined) return true;
  const isPlatformLink = !link.domain || link.domain === PLACEHOLDER_DOMAIN;
  return !isPlatformLink && link.domain === hostname && String(link.userId) === ownerId;
};
