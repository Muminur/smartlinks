import { createElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  Link,
  CreateLinkData,
  UpdateLinkData,
  LinkFilters,
  PaginatedResponse,
  BatchResult,
} from '@/types';
import * as linksApi from '@/lib/api/links';
import { importLinks, summariseImport } from '@/lib/import-links';
import { exportNotice } from '@/lib/download';
import { errorWithWait } from '@/lib/utils/format-wait';
import { isPlanRefusal } from '@/lib/plan-refusal';
import { shortUrlOf } from '@/lib/link-url';
import { copyToClipboard } from '@/lib/utils';
import { PlansLink } from '@/components/billing/PlanRefusalNotice';

/** The API client rejects with a plain { message, code, status } object */
const errorMessage = (error: unknown, fallback: string) =>
  (error as { message?: string })?.message || fallback;

/**
 * For the notice of a refusal by the plan: it leads to the plans, and stays
 * until it is closed so that there is time to follow it.
 */
const withPlansLink = (isRefusedByPlan: boolean) =>
  isRefusedByPlan ? { action: createElement(PlansLink), duration: Infinity } : undefined;

/** Reports a failed request with the server's message */
function reportError(error: unknown, fallback: string) {
  toast.error(errorMessage(error, fallback), withPlansLink(isPlanRefusal(error)));
}

interface RefusalOptions {
  /**
   * The caller shows a refusal by the plan next to its form (see
   * PlanRefusalNotice), so the hook does not report it a second time.
   */
  showsPlanRefusal?: boolean;
}

/** Reports a batch result, naming the reasons when only some links succeeded */
function reportBatch(result: BatchResult, done: string) {
  if (result.failed === 0) {
    toast.success(`${done} ${result.succeeded} link(s)`);
    return;
  }
  const errors = result.results.flatMap((item) => item.error ?? []);
  const reasons = new Set(errors.map((error) => error.message));
  toast.warning(`${done} ${result.succeeded} of ${result.total} link(s). ${result.failed} failed.`, {
    description: [...reasons].slice(0, 3).join('\n'),
    ...withPlansLink(errors.some(isPlanRefusal)),
  });
}

/**
 * Query keys for links
 */
export const linksKeys = {
  all: ['links'] as const,
  lists: () => [...linksKeys.all, 'list'] as const,
  list: (filters: LinkFilters & { page?: number; limit?: number }) =>
    [...linksKeys.lists(), filters] as const,
  details: () => [...linksKeys.all, 'detail'] as const,
  detail: (id: string) => [...linksKeys.details(), id] as const,
  tags: () => [...linksKeys.all, 'tags'] as const,
};

/**
 * Hook to fetch paginated links with filters
 */
export function useLinks(
  filters?: LinkFilters & { page?: number; limit?: number }
) {
  return useQuery({
    queryKey: linksKeys.list(filters || {}),
    queryFn: () => linksApi.getLinks(filters),
    staleTime: 30000, // 30 seconds
    meta: {
      errorMessage: 'Failed to load links',
    },
  });
}

/**
 * Hook to fetch a single link by ID
 */
export function useLink(id: string) {
  return useQuery({
    queryKey: linksKeys.detail(id),
    queryFn: () => linksApi.getLinkById(id),
    enabled: !!id,
    staleTime: 60000, // 1 minute
  });
}

/**
 * Hook to fetch all unique tags
 */
export function useTags() {
  return useQuery({
    queryKey: linksKeys.tags(),
    queryFn: () => linksApi.getAllTags(),
    staleTime: 300000, // 5 minutes
  });
}

/**
 * Hook to create a new link
 */
export function useCreateLink({ showsPlanRefusal = false }: RefusalOptions = {}) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: CreateLinkData) => linksApi.createLink(data),
    onSuccess: ({ link, duplicate }) => {
      // Invalidate and refetch links
      queryClient.invalidateQueries({ queryKey: linksKeys.lists() });

      if (duplicate) {
        const address = shortUrlOf(link);
        toast.info('You already have a link to this address', {
          description: address,
          duration: 10000,
          action: { label: 'Copy', onClick: () => void copyToClipboard(address) },
        });
        return;
      }

      // Optimistically add the new link to the cache
      queryClient.setQueryData<PaginatedResponse<Link>>(
        linksKeys.list({ page: 1, limit: 10 }),
        (old) => {
          if (!old) return old;
          return {
            ...old,
            data: [link, ...old.data],
            total: old.total + 1,
          };
        }
      );

      toast.success('Link created successfully!');
    },
    onError: (error: unknown) => {
      if (showsPlanRefusal && isPlanRefusal(error)) return;
      reportError(error, 'Failed to create link');
    },
  });
}

/**
 * Hook to update a link
 */
export function useUpdateLink({ showsPlanRefusal = false }: RefusalOptions = {}) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdateLinkData }) =>
      linksApi.updateLink(id, data),
    onSuccess: (updatedLink) => {
      // Invalidate lists
      queryClient.invalidateQueries({ queryKey: linksKeys.lists() });

      // Update the specific link in cache
      queryClient.setQueryData(linksKeys.detail(updatedLink._id), updatedLink);

      toast.success('Link updated successfully!');
    },
    onError: (error: unknown) => {
      if (showsPlanRefusal && isPlanRefusal(error)) return;
      reportError(error, 'Failed to update link');
    },
  });
}

/**
 * Hook to delete a link
 */
export function useDeleteLink() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => linksApi.deleteLink(id),
    onSuccess: (_, deletedId) => {
      // Invalidate lists
      queryClient.invalidateQueries({ queryKey: linksKeys.lists() });
      queryClient.invalidateQueries({ queryKey: ['recent-links'] });

      // Remove from cache
      queryClient.removeQueries({ queryKey: linksKeys.detail(deletedId) });

      toast.success('Link deleted successfully!');
    },
    onError: (error: unknown) => {
      toast.error(errorMessage(error, 'Failed to delete link'));
    },
  });
}

/**
 * Hook to bulk delete links
 */
export function useBulkDeleteLinks() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (linkIds: string[]) => linksApi.bulkDeleteLinks(linkIds),
    onSuccess: (_, deletedIds) => {
      // Invalidate lists
      queryClient.invalidateQueries({ queryKey: linksKeys.lists() });

      // Remove each link from cache
      deletedIds.forEach((id) => {
        queryClient.removeQueries({ queryKey: linksKeys.detail(id) });
      });

      toast.success(`${deletedIds.length} link(s) deleted successfully!`);
    },
    onError: (error: unknown) => {
      toast.error(errorMessage(error, 'Failed to delete links'));
    },
  });
}

/**
 * Hook to toggle link status (active/inactive)
 */
export function useToggleLinkStatus() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id }: { id: string; isActive?: boolean }) =>
      linksApi.toggleLinkStatus(id),
    onSuccess: (updatedLink) => {
      // Invalidate lists
      queryClient.invalidateQueries({ queryKey: linksKeys.lists() });

      // Update the specific link in cache
      queryClient.setQueryData(linksKeys.detail(updatedLink._id), updatedLink);

      toast.success(
        `Link ${updatedLink.isActive ? 'activated' : 'deactivated'} successfully!`
      );
    },
    onError: (error: unknown) => {
      reportError(error, 'Failed to update link status');
    },
  });
}

/**
 * Hook to check slug availability
 */
export function useCheckSlugAvailability() {
  return useMutation({
    mutationFn: (slug: string) => linksApi.checkSlugAvailability(slug),
    onError: () => {
      // Silently handle slug check errors - non-critical feature
    },
  });
}

/**
 * Hook to get link preview metadata
 */
export function useGetLinkPreview() {
  return useMutation({
    mutationFn: (url: string) => linksApi.getLinkPreview(url),
    onError: (error: unknown) => {
      toast.error(errorMessage(error, 'Failed to fetch link preview'));
    },
  });
}

/**
 * Hook to generate QR code
 */
export function useGenerateQRCode() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (linkId: string) => linksApi.generateQRCode(linkId),
    onSuccess: (data, linkId) => {
      // Update the link in cache with QR code
      queryClient.setQueryData<Link>(linksKeys.detail(linkId), (old) => {
        if (!old) return old;
        return { ...old, qrCode: data.qrCode };
      });

      toast.success('QR code generated successfully!');
    },
    onError: (error: unknown) => {
      toast.error(errorMessage(error, 'Failed to generate QR code'));
    },
  });
}

/**
 * Hook to export links
 */
export function useExportLinks() {
  return useMutation({
    mutationFn: ({
      format,
      params,
    }: {
      format: 'csv' | 'json';
      params?: { fields?: string[]; linkIds?: string[] };
    }) => linksApi.exportLinks(format, params),
    onSuccess: (result) => {
      const notice = exportNotice(result, 'links');
      if (notice.complete) toast.success(notice.message);
      else toast.warning(notice.message, { duration: Infinity });
    },
    onError: (error: unknown) => {
      toast.error(errorWithWait(error, 'Failed to export links'));
    },
  });
}

/**
 * Hook to import links from CSV
 */
export function useImportLinks() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ file, onProgress }: { file: File; onProgress?: (message: string) => void }) =>
      importLinks(file, { onProgress }),
    onSuccess: (report) => {
      queryClient.invalidateQueries({ queryKey: linksKeys.lists() });

      const summary = summariseImport(report);
      if (report.failed > 0 || report.notSent > 0) toast.warning(summary);
      else toast.success(summary);
    },
    onError: (error: unknown) => {
      toast.error(errorMessage(error, 'Failed to import links'));
    },
  });
}

/**
 * Hook to add tags to multiple links
 */
export function useBulkAddTags() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ linkIds, tags }: { linkIds: string[]; tags: string[] }) =>
      linksApi.bulkAddTags(linkIds, tags),
    onSuccess: (result) => {
      // Invalidate lists and tags
      queryClient.invalidateQueries({ queryKey: linksKeys.all });
      reportBatch(result, 'Added tags to');
    },
    onError: (error: unknown) => {
      toast.error(errorMessage(error, 'Failed to add tags'));
    },
  });
}

/**
 * Hook to activate or deactivate multiple links
 */
export function useBulkSetStatus() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ linkIds, isActive }: { linkIds: string[]; isActive: boolean }) =>
      linksApi.bulkSetStatus(linkIds, isActive),
    onSuccess: (result, { isActive }) => {
      queryClient.invalidateQueries({ queryKey: linksKeys.all });
      reportBatch(result, isActive ? 'Activated' : 'Deactivated');
    },
    onError: (error: unknown) => {
      reportError(error, 'Failed to update links');
    },
  });
}
