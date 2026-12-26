'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Wrench } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { MAINTENANCE_POLL_MS, useSiteSettingsSync } from '@/hooks/useSiteSettings';
import { useAuthStore } from '@/stores/auth-store';
import { useIsInMaintenance, useSiteSettingsStore } from '@/stores/site-settings-store';

/**
 * The parts of the site that work during maintenance: the admin console and
 * signing in, which the API keeps answering, and the pages that ask it nothing.
 */
const OPEN_DURING_MAINTENANCE = [
  '/admin',
  '/login',
  '/auth/callback',
  '/terms',
  '/privacy',
  '/cookies',
  '/offline',
];

const staysOpen = (pathname: string | null): boolean =>
  OPEN_DURING_MAINTENANCE.some((open) => pathname === open || pathname?.startsWith(`${open}/`));

function MaintenancePage({ isChecking }: { isChecking: boolean }) {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const isAdmin = useAuthStore((state) => state.user?.role === 'admin');
  const requestRefresh = useSiteSettingsStore((state) => state.requestRefresh);
  // Shown here even if it was closed before: it may say how long this takes
  const announcement = useSiteSettingsStore((state) => state.settings?.announcement ?? '');
  const heading = useRef<HTMLHeadingElement>(null);

  // The page that had the focus is gone: say what took its place
  useEffect(() => heading.current?.focus(), []);

  return (
    <main
      id="main-content"
      className="flex min-h-dvh items-center justify-center bg-background p-6 text-foreground"
    >
      <div className="w-full max-w-md text-center">
        <Wrench className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden="true" />
        <h1 ref={heading} tabIndex={-1} className="mt-4 text-2xl font-bold outline-none">
          Down for maintenance
        </h1>
        <p className="mt-3 text-muted-foreground">
          The service is being worked on and cannot be used at the moment. Short links keep
          working.
        </p>
        {announcement && (
          <p className="mt-4 whitespace-pre-line break-words rounded-md border border-border bg-muted p-3 text-sm">
            {announcement}
          </p>
        )}
        <p className="mt-3 text-sm text-muted-foreground">
          This page checks every {MAINTENANCE_POLL_MS / 1000} seconds and continues by itself when
          maintenance is over.
        </p>
        <div className="mt-6 flex flex-col items-center gap-3">
          <Button type="button" variant="outline" onClick={requestRefresh} disabled={isChecking}>
            Check now
          </Button>
          {isAdmin ? (
            <Link href="/admin" className="text-sm font-medium text-primary hover:underline">
              Open the admin console
            </Link>
          ) : (
            !isAuthenticated && (
              <Link href="/login" className="text-sm text-muted-foreground hover:underline">
                Administrator sign-in
              </Link>
            )
          )}
        </div>
      </div>
    </main>
  );
}

/**
 * Keeps the site-wide settings current and, while the service is in
 * maintenance, shows one maintenance page in place of every page that needs
 * the API. The page comes back when the settings say that maintenance is over.
 * Whatever is passed as children is not rendered meanwhile; pass the toast
 * outlet too, so that the requests that were refused do not each raise a toast.
 */
export function MaintenanceGate({ children }: { children: ReactNode }) {
  const { isChecking } = useSiteSettingsSync();
  const inMaintenance = useIsInMaintenance();
  const pathname = usePathname();

  if (inMaintenance && !staysOpen(pathname)) return <MaintenancePage isChecking={isChecking} />;
  return <>{children}</>;
}
