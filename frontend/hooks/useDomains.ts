import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { PaginatedResponse } from '@/types';
import type { Domain, DomainFilters, AddDomainData, UpdateDomainData } from '@/lib/api/domains';
import * as domainsApi from '@/lib/api/domains';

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
  sslInfo: (id: string) => [...domainsKeys.all, 'ssl-info', id] as const,
  sslExpiration: (id: string) => [...domainsKeys.all, 'ssl-expiration', id] as const,
};

/**
 * Hook to fetch paginated domains with filters
 */
export function useDomains(
  filters?: DomainFilters & { page?: number; limit?: number }
) {
  return useQuery({
    queryKey: domainsKeys.list(filters || {}),
    queryFn: () => domainsApi.getDomains(filters),
    staleTime: 30000, // 30 seconds
    retry: (failureCount, error) => {
      const err = error as { status?: number };
      if (err.status === 401 || err.status === 403) {
        return false;
      }
      return failureCount < 2;
    },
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
 * Hook to add a new domain
 */
export function useAddDomain() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: AddDomainData) => domainsApi.addDomain(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: domainsKeys.lists() });
      toast.success('Domain added successfully');
    },
    onError: (error: Error) => {
      toast.error(error.message || 'Failed to add domain');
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
 * Hook to verify a domain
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
    onError: (error: Error) => {
      toast.error(error.message || 'Failed to verify domain');
    },
  });
}

/**
 * Hook to set a domain as default
 */
export function useSetDefaultDomain() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => domainsApi.setDefaultDomain(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: domainsKeys.lists() });
      toast.success('Default domain updated');
    },
    onError: (error: Error) => {
      toast.error(error.message || 'Failed to set default domain');
    },
  });
}

/**
 * Hook to update domain settings
 */
export function useUpdateDomain() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdateDomainData }) =>
      domainsApi.updateDomain(id, data),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: domainsKeys.lists() });
      queryClient.invalidateQueries({ queryKey: domainsKeys.detail(variables.id) });
      toast.success('Domain updated successfully');
    },
    onError: (error: Error) => {
      toast.error(error.message || 'Failed to update domain');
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
    retry: (failureCount, error) => {
      const err = error as { status?: number };
      if (err.status === 401 || err.status === 403 || err.status === 404) {
        return false;
      }
      return failureCount < 2;
    },
  });
}

/**
 * Hook to fetch SSL certificate information
 */
export function useSSLInfo(id: string) {
  return useQuery({
    queryKey: domainsKeys.sslInfo(id),
    queryFn: () => domainsApi.getSSLInfo(id),
    enabled: !!id,
    staleTime: 300000, // 5 minutes
    retry: (failureCount, error) => {
      const err = error as { status?: number };
      if (err.status === 401 || err.status === 403 || err.status === 404) {
        return false;
      }
      return failureCount < 2;
    },
  });
}

/**
 * Hook to check SSL expiration
 */
export function useSSLExpiration(id: string) {
  return useQuery({
    queryKey: domainsKeys.sslExpiration(id),
    queryFn: () => domainsApi.getSSLExpiration(id),
    enabled: !!id,
    staleTime: 300000, // 5 minutes
    retry: (failureCount, error) => {
      const err = error as { status?: number };
      if (err.status === 401 || err.status === 403 || err.status === 404) {
        return false;
      }
      return failureCount < 2;
    },
  });
}
