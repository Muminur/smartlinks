'use client';

import { useCallback, useMemo } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { toast } from '@/hooks/use-toast';
import type { ApiError } from '@/lib/axios';
import { MAX_PAGE, MAX_SEARCH_LENGTH } from '@/types/admin';

// ==================== Queries ====================

/** First element of every admin query key */
export const ADMIN_KEY = 'admin';

type AdminResource =
  | 'me'
  | 'stats'
  | 'users'
  | 'user'
  | 'links'
  | 'analytics'
  | 'revenue'
  | 'payments'
  | 'tickets'
  | 'ticket'
  | 'health'
  | 'audit-logs'
  | 'config'
  | 'backups';

/** Retries a query unless the API answered: asking again would change nothing */
export const retryIfUnanswered = (failures: number, error: ApiError): boolean =>
  failures < 2 && (error.status === undefined || error.status >= 500);

export function useAdminQuery<T>(
  key: [AdminResource, ...unknown[]],
  queryFn: (signal: AbortSignal) => Promise<T>,
  options: {
    keepPrevious?: boolean;
    refetchInterval?: number;
    enabled?: boolean;
    retry?: false;
  } = {}
) {
  return useQuery<T, ApiError>({
    queryKey: [ADMIN_KEY, ...key],
    queryFn: ({ signal }) => queryFn(signal),
    staleTime: 15_000,
    retry: options.retry ?? retryIfUnanswered,
    placeholderData: options.keepPrevious ? keepPreviousData : undefined,
    refetchInterval: options.refetchInterval,
    enabled: options.enabled,
  });
}

/**
 * A mutation of the admin API. It is never retried automatically: a request that
 * seems to have failed may have been carried out.
 */
export function useAdminMutation<TArgs = void, TResult = void>(options: {
  mutationFn: (args: TArgs) => Promise<TResult>;
  /** What the action changes; 'all' for everything */
  affects: AdminResource[] | 'all';
  /** Text of the success message; null shows none */
  success: (result: TResult, args: TArgs) => string | null;
}) {
  const queryClient = useQueryClient();
  const { mutationFn, affects, success } = options;

  return useMutation<TResult, ApiError, TArgs>({
    mutationFn,
    retry: false,
    onSuccess: (result, args) => {
      const title = success(result, args);
      if (title) toast({ title });
    },
    // Also after errors: "already banned" or a timeout means the page is outdated
    onSettled: () => {
      const keys =
        affects === 'all'
          ? [[ADMIN_KEY]]
          : affects.map(key => [ADMIN_KEY, key]);
      keys.forEach(
        queryKey => void queryClient.invalidateQueries({ queryKey })
      );
    },
  });
}

// ==================== List state in the URL ====================

export const PAGE_SIZES = [10, 20, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 20;

type FilterSpec = readonly string[] | ((value: string) => boolean);
type FilterValue<S> = S extends readonly (infer V extends string)[]
  ? V | ''
  : string;
type FilterValues<S> = { [K in keyof S]: FilterValue<S[K]> };

export const isText =
  (maxLength: number = MAX_SEARCH_LENGTH) =>
  (value: string): boolean =>
    value.length <= maxLength;

export const isObjectId = (value: string): boolean =>
  /^[a-f\d]{24}$/i.test(value);

/** A real calendar date, YYYY-MM-DD */
export function isDate(value: string): boolean {
  if (!/^[2-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

const parsePage = (value: string | null): number => {
  const page = Number(value);
  return Number.isInteger(page) && page >= 1 && page <= MAX_PAGE ? page : 1;
};

/**
 * Page, page size and filters of a list, kept in the URL so that reload, back and
 * sharing work. Values the API would reject are ignored.
 *
 * @param spec Allowed values or a check for each filter; must be a constant
 */
export function useListParams<const S extends Record<string, FilterSpec>>(
  spec: S
) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryString = searchParams.toString();

  const filters = useMemo(() => {
    const params = new URLSearchParams(queryString);
    return Object.fromEntries(
      Object.entries(spec).map(([name, allowed]) => {
        const value = params.get(name)?.trim() ?? '';
        const valid =
          typeof allowed === 'function'
            ? allowed(value)
            : allowed.includes(value);
        return [name, value && valid ? value : ''];
      })
    ) as FilterValues<S>;
  }, [queryString, spec]);

  const update = useCallback(
    (changes: Record<string, string | undefined>, mode: 'push' | 'replace') => {
      const params = new URLSearchParams(queryString);
      Object.entries(changes).forEach(([name, value]) => {
        if (value) params.set(name, value);
        else params.delete(name);
      });
      const query = params.toString();
      router[mode](query ? `${pathname}?${query}` : pathname, {
        scroll: false,
      });
    },
    [pathname, queryString, router]
  );

  /** Changes filters and goes back to the first page */
  const setFilters = useCallback(
    (changes: Partial<FilterValues<S>>, mode: 'push' | 'replace' = 'push') =>
      update({ ...(changes as Record<string, string>), page: undefined }, mode),
    [update]
  );
  const clearFilters = useCallback(
    () => router.push(pathname, { scroll: false }),
    [pathname, router]
  );
  const setPage = useCallback(
    (page: number) =>
      update({ page: page > 1 ? String(page) : undefined }, 'push'),
    [update]
  );
  const setLimit = useCallback(
    (limit: number) =>
      update({ limit: String(limit), page: undefined }, 'push'),
    [update]
  );

  const requestedLimit = Number(searchParams.get('limit'));
  return {
    page: parsePage(searchParams.get('page')),
    limit:
      PAGE_SIZES.find(size => size === requestedLimit) ?? DEFAULT_PAGE_SIZE,
    filters,
    hasFilters: Object.values(filters).some(Boolean),
    setFilters,
    clearFilters,
    setPage,
    setLimit,
  };
}

export type ListParams = Pick<
  ReturnType<typeof useListParams>,
  'page' | 'limit' | 'hasFilters' | 'clearFilters' | 'setPage' | 'setLimit'
>;
