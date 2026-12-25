import dns from 'dns';
import http from 'http';
import https from 'https';
import net from 'net';
import type { Duplex } from 'stream';
import type { AxiosRequestConfig } from 'axios';
import { ValidationError } from './errorHandler';

/**
 * Guard for outbound requests to user-supplied URLs (SSRF protection).
 *
 * Policy:
 * - http: and https: only, no credentials in the URL.
 * - Any port. Webhook receivers commonly use custom ports; what keeps internal
 *   services out of reach is the address check, not the port.
 * - Every address the host resolves to must be public. The check runs inside
 *   the connection's own DNS lookup, so the address validated is the address
 *   connected to and a second DNS answer (rebinding) is never consulted.
 * - Redirects are off unless requested; each hop goes through the same checks.
 * - Proxy environment variables are ignored: a proxy would resolve the host
 *   itself, out of reach of the address check.
 *
 * Usage: call assertSafeUrl(url), then spread safeRequestConfig(...) into the
 * axios config. ALLOW_PRIVATE_WEBHOOK_TARGETS=true lifts the address check for
 * local development and tests; it has no effect when NODE_ENV=production.
 */

const CONNECT_TIMEOUT_MS = 5000;
const WRITE_TIME_DNS_TIMEOUT_MS = 3000;

export class UnsafeUrlError extends ValidationError {
  constructor(
    message: string,
    readonly reason: 'INVALID_URL' | 'BLOCKED_ADDRESS' = 'INVALID_URL'
  ) {
    super(message);
  }
}

class ContentTypeError extends Error {}

const blockedIPv4 = new net.BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], // "this network", unspecified
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['168.63.129.16', 32], // Azure platform services (public range, internal host)
  ['169.254.0.0', 16], // link-local, cloud metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
] as const) {
  blockedIPv4.addSubnet(network, prefix, 'ipv4');
}

/** Expand an IPv6 address into its eight 16-bit groups, or null if unparsable */
function parseIPv6(address: string): number[] | null {
  let normalized: string;
  try {
    // The URL parser turns every spelling, dotted quads included, into hex groups
    normalized = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const [head, tail] = normalized.split('::').map((part) => (part ? part.split(':') : []));
  const zeros = tail ? new Array<string>(8 - head.length - tail.length).fill('0') : [];
  return [...head, ...zeros, ...(tail || [])].map((group) => parseInt(group, 16));
}

/**
 * Whether an IP address is on the public internet. Anything unrecognised is not.
 */
export function isPublicAddress(address: string): boolean {
  if (net.isIPv4(address)) {
    return !blockedIPv4.check(address, 'ipv4');
  }

  const groups = net.isIPv6(address) ? parseIPv6(address) : null;
  if (!groups) {
    return false;
  }

  const isPublicEmbedded = (high: number, low: number): boolean =>
    isPublicAddress([high >> 8, high & 0xff, low >> 8, low & 0xff].join('.'));
  const startsWith = (...prefix: number[]): boolean => prefix.every((group, i) => groups[i] === group);

  // Forms that carry an IPv4 destination are as public as that destination
  if (startsWith(0, 0, 0, 0, 0, 0xffff) || startsWith(0x64, 0xff9b, 0, 0, 0, 0)) {
    return isPublicEmbedded(groups[6], groups[7]); // IPv4-mapped, NAT64
  }
  if (startsWith(0x2002)) {
    return isPublicEmbedded(groups[1], groups[2]); // 6to4
  }

  // Only 2000::/3 is global unicast. That leaves out ::, ::1, IPv4-compatible,
  // local-use NAT64, fc00::/7, fe80::/10 and ff00::/8.
  if ((groups[0] & 0xe000) !== 0x2000) {
    return false;
  }
  return !(
    (groups[0] === 0x2001 && groups[1] < 0x200) || // protocol assignments, Teredo
    startsWith(0x2001, 0xdb8) || // documentation
    (groups[0] === 0x3fff && groups[1] < 0x1000) // documentation
  );
}

function privateTargetsAllowed(): boolean {
  return process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS === 'true' && process.env.NODE_ENV !== 'production';
}

function assertAllowedAddress(address: string): void {
  if (!isPublicAddress(address) && !privateTargetsAllowed()) {
    throw new UnsafeUrlError('URL points to a non-public address', 'BLOCKED_ADDRESS');
  }
}

/**
 * Check everything about a URL that can be checked without DNS.
 * Throws UnsafeUrlError. Numeric host spellings (2130706433, 0x7f.1, 127.1)
 * need no special care: the URL parser has already turned them into dotted quads.
 */
export function assertSafeUrl(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UnsafeUrlError('Invalid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UnsafeUrlError('URL must use HTTP or HTTPS');
  }
  if (parsed.username || parsed.password) {
    throw new UnsafeUrlError('URL must not contain credentials');
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    assertAllowedAddress(host);
  } else if (/(^|\.)localhost\.?$/.test(host)) {
    assertAllowedAddress('127.0.0.1');
  }
  return parsed;
}

/** dns.lookup that fails if any of the addresses found is not allowed */
export const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      callback(error, []);
      return;
    }
    try {
      addresses.forEach(({ address }) => assertAllowedAddress(address));
    } catch (unsafe) {
      callback(unsafe as NodeJS.ErrnoException, []);
      return;
    }
    if (options.all) {
      callback(null, addresses);
    } else {
      callback(null, addresses[0].address, addresses[0].family);
    }
  });
};

/**
 * Early check for when a URL is stored, so the user gets an immediate error.
 * A host that does not resolve (yet) is accepted: the check that protects is the
 * one made for each request.
 */
export async function assertSafeUrlResolved(url: string): Promise<void> {
  const host = assertSafeUrl(url).hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    return;
  }

  let timer: NodeJS.Timeout | undefined;
  const lookup = new Promise<void>((resolve, reject) => {
    guardedLookup(host, { all: true }, (error) => {
      if (error instanceof UnsafeUrlError) reject(error);
      else resolve();
    });
  });
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, WRITE_TIME_DNS_TIMEOUT_MS);
    timer.unref();
  });
  try {
    await Promise.race([lookup, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

type ConnectionCallback = (error: Error | null, stream: Duplex) => void;

/**
 * Open a connection through the guard. Node skips the lookup for literal IPs,
 * so those are checked here.
 */
function guardedConnect<T extends http.ClientRequestArgs>(
  options: T,
  callback: ConnectionCallback | undefined,
  readyEvent: 'connect' | 'secureConnect',
  connect: (options: T) => Duplex | null | undefined
): Duplex | null | undefined {
  const host = String(options.host).replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    try {
      assertAllowedAddress(host);
    } catch (error) {
      process.nextTick(() => (callback as ((error: unknown) => void) | undefined)?.(error));
      return undefined;
    }
  }

  const socket = connect({ ...options, lookup: guardedLookup });
  if (socket) {
    const timer = setTimeout(() => {
      socket.destroy(Object.assign(new Error('Connection timed out'), { code: 'ETIMEDOUT' }));
    }, CONNECT_TIMEOUT_MS);
    const stop = (): void => clearTimeout(timer);
    socket.once(readyEvent, stop);
    socket.once('close', stop);
  }
  return socket;
}

class SafeHttpAgent extends http.Agent {
  createConnection(options: http.ClientRequestArgs, callback?: ConnectionCallback): Duplex | null | undefined {
    return guardedConnect(options, callback, 'connect', (safe) => super.createConnection(safe));
  }
}

class SafeHttpsAgent extends https.Agent {
  createConnection(options: https.RequestOptions, callback?: ConnectionCallback): Duplex | null | undefined {
    return guardedConnect(options, callback, 'secureConnect', (safe) => super.createConnection(safe));
  }
}

const httpAgent = new SafeHttpAgent({ keepAlive: false });
const httpsAgent = new SafeHttpsAgent({ keepAlive: false });

export interface SafeRequestLimits {
  /** Limit for the whole exchange: DNS, redirects and reading the body */
  totalTimeoutMs: number;
  /** Limit on the decompressed body, enforced while it is being read */
  maxResponseBytes: number;
  /** Redirects to follow; none by default */
  maxRedirects?: number;
}

/**
 * Axios settings that route a request through the guard. Build a new one for
 * each request (the total timeout starts now) and spread it last.
 */
export function safeRequestConfig(limits: SafeRequestLimits): AxiosRequestConfig {
  return {
    httpAgent,
    httpsAgent,
    proxy: false,
    maxRedirects: limits.maxRedirects ?? 0,
    beforeRedirect: (options: { href?: string }) => {
      assertSafeUrl(String(options.href));
    },
    maxContentLength: limits.maxResponseBytes,
    responseType: 'text',
    signal: AbortSignal.timeout(limits.totalTimeoutMs),
  };
}

/** Throw unless a response may be parsed as a web page; a missing type is accepted */
export function assertHtmlResponse(headers: unknown): void {
  const type = (headers as Record<string, unknown> | undefined)?.['content-type'];
  if (type && !/^\s*(text\/html|application\/xhtml\+xml)\s*(;|$)/i.test(String(type))) {
    throw new ContentTypeError('Response is not an HTML page');
  }
}

/** The part of a URL that may be logged: scheme and host, never path or query */
export function urlForLog(url: string): string {
  try {
    const { protocol, host } = new URL(url);
    return host ? `${protocol}//${host}` : 'invalid-url';
  } catch {
    return 'invalid-url';
  }
}

/**
 * Stable code for why a request failed. Log this instead of the error, which
 * holds the URL, the request headers and parts of the response.
 */
export function failureReason(error: unknown): string {
  for (let cause = error; cause; cause = (cause as { cause?: unknown }).cause) {
    if (cause instanceof UnsafeUrlError) return cause.reason;
    if (cause instanceof ContentTypeError) return 'BAD_CONTENT_TYPE';
  }

  const { code, message, response } = (error ?? {}) as {
    code?: unknown;
    message?: unknown;
    response?: { status?: unknown };
  };
  if (/^maxContentLength size/.test(String(message))) return 'TOO_LARGE';
  if (code === 'ECONNABORTED' || code === 'ERR_CANCELED' || code === 'ETIMEDOUT') return 'TIMEOUT';
  if (typeof response?.status === 'number') return `HTTP_${response.status}`;
  return typeof code === 'string' && /^\w+$/.test(code) ? code : 'REQUEST_FAILED';
}
