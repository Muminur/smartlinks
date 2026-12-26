import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { DomainFilters, AddDomainData } from '@/lib/api/domains';
import * as domainsApi from '@/lib/api/domains';
import { billingKeys } from '@/lib/api/billing';
import { errorWithWait } from '@/lib/utils/format-wait';
import { linksKeys } from './useLinks';

/**
 * Query keys for domains
 */
export const domainsKeys = {
  all: ['domains'] as const,
  lists: () => [...domainsKeys.all, 'list'] as const,
  list: (filters: DomainFilters & { page?: number; limit?: number }) =>
    [...domainsKeys.lists(), filters] as const,
  details: () => [...domainsKeys.all, 'detail'] as const,
  detail: (id: string) => [...domainsKeys.details(), id] as const,
  status: (id: string) => [...domainsKeys.all, 'status', id] as const,
  analytics: (id: string, params?: { startDate?: string; endDate?: string }) =>
    [...domainsKeys.all, 'analytics', id, params] as const,
  incomingTransfers: () => [...domainsKeys.all, 'incoming-transfers'] as const,
};

/**
 * Hook to fetch paginated domains with filters
 */
export function useDomains(
  filters?: DomainFilters & { page?: number; limit?: number },
  { enabled = true }: { enabled?: boolean } = {}
) {
  return useQuery({
    queryKey: domainsKeys.list(filters || {}),
    queryFn: () => domainsApi.getDomains(filters),
    staleTime: 30000, // 30 seconds
    enabled,
  });
}

/**
 * Hook to fetch a single domain by ID
 */
export function useDomain(id: string) {
  return useQuery({
    queryKey: domainsKeys.detail(id),
    queryFn: () => domainsApi.getDomainById(id),
    enabled: !!id,
    staleTime: 60000, // 1 minute
  });
}

/**
 * Hook to fetch domain verification status
 */
export function useDomainStatus(id: string) {
  return useQuery({
    queryKey: domainsKeys.status(id),
    queryFn: () => domainsApi.getDomainStatus(id),
    enabled: !!id,
    staleTime: 10000, // 10 seconds
    refetchInterval: false, // Don't auto-refetch to avoid rate limiting
  });
}

/**
 * Hook to add a new domain. A refusal is left to the caller, which shows it in
 * the dialog the request was made from.
 */
export function useAddDomain() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: AddDomainData) => domainsApi.addDomain(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: domainsKeys.lists() });
      queryClient.invalidateQueries({ queryKey: billingKeys.usage });
      toast.success('Domain added successfully');
    },
  });
}

/**
 * Hook to delete a domain
 */
export function useDeleteDomain() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => domainsApi.deleteDomain(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: domainsKeys.lists() });
      toast.success('Domain deleted successfully');
    },
    onError: (error: Error) => {
      toast.error(error.message || 'Failed to delete domain');
    },
  });
}

/**
 * Hook to verify a domain. A failed check is an error whose message says what
 * to fix; the caller shows it next to the instructions.
 */
export function useVerifyDomain() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => domainsApi.verifyDomain(id),
    onSuccess: (data, id) => {
      queryClient.invalidateQueries({ queryKey: domainsKeys.lists() });
      queryClient.invalidateQueries({ queryKey: domainsKeys.detail(id) });
      queryClient.invalidateQueries({ queryKey: domainsKeys.status(id) });

      if (data.verified) {
        toast.success('Domain verified successfully!');
      } else {
        toast.info(data.message || 'Verification in progress');
      }
    },
  });
}

/**
 * Hook to check the certificate that answers for a domain. The result is the
 * mutation's data; the list is refreshed because the server stores what it found.
 */
export function useCheckCertificate() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => domainsApi.checkCertificate(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: domainsKeys.lists() });
    },
  });
}

/**
 * Hook to offer a domain to another account. Refusals are shown by the caller,
 * in its dialog.
 */
export function useOfferTransfer() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, email }: { id: string; email: string }) =>
      domainsApi.offerTransfer(id, email),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: domainsKeys.lists() });
    },
  });
}

/**
 * Hook to withdraw a transfer offer
 */
export function useCancelTransferOffer() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => domainsApi.cancelTransferOffer(id),
    onSuccess: () => {
      toast.success('Transfer offer cancelled');
    },
    onError: (error: Error) => {
      toast.error(errorWithWait(error, 'Failed to cancel the transfer offer'));
    },
    // Also after a failure: the offer may have been answered or have run out meanwhile
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: domainsKeys.lists() });
    },
  });
}

/**
 * Hook to fetch the transfer offers made to the caller
 */
export function useIncomingTransfers() {
  return useQuery({
    queryKey: domainsKeys.incomingTransfers(),
    queryFn: () => domainsApi.getIncomingTransfers(),
    staleTime: 30000, // 30 seconds
  });
}

/**
 * Hook to accept a transfer offer. The domain arrives with its links, which
 * count towards the plan. Refusals are shown by the caller, next to the offer.
 */
export function useAcceptTransfer() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (domainId: string) => domainsApi.acceptTransfer(domainId),
    onSuccess: ({ domain, movedLinks }) => {
      queryClient.invalidateQueries({ queryKey: linksKeys.all });
      queryClient.invalidateQueries({ queryKey: billingKeys.usage });
      toast.success(
        `${domain.domain} is now yours, with ${movedLinks} link${movedLinks === 1 ? '' : 's'}.`
      );
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: domainsKeys.all });
    },
  });
}

/**
 * Hook to decline a transfer offer
 */
export function useDeclineTransfer() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (domainId: string) => domainsApi.declineTransfer(domainId),
    onSuccess: () => {
      toast.success('Transfer offer declined');
    },
    onError: (error: Error) => {
      toast.error(errorWithWait(error, 'Failed to decline the transfer offer'));
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: domainsKeys.incomingTransfers() });
    },
  });
}

/**
 * Hook to fetch domain analytics
 */
export function useDomainAnalytics(
  id: string,
  params?: {
    startDate?: string;
    endDate?: string;
  }
) {
  return useQuery({
    queryKey: domainsKeys.analytics(id, params),
    queryFn: () => domainsApi.getDomainAnalytics(id, params),
    enabled: !!id,
    staleTime: 60000, // 1 minute
  });
}
