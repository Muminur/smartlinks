import { useSyncExternalStore } from 'react';
import { useAuthStore } from '@/stores/auth-store';

export type AuthStatus = 'unknown' | 'authenticated' | 'anonymous';

function subscribe(onChange: () => void): () => void {
  const unsubscribe = useAuthStore.subscribe(onChange);
  const unsubscribeHydration = useAuthStore.persist?.onFinishHydration(onChange);
  return () => {
    unsubscribe();
    unsubscribeHydration?.();
  };
}

function getSnapshot(): AuthStatus {
  // Without usable storage there is nothing to wait for
  if (!(useAuthStore.persist?.hasHydrated() ?? true)) return 'unknown';
  return useAuthStore.getState().isAuthenticated ? 'authenticated' : 'anonymous';
}

const getServerSnapshot = (): AuthStatus => 'unknown';

/**
 * The one answer to "is someone signed in?" for anything that redirects on it.
 *
 * Do not redirect on `useAuthStore(state => state.isAuthenticated)`: while React
 * hydrates a page it reads the store's initial state, so a signed-in user looks
 * signed out during a full page load. Here that moment is `unknown`.
 */
export function useAuthStatus(): AuthStatus {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
