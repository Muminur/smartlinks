'use client';

import { useId, type ReactNode } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { SkeletonTable } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { ApiError } from '@/lib/axios';
import { cn } from '@/lib/utils';
import type { BackendPaginatedResponse } from '@/types';
import { MAX_PAGE } from '@/types/admin';
import { LoadError } from './feedback';
import { formatNumber } from './format';
import { PAGE_SIZES, type ListParams } from './hooks';
import { selectClass } from './ui';

export function Loading({ children }: { children: ReactNode }) {
  return (
    <div role="status">
      <span className="sr-only">Loading…</span>
      {children}
    </div>
  );
}

/** Loading, error and loaded state of a single (non-list) query */
export function QueryView<T>({
  query,
  skeleton = <SkeletonTable rows={4} />,
  children,
}: {
  query: UseQueryResult<T, ApiError>;
  skeleton?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  const { data, error } = query;
  // A temporary failure to refresh keeps the data on screen; a refusal does not
  const refused =
    error?.status !== undefined && error.status < 500 && error.status !== 429;
  if (error && (data === undefined || refused)) {
    return <LoadError error={error} onRetry={() => void query.refetch()} />;
  }
  if (data !== undefined) {
    return (
      <>
        {error && (
          <LoadError error={error} onRetry={() => void query.refetch()} />
        )}
        {children(data)}
      </>
    );
  }
  return <Loading>{skeleton}</Loading>;
}

export function DataTable({
  caption,
  columns,
  children,
}: {
  caption: string;
  /** Headings; `false` stands for a column that is left out */
  columns: ReactNode[];
  children: ReactNode;
}) {
  return (
    <Table>
      <caption className="sr-only">{caption}</caption>
      <TableHeader>
        <TableRow>
          {columns
            .filter(column => column !== false)
            .map((column, index) => (
              <TableHead key={index} scope="col" className="whitespace-nowrap">
                {column}
              </TableHead>
            ))}
        </TableRow>
      </TableHeader>
      <TableBody>{children}</TableBody>
    </Table>
  );
}

function Pager({
  pagination,
  params,
}: {
  pagination: BackendPaginatedResponse<unknown>['pagination'];
  params: ListParams;
}) {
  const id = useId();
  const { currentPage, totalPages, totalItems, itemsPerPage } = pagination;
  const lastPage = Math.min(totalPages, MAX_PAGE);
  const first = (currentPage - 1) * itemsPerPage + 1;

  return (
    <nav
      aria-label="Pagination"
      className="flex flex-wrap items-center justify-between gap-4 text-sm text-muted-foreground"
    >
      <p role="status">
        Showing {formatNumber(first)}–
        {formatNumber(Math.min(currentPage * itemsPerPage, totalItems))} of{' '}
        {formatNumber(totalItems)}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id}>Rows per page</label>
        <select
          id={id}
          value={params.limit}
          onChange={event => params.setLimit(Number(event.target.value))}
          className={cn(selectClass, 'h-8 w-20')}
        >
          {PAGE_SIZES.map(size => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </select>
        <Button
          variant="outline"
          size="sm"
          disabled={currentPage <= 1}
          onClick={() => params.setPage(currentPage - 1)}
        >
          <ChevronLeft aria-hidden="true" />
          Previous
        </Button>
        <span>
          Page {formatNumber(currentPage)} of {formatNumber(lastPage)}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={currentPage >= lastPage}
          onClick={() => params.setPage(currentPage + 1)}
        >
          Next
          <ChevronRight aria-hidden="true" />
        </Button>
      </div>
    </nav>
  );
}

/** A paginated list with its loading, error and empty states */
export function ListView<T>({
  query,
  params,
  noun,
  children,
}: {
  query: UseQueryResult<BackendPaginatedResponse<T>, ApiError>;
  params: ListParams;
  /** Plural, e.g. "users" */
  noun: string;
  children: (rows: T[]) => ReactNode;
}) {
  return (
    <QueryView query={query} skeleton={<SkeletonTable rows={8} />}>
      {({ data, pagination }) => {
        if (data.length === 0 && pagination.totalItems > 0) {
          return (
            <EmptyState
              title="Nothing on this page"
              description={`There are fewer pages of ${noun} than this one.`}
              action={{
                label: 'Go to the first page',
                onClick: () => params.setPage(1),
              }}
            />
          );
        }
        if (data.length === 0) {
          return (
            <EmptyState
              title={`No ${noun} found`}
              description={
                params.hasFilters
                  ? `No ${noun} match these filters.`
                  : `There are no ${noun} yet.`
              }
              action={
                params.hasFilters
                  ? { label: 'Clear filters', onClick: params.clearFilters }
                  : undefined
              }
            />
          );
        }
        return (
          <div
            aria-busy={query.isPlaceholderData}
            className={cn('space-y-4', query.isPlaceholderData && 'opacity-60')}
          >
            <div className="rounded-lg border border-border bg-card">
              {children(data)}
            </div>
            <Pager pagination={pagination} params={params} />
          </div>
        );
      }}
    </QueryView>
  );
}
