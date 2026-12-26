/** Puts the site-wide settings into the state a test starts from */
import { act } from '@testing-library/react';
import type { PublicSettings } from '@/lib/api/settings';
import { useSiteSettingsStore } from '@/stores/site-settings-store';

export const DEFAULTS: PublicSettings = {
  maintenanceMode: false,
  registrationEnabled: true,
  announcement: '',
};

/** As if the server had not answered yet */
export function forgetSiteSettings() {
  localStorage.clear();
  useSiteSettingsStore.setState({
    settings: null,
    maintenanceReportedAt: null,
    refreshRequests: 0,
    dismissedAnnouncement: null,
  });
}

/** As if the server had just said so */
export function siteSettings(settings: Partial<PublicSettings>) {
  act(() => useSiteSettingsStore.getState().apply({ ...DEFAULTS, ...settings }));
}
