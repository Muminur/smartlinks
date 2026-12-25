import { authApi } from '@/lib/api/auth';
import { useAuthStore } from '@/stores/auth-store';

/**
 * Signs out this browser immediately and tells the server without waiting for
 * it. The server identifies the session by the refresh cookie, so an expired
 * access token does not matter.
 */
export function signOut(): void {
  const { token, logout } = useAuthStore.getState();
  authApi.logout(token).catch(() => {
    // Already signed out locally; nothing the user can do about it
  });
  logout();
}
