/**
 * Shared setup for tests that drive the Domains page: the page with a query
 * client, and the API client answering from memory.
 */
import React from 'react';
import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import api from '@/lib/axios';
import DomainsPage from '@/app/dashboard/domains/page';

/** A verified domain as the server sends it */
export const apiDomain = (overrides: Record<string, unknown> = {}) => ({
  _id: 'd1',
  domain: 'go.example.com',
  isVerified: true,
  isActive: true,
  sslEnabled: false,
  verificationMethod: 'dns',
  verificationToken: 'tinyurl-verify=abc',
  verificationMetaTag: '<meta name="domain-verification" content="tinyurl-verify=abc">',
  pendingTransfer: null,
  dnsRecords: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...overrides,
});

export const incoming = (overrides: Record<string, unknown> = {}) => ({
  domainId: 'd9',
  domain: 'links.other.example',
  from: { name: 'Alice Owner', email: 'alice@example.com' },
  offeredAt: '2026-12-20T00:00:00.000Z',
  expiresAt: '2026-12-27T12:00:00.000Z',
  links: { total: 12, active: 8 },
  ...overrides,
});

export const refusal = (status: number, code: string, message: string) => ({ status, code, message });

const ok = (data: unknown, message?: string) => ({ data: { success: true, data, message } }) as never;

/**
 * Answers the page's reads: the caller's domains, and the offers made to them.
 * Other reads fail, so that a test notices a request it did not expect.
 */
export function serve({
  domains = [apiDomain()],
  transfers = { emailVerified: true, transfers: [] as unknown[] },
  get = {},
}: {
  domains?: unknown[];
  transfers?: { emailVerified: boolean; transfers: unknown[] };
  /** Further reads by path */
  get?: Record<string, unknown>;
} = {}) {
  return jest.spyOn(api, 'get').mockImplementation(((url: string) => {
    if (url === '/domains') {
      return Promise.resolve(
        ok({ data: domains, pagination: { page: 1, limit: 100, total: domains.length, pages: 1 } })
      );
    }
    if (url === '/domains/transfers/incoming') return Promise.resolve(ok(transfers));
    if (url in get) {
      const answer = get[url];
      return answer instanceof Error || (answer as { status?: number })?.status
        ? Promise.reject(answer)
        : Promise.resolve(ok(answer));
    }
    return Promise.reject({ status: 404, message: `Unexpected GET ${url}` });
  }) as never);
}

export { ok };

function Wrapper({ children }: { children: React.ReactNode }) {
  const [client] = React.useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

export function openPage() {
  render(<DomainsPage />, { wrapper: Wrapper });
  return userEvent.setup();
}

/** What Radix menus and dialogs need that jsdom lacks */
export function stubBrowser() {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = jest.fn();
  Element.prototype.hasPointerCapture = jest.fn().mockReturnValue(false);
  Element.prototype.releasePointerCapture = jest.fn();
}
