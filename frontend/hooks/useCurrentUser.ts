'use client';

import { useQuery } from '@tanstack/react-query';
import { authApi, currentUserKey } from '@/lib/api/auth';
import { useAuthStore } from '@/stores/auth-store';

/**
 * Keeps the stored user (notably the plan) in step with the server. The copy
 * saved at login goes stale after an upgrade, downgrade or cancellation;
 * `invalidateBilling` invalidates this query.
 */
export function useCurrentUserSync() {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);

  useQuery({
    queryKey: currentUserKey,
    enabled: isAuthenticated,
    staleTime: 60_000,
    queryFn: async () => {
      const response = await authApi.getCurrentUser();
      const user = response.data?.user ?? null;
      // Do not bring a session back if it ended while this was in flight
      if (user && useAuthStore.getState().token) useAuthStore.getState().setUser(user);
      return user;
    },
  });
}
