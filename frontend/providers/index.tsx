'use client';

import { AppToaster } from '@/components/ui/AppToaster';
import { MaintenanceGate } from '@/components/sitewide/MaintenanceGate';
import { QueryProvider } from './query-provider';
import { ThemeProvider } from './theme-provider';

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider>
      <QueryProvider>
        <MaintenanceGate>
          {children}
          <AppToaster />
        </MaintenanceGate>
      </QueryProvider>
    </ThemeProvider>
  );
}
