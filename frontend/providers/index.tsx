'use client';

import { AppToaster } from '@/components/ui/AppToaster';
import { QueryProvider } from './query-provider';
import { ThemeProvider } from './theme-provider';

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider>
      <QueryProvider>{children}</QueryProvider>
      <AppToaster />
    </ThemeProvider>
  );
}
