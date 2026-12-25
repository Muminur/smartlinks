/**
 * Stand-in for next/navigation whose router changes window.location, so that
 * state kept in the URL behaves as in the browser. Use it with
 * jest.mock('next/navigation', () => jest.requireActual('./helpers/navigation')).
 */
import { useMemo, useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

let params: Record<string, string> = {};

export const navigate = (url: string) => {
  window.history.pushState(null, '', url);
  listeners.forEach(listener => listener());
};

export const router = {
  push: jest.fn(navigate),
  replace: jest.fn(navigate),
};

/** Puts the browser on a page before rendering it */
export function visit(url: string, routeParams: Record<string, string> = {}) {
  window.history.replaceState(null, '', url);
  params = routeParams;
  router.push.mockClear();
  router.replace.mockClear();
}

const useLocation = (part: 'pathname' | 'search') =>
  useSyncExternalStore(
    subscribe,
    () => window.location[part],
    () => window.location[part]
  );

export const useRouter = () => router;
export const usePathname = () => useLocation('pathname');
export const useParams = () => params;
export function useSearchParams() {
  const search = useLocation('search');
  return useMemo(() => new URLSearchParams(search), [search]);
}
