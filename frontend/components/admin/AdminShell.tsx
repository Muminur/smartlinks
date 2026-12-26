'use client';

import { type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  LogOut,
  Menu,
  Shield,
} from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/Button';
import { authApi } from '@/lib/api/auth';
import { cn, getInitials } from '@/lib/utils';
import { useAuthStore } from '@/stores/auth-store';
import { useUIStore } from '@/stores/ui-store';
import { useIsInMaintenance } from '@/stores/site-settings-store';
import { drawerClasses, useDrawer } from '@/hooks/useDrawer';
import { isNavItemActive } from '@/lib/nav';
import { SkeletonTable } from '@/components/ui/skeleton';
import { Loading } from './ListView';
import { ADMIN_NAVIGATION } from './navigation';
import { PageGate, PermissionsProvider, useCanOpen } from './permissions';

/** Sidebar, header and permissions of the admin console */
export function AdminShell({ children }: { children: ReactNode }) {
  return (
    <PermissionsProvider>
      {isLoading => <Shell isLoading={isLoading}>{children}</Shell>}
    </PermissionsProvider>
  );
}

function Shell({
  isLoading,
  children,
}: {
  /** The permissions are not known yet */
  isLoading: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const inMaintenance = useIsInMaintenance();
  const canOpen = useCanOpen();
  const user = useAuthStore(state => state.user);
  const logout = useAuthStore(state => state.logout);
  const collapsed = useUIStore(state => state.sidebarCollapsed);
  const toggleSidebar = useUIStore(state => state.toggleSidebar);
  // Below `lg` only, where the sidebar is a drawer
  const {
    open: menuOpen,
    openDrawer,
    closeDrawer,
    drawerRef,
    triggerRef,
  } = useDrawer(pathname);

  // Labels disappear on wide screens only: the drawer is never narrow
  const labelClass = collapsed ? 'lg:sr-only' : undefined;

  const handleLogout = async () => {
    // Revoke the refresh token first: the request needs the token logout() removes.
    // AdminGuard then leads to the login page.
    await authApi.logout().catch(() => {});
    logout();
  };

  return (
    <div className="relative min-h-screen bg-background">
      <aside
        id="admin-sidebar"
        ref={drawerRef}
        aria-label="Sidebar"
        className={cn(
          'fixed left-0 top-0 z-[60] flex h-dvh w-[280px] max-w-[85vw] flex-col border-r border-border bg-background duration-300 lg:z-40',
          collapsed && 'lg:w-[80px]',
          drawerClasses(menuOpen)
        )}
      >
        <div className="flex h-16 items-center justify-between border-b border-border px-4">
          <div
            className={cn('flex items-center gap-2', collapsed && 'lg:hidden')}
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-orange-600 text-white">
              <Shield className="h-5 w-5" aria-hidden="true" />
            </div>
            <span className="text-lg font-semibold">Admin Panel</span>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={toggleSidebar}
            className={cn(
              'hidden h-8 w-8 lg:inline-flex',
              collapsed && 'mx-auto'
            )}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <ChevronRight /> : <ChevronLeft />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={closeDrawer}
            className="h-8 w-8 transition-colors lg:hidden"
            aria-label="Close menu"
            data-drawer-focus
          >
            <ChevronLeft />
          </Button>
        </div>

        <div className="border-b border-border p-4">
          <Link
            href="/dashboard"
            title={collapsed ? 'Back to Dashboard' : undefined}
            className={cn(
              'flex items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground',
              collapsed && 'lg:justify-center'
            )}
          >
            <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className={labelClass}>Back to Dashboard</span>
          </Link>
        </div>

        <nav
          aria-label="Admin navigation"
          className="flex-1 space-y-1 overflow-y-auto p-4"
        >
          {!isLoading &&
            ADMIN_NAVIGATION.filter(({ href }) => canOpen(href)).map(
              ({ name, href, icon: Icon }) => {
                const current = isNavItemActive(pathname, href);
                return (
                  <Link
                    key={href}
                    href={href}
                    title={collapsed ? name : undefined}
                    aria-current={current ? 'page' : undefined}
                    onClick={closeDrawer}
                    className={cn(
                      'relative flex items-center gap-3 rounded-lg border-l-[3px] border-transparent px-3 py-2 text-sm font-medium transition-all',
                      current
                        ? 'border-orange-500 bg-orange-50 text-orange-700 dark:bg-orange-950/30 dark:text-orange-400'
                        : 'text-muted-foreground hover:bg-orange-50/50 hover:text-orange-600 dark:hover:bg-orange-950/20 dark:hover:text-orange-400',
                      collapsed && 'lg:justify-center'
                    )}
                  >
                    <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                    <span className={labelClass}>{name}</span>
                  </Link>
                );
              }
            )}
        </nav>

        <div className="space-y-3 border-t border-border p-4">
          <div className="flex items-center gap-3">
            <Avatar className="h-10 w-10">
              <AvatarImage src={user?.avatar} alt="" />
              <AvatarFallback className="bg-orange-100 text-orange-600 dark:bg-orange-950 dark:text-orange-400">
                {getInitials(user?.name || 'Admin')}
              </AvatarFallback>
            </Avatar>
            <div className={cn('min-w-0 flex-1', labelClass)}>
              <p className="truncate text-sm font-medium">
                {user?.name || 'Admin'}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {user?.email}
              </p>
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            title={collapsed ? 'Log out' : undefined}
            className="w-full justify-start text-red-600 hover:bg-red-100 hover:text-red-700 dark:text-red-400 dark:hover:bg-red-950"
            onClick={() => void handleLogout()}
          >
            <LogOut aria-hidden="true" />
            <span className={labelClass}>Log out</span>
          </Button>
        </div>
      </aside>

      {menuOpen && (
        <div
          aria-hidden="true"
          data-testid="drawer-overlay"
          className="fixed inset-0 z-[55] bg-black/60 lg:hidden"
          onClick={closeDrawer}
        />
      )}

      <div
        inert={menuOpen}
        className={cn(
          'flex min-h-screen min-w-0 flex-col transition-all duration-300',
          collapsed ? 'lg:pl-[80px]' : 'lg:pl-[280px]'
        )}
      >
        <header className="sticky top-0 z-20 flex h-16 items-center gap-4 border-b border-border bg-background/95 px-4 backdrop-blur sm:px-6">
          <Button
            ref={triggerRef}
            variant="ghost"
            size="icon"
            className="lg:hidden"
            onClick={openDrawer}
            aria-label="Open menu"
            aria-expanded={menuOpen}
            aria-controls="admin-sidebar"
          >
            <Menu />
          </Button>
          <h1 className="text-lg font-semibold">
            {ADMIN_NAVIGATION.find(({ href }) => isNavItemActive(pathname, href))?.name ??
              'Admin'}
          </h1>
        </header>
        {inMaintenance && (
          <div
            role="status"
            className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-yellow-300 bg-yellow-50 px-4 py-2 text-sm text-yellow-900 sm:px-6 dark:border-yellow-900 dark:bg-yellow-950 dark:text-yellow-100"
          >
            <span>
              Maintenance mode is on. Everyone outside the admin console sees a maintenance page.
            </span>
            <Link href="/admin/settings" className="font-medium underline">
              Open settings
            </Link>
          </div>
        )}
        <main id="main-content" className="flex-1">
          <div className="container mx-auto p-4 sm:p-6 lg:p-8">
            {isLoading ? (
              <Loading>
                <SkeletonTable rows={6} />
              </Loading>
            ) : (
              <PageGate pathname={pathname}>{children}</PageGate>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
