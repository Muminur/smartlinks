import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { User } from '@/types';
import { STORAGE_KEYS } from '@/lib/constants';

interface AuthState {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  setUser: (user: User | null) => void;
  setToken: (token: string | null) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    set => ({
      user: null,
      token: null,
      isAuthenticated: false,
      setUser: user =>
        set({ user, isAuthenticated: user !== null }),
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
      logout: () => {
        // Remove token from localStorage on logout
        if (typeof window !== 'undefined') {
          localStorage.removeItem(STORAGE_KEYS.AUTH_TOKEN);
          localStorage.removeItem(STORAGE_KEYS.REFRESH_TOKEN);
          localStorage.removeItem(STORAGE_KEYS.USER);
        }
        set({ user: null, token: null, isAuthenticated: false });
      },
    }),
    {
      name: 'auth-storage',
    }
  )
);
