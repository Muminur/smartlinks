import type { ReactElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { useAuthStore } from '@/stores/auth-store';
import type { AdminLink, AdminUser } from '@/types/admin';
import type { User } from '@/types';

export const OWN_ID = 'a'.repeat(24);

export function signIn(role: User['role']) {
  useAuthStore.getState().setUser({
    id: OWN_ID,
    email: 'me@example.com',
    name: 'Me Myself',
    role,
    plan: { type: 'free', startDate: '', endDate: null, autoRenew: false },
    createdAt: '',
    updatedAt: '',
  });
}

export function withQueryClient(ui: ReactElement) {
  // Same mutation default as the app, so that tests notice a repeated request
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: 1, retryDelay: 0 } },
  });
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>;
}

export const renderPage = (ui: ReactElement) => render(withQueryClient(ui));

export const ok = <T,>(data?: T) => ({ data: { success: true, data } });

export const page = <T,>(
  data: T[],
  totalItems = data.length,
  currentPage = 1,
  limit = 20
) =>
  ok({
    data,
    pagination: {
      currentPage,
      totalPages: Math.ceil(totalItems / limit),
      totalItems,
      itemsPerPage: limit,
      hasNextPage: currentPage * limit < totalItems,
      hasPreviousPage: currentPage > 1,
    },
  });

export const makeUser = (fields: Partial<AdminUser> = {}): AdminUser => ({
  _id: 'b'.repeat(24),
  email: 'bob@example.com',
  name: 'Bob',
  role: 'user',
  plan: { type: 'free', autoRenew: false },
  quota: {
    linksCreated: 3,
    linksLimit: 50,
    clicksTracked: 0,
    clicksLimit: 1000,
    domainsUsed: 0,
    domainsLimit: 0,
  },
  emailVerified: true,
  isBanned: false,
  lastLogin: null,
  createdAt: '2026-01-15T12:00:00.000Z',
  ...fields,
});

export const makeLink = (fields: Partial<AdminLink> = {}): AdminLink => ({
  _id: 'c'.repeat(24),
  slug: 'promo',
  originalUrl: 'https://example.com/page',
  shortUrl: 'http://localhost/promo',
  userId: { _id: 'b'.repeat(24), name: 'Bob', email: 'bob@example.com' },
  clicks: 1234,
  isActive: true,
  moderation: { isFlagged: false },
  createdAt: '2026-01-15T12:00:00.000Z',
  ...fields,
});
