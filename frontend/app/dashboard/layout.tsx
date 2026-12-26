'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { motion } from 'framer-motion';
import { useAuthStore } from '@/stores/auth-store';
import { useAuthStatus } from '@/hooks/useAuthStatus';
import { useUIStore } from '@/stores/ui-store';
import { useDrawer } from '@/hooks/useDrawer';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { Sidebar } from '@/components/layout/Sidebar';
import { useCurrentUserSync } from '@/hooks/useCurrentUser';
import { Header } from '@/components/layout/Header';
import { GlobalSearch } from '@/components/layout/GlobalSearch';
import { QuickActions } from '@/components/layout/QuickActions';
import { AnnouncementBanner } from '@/components/sitewide/AnnouncementBanner';
import { cn } from '@/lib/utils';

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const status = useAuthStatus();
  const signOutReason = useAuthStore((state) => state.signOutReason);
  useCurrentUserSync();
  const { sidebarCollapsed } = useUIStore();

  // Initialize keyboard shortcuts
  useKeyboardShortcuts();

  // The navigation drawer of small screens
  const {
    open: menuOpen,
    openDrawer,
    closeDrawer,
    drawerRef,
    triggerRef,
  } = useDrawer(pathname);

  // Protect dashboard routes
  useEffect(() => {
    if (status === 'anonymous') {
      // Keep the reason: this runs while a sign-out is navigating to the login page
      router.push(signOutReason ? `/login?reason=${signOutReason}` : '/login');
    }
  }, [status, signOutReason, router]);

  // Render the dashboard only once someone is known to be signed in
  if (status !== 'authenticated') {
    return (
      <div className="flex h-screen items-center justify-center">
        <div className="text-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent mx-auto mb-4" />
          <p className="text-sm text-muted-foreground">Loading...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="relative min-h-screen bg-background">
      {/* Sidebar */}
      <Sidebar open={menuOpen} onClose={closeDrawer} drawerRef={drawerRef} />
      {menuOpen && (
        <div
          aria-hidden="true"
          data-testid="drawer-overlay"
          className="fixed inset-0 z-[55] bg-black/60 lg:hidden"
          onClick={closeDrawer}
        />
      )}

      {/* Main Content Area */}
      <div
        inert={menuOpen}
        className={cn(
          'flex min-w-0 flex-col transition-all duration-300',
          sidebarCollapsed ? 'lg:pl-[80px]' : 'lg:pl-[280px]'
        )}
      >
        <AnnouncementBanner />

        {/* Header */}
        <Header
          menuOpen={menuOpen}
          onMenuOpen={openDrawer}
          menuButtonRef={triggerRef}
        />

        {/* Page Content */}
        <main id="main-content" role="main" className="flex-1">
          {/* Fade in only. An exit animation would keep the old page's element
              alive while the router already renders the new page into it, so
              every page would mount twice and lose what had been typed */}
          <motion.div
            key={pathname}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
            className="container mx-auto p-4 sm:p-6 lg:p-8"
          >
            {children}
          </motion.div>
        </main>

        {/* Footer */}
        <footer className="border-t border-border py-6">
          <div className="container mx-auto px-4 sm:px-6 lg:px-8">
            <div className="flex flex-col items-center justify-between gap-4 sm:flex-row">
              <p className="text-sm text-muted-foreground">
                © {new Date().getFullYear()} ShortLinks. All rights reserved.
              </p>
              <div className="flex items-center gap-4 text-sm text-muted-foreground">
                <Link href="/privacy" className="hover:text-foreground transition-colors">
                  Privacy
                </Link>
                <Link href="/terms" className="hover:text-foreground transition-colors">
                  Terms
                </Link>
              </div>
            </div>
          </div>
        </footer>
      </div>

      {/* Global Search Command Palette */}
      <GlobalSearch />

      {/* Quick Actions FAB */}
      <div inert={menuOpen}>
        <QuickActions />
      </div>

    </div>
  );
}
