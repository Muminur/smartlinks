import { create } from 'zustand';
import type { PublicSettings } from '@/lib/api/settings';

/** Where the browser keeps the text of the announcement that was closed */
export const DISMISSED_ANNOUNCEMENT_KEY = 'announcement-dismissed';

/**
 * How long a refusal for maintenance outweighs settings that say the service is
 * up: servers take up to 10 seconds to learn of a changed setting.
 */
export const REFUSAL_TRUST_MS = 15_000;

const storedDismissal = (): string | null => {
  try {
    return typeof window === 'undefined' ? null : localStorage.getItem(DISMISSED_ANNOUNCEMENT_KEY);
  } catch {
    return null;
  }
};

interface SiteSettingsState {
  /** What the server last said; null until it has answered */
  settings: PublicSettings | null;
  /** When a request was last refused for maintenance, until the settings settle it */
  maintenanceReportedAt: number | null;
  /** Counts the requests to read the settings again now */
  refreshRequests: number;
  /** The announcement the user closed; a different text is shown again */
  dismissedAnnouncement: string | null;

  /** Takes over what the server says */
  apply: (settings: PublicSettings) => void;
  /** A request was refused with MAINTENANCE_MODE */
  reportMaintenance: () => void;
  /** Something suggests the settings have changed: read them again */
  requestRefresh: () => void;
  dismissAnnouncement: (text: string) => void;
}

/**
 * The site-wide settings every page may depend on. A store and not a query, so
 * that the pieces of a page that read it need no provider around them and the
 * API client can report a refusal. `useSiteSettingsSync` keeps it in step with
 * the server.
 */
export const useSiteSettingsStore = create<SiteSettingsState>()((set) => ({
  settings: null,
  maintenanceReportedAt: null,
  refreshRequests: 0,
  dismissedAnnouncement: storedDismissal(),

  apply: (settings) =>
    set((state) => {
      const reportedAt = state.maintenanceReportedAt;
      // Settings that confirm the refusal settle it. Settings that contradict a
      // recent refusal may come from a server that has not caught up yet.
      const settled =
        reportedAt === null ||
        settings.maintenanceMode ||
        Date.now() - reportedAt >= REFUSAL_TRUST_MS;
      return { settings, maintenanceReportedAt: settled ? null : reportedAt };
    }),
  reportMaintenance: () =>
    set((state) => {
      // The settings say so already: there is nothing to find out
      if (state.settings?.maintenanceMode) return state;
      // The first refusal asks for a reading; the ones that follow only renew the trust
      const first = state.maintenanceReportedAt === null;
      return {
        maintenanceReportedAt: Date.now(),
        refreshRequests: first ? state.refreshRequests + 1 : state.refreshRequests,
      };
    }),
  requestRefresh: () => set((state) => ({ refreshRequests: state.refreshRequests + 1 })),
  dismissAnnouncement: (text) => {
    try {
      localStorage.setItem(DISMISSED_ANNOUNCEMENT_KEY, text);
    } catch {
      // Private mode: closed for this visit only
    }
    set({ dismissedAnnouncement: text });
  },
}));

/** Whether the service is in maintenance, by its settings or by a refused request */
export const useIsInMaintenance = (): boolean =>
  useSiteSettingsStore(
    (state) => state.maintenanceReportedAt !== null || state.settings?.maintenanceMode === true
  );

/** False only once the server has said that nobody can register */
export const useIsRegistrationOpen = (): boolean =>
  useSiteSettingsStore((state) => state.settings?.registrationEnabled !== false);
