'use client';

import { useEffect, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/auth-store';
import { useAuthStatus } from '@/hooks/useAuthStatus';
import { ADMIN_KEY } from './hooks';

/**
 * Renders its children for signed-in admins only and sends everyone else away.
 * This is a convenience: the API checks the role and permissions on every request.
 */
export function AdminGuard({ children }: { children: ReactNode }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const auth = useAuthStatus();
  const role = useAuthStore(state => state.user?.role);

  const status =
    auth !== 'authenticated' ? auth : role === 'admin' ? 'admin' : 'not-admin';

  useEffect(() => {
    if (status === 'unknown' || status === 'admin') return;
    // Nothing loaded as an admin may outlive the session
    queryClient.removeQueries({ queryKey: [ADMIN_KEY] });
    if (status === 'anonymous') {
      const { pathname, search } = window.location;
      router.replace(
        `/login?redirect=${encodeURIComponent(`${pathname}${search}`)}`
      );
    } else {
      router.replace('/dashboard');
    }
  }, [status, queryClient, router]);

  if (status !== 'admin') {
    return (
      <div className="flex h-screen items-center justify-center" role="status">
        <div className="text-center">
          <div className="mx-auto mb-4 h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
          <p className="text-sm text-muted-foreground">Loading...</p>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}
