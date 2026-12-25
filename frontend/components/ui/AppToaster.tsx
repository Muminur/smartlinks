'use client';

import { Toaster } from 'sonner';
import { useUIStore } from '@/stores/ui-store';

/**
 * The app's only toast outlet (mounted in providers). Bottom centre stays clear
 * of the header actions and the floating quick-action button; on small screens
 * it is lifted above that button. Sonner supplies the aria-live region.
 */
export function AppToaster() {
  const theme = useUIStore((state) => state.theme);

  return (
    <Toaster
      theme={theme}
      position="bottom-center"
      mobileOffset={{ bottom: 96 }}
      richColors
      closeButton
    />
  );
}
