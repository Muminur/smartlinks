import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { User } from '@/types';
import { STORAGE_KEYS } from '@/lib/constants';

// One-time cleanup: earlier builds kept the refresh token where scripts could read it
if (typeof window !== 'undefined') localStorage.removeItem('refresh-token');

/**
 * Copies only the fields the UI uses. The API may return the whole user document,
 * and nothing else from it belongs in localStorage.
 */
export function toStoredUser(input: unknown): User | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Partial<User> & { _id?: string };
  const plan: Partial<User['plan']> = raw.plan ?? {};

  return {
    id: String(raw.id ?? raw._id ?? ''),
    email: raw.email ?? '',
    name: raw.name ?? '',
    avatar: raw.avatar,
    role: raw.role,
    emailVerified: raw.emailVerified,
    plan: {
      type: plan.type ?? 'free',
      startDate: plan.startDate ?? '',
      endDate: plan.endDate ?? null,
      autoRenew: plan.autoRenew ?? false,
    },
    createdAt: raw.createdAt ?? '',
    updatedAt: raw.updatedAt ?? '',
  };
}

export type SignOutReason =
  | 'session_expired'
  | 'account_banned'
  | 'password_changed'
  | 'password_reset';

interface AuthState {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  /** Why the user was signed out, for the message on the login page */
  signOutReason: SignOutReason | null;
  setUser: (user: User | null) => void;
  setToken: (token: string | null) => void;
  logout: (reason?: SignOutReason) => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    set => ({
      user: null,
      token: null,
      isAuthenticated: false,
      signOutReason: null,
      setUser: user => {
        const stored = toStoredUser(user);
        set({ user: stored, isAuthenticated: stored !== null, signOutReason: null });
      },
      setToken: token => {
        // Sync token to localStorage for axios interceptor
        if (typeof window !== 'undefined') {
          if (token) {
            localStorage.setItem(STORAGE_KEYS.AUTH_TOKEN, token);
          } else {
            localStorage.removeItem(STORAGE_KEYS.AUTH_TOKEN);
          }
        }
        set({ token });
      },
      logout: reason => {
        // Remove token from localStorage on logout
        if (typeof window !== 'undefined') {
          localStorage.removeItem(STORAGE_KEYS.AUTH_TOKEN);
          localStorage.removeItem(STORAGE_KEYS.USER);
        }
        set({
          user: null,
          token: null,
          isAuthenticated: false,
          signOutReason: reason ?? null,
        });
      },
    }),
    {
      name: 'auth-storage',
      // Version 1 rewrites data saved by earlier builds, which kept the whole user object
      version: 1,
      migrate: persisted => {
        const state = persisted as AuthState;
        return { ...state, user: toStoredUser(state.user) };
      },
    }
  )
);
