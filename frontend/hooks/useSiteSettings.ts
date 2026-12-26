'use client';

import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getPublicSettings } from '@/lib/api/settings';
import {
  REFUSAL_TRUST_MS,
  useIsInMaintenance,
  useSiteSettingsStore,
} from '@/stores/site-settings-store';

export const siteSettingsKey = ['settings', 'public'] as const;

/**
 * How often the service is asked whether maintenance is over. Longer than the
 * trust in a refusal, so that the reading after a refusal can overrule it.
 */
export const MAINTENANCE_POLL_MS = REFUSAL_TRUST_MS + 5_000;
/** How often an open page looks for a new announcement or a change of mode */
const IDLE_POLL_MS = 5 * 60_000;

/**
 * Reads the site-wide settings into the store and keeps them current: often
 * while the service is in maintenance, so that the page continues by itself,
 * and at once when something asks for it (a refused request, for instance).
 * Mount it once, near the root.
 */
export function useSiteSettingsSync() {
  const inMaintenance = useIsInMaintenance();
  const refreshRequests = useSiteSettingsStore((state) => state.refreshRequests);

  const { data, dataUpdatedAt, isFetching, refetch } = useQuery({
    queryKey: siteSettingsKey,
    queryFn: getPublicSettings,
    staleTime: inMaintenance ? 0 : 60_000,
    refetchInterval: inMaintenance ? MAINTENANCE_POLL_MS : IDLE_POLL_MS,
    refetchOnWindowFocus: true,
  });

  // Every reading counts, also one that equals the one before it
  useEffect(() => {
    if (data) useSiteSettingsStore.getState().apply(data);
  }, [data, dataUpdatedAt]);

  useEffect(() => {
    // A reading that is under way already answers the request
    if (refreshRequests > 0) void refetch({ cancelRefetch: false });
  }, [refreshRequests, refetch]);

  return { isChecking: isFetching };
}
