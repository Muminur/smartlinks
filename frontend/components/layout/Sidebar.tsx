'use client';

import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Home,
  Link as LinkIcon,
  BarChart,
  Globe,
  LifeBuoy,
  Settings,
  CreditCard,
  ChevronLeft,
  ChevronRight,
  LogOut,
  Shield,
  User,
  X,
} from 'lucide-react';
import { signOut } from '@/lib/sign-out';
import { useAuthStore } from '@/stores/auth-store';
import { useUIStore } from '@/stores/ui-store';
import { cn } from '@/lib/utils';
import { drawerClasses } from '@/hooks/useDrawer';
import { isNavItemActive } from '@/lib/nav';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/Button';
import { Separator } from '@/components/ui/separator';

interface NavItem {
  name: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: number;
  prefetch?: boolean; // Enable prefetching for critical routes
}

const navigation: NavItem[] = [
  { name: 'Dashboard', href: '/dashboard', icon: Home, prefetch: true },
  { name: 'My Links', href: '/dashboard/links', icon: LinkIcon, prefetch: true },
  { name: 'Analytics', href: '/dashboard/analytics', icon: BarChart, prefetch: true },
  { name: 'Domains', href: '/dashboard/domains', icon: Globe, prefetch: false },
  { name: 'Settings', href: '/dashboard/settings', icon: Settings, prefetch: false },
  { name: 'Billing', href: '/dashboard/billing', icon: CreditCard, prefetch: false },
  { name: 'Support', href: '/dashboard/support', icon: LifeBuoy, prefetch: false },
];

const adminItem: NavItem = {
  name: 'Admin console',
  href: '/admin',
  icon: Shield,
  prefetch: false,
};

interface SidebarProps {
  /** Below `lg` the sidebar is a drawer: whether it is out */
  open?: boolean;
  onClose?: () => void;
  drawerRef?: React.Ref<HTMLElement>;
}

export function Sidebar({ open = false, onClose, drawerRef }: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { user } = useAuthStore();
  const { sidebarCollapsed, toggleSidebar } = useUIStore();

  const items =
    user?.role === 'admin' ? [...navigation, adminItem] : navigation;

  const handleLogout = () => {
    signOut();
    router.push('/login');
  };

  const getUserInitials = () => {
    if (!user?.name) return 'U';
    return user.name
      .split(' ')
      .map((n) => n[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);
  };

  return (
    <aside
      id="dashboard-sidebar"
      ref={drawerRef}
      aria-label="Sidebar"
      className={cn(
        'fixed left-0 top-0 z-[60] h-dvh w-[280px] max-w-[85vw] border-r border-border bg-background duration-300 ease-in-out lg:z-40',
        sidebarCollapsed && 'lg:w-[80px]',
        drawerClasses(open)
      )}
    >
      <div className="flex h-full flex-col">
        {/* Logo & Toggle */}
        <div className="flex h-16 items-center justify-between border-b border-border px-4">
          <div className={cn('flex items-center gap-2', sidebarCollapsed && 'lg:hidden')}>
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground font-bold">
              SL
            </div>
            <span className="text-lg font-semibold">ShortLinks</span>
          </div>

          <Button
            variant="ghost"
            size="icon"
            onClick={toggleSidebar}
            className={cn('hidden h-8 w-8 lg:inline-flex', sidebarCollapsed && 'mx-auto')}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {sidebarCollapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <ChevronLeft className="h-4 w-4" />
            )}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            className="h-8 w-8 transition-colors lg:hidden"
            aria-label="Close menu"
            data-drawer-focus
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Navigation */}
        <nav role="navigation" aria-label="Main navigation" className="flex-1 space-y-1 overflow-y-auto p-4">
          {items.map((item) => {
            const isActive = isNavItemActive(pathname, item.href);
            const Icon = item.icon;

            return (
              <Link
                key={item.name}
                href={item.href}
                prefetch={item.prefetch ?? true}
                aria-current={isActive ? 'page' : undefined}
                title={sidebarCollapsed ? item.name : undefined}
                // A link to the current page changes no route
                onClick={onClose}
                className={cn(
                  'group relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-all',
                  isActive
                    ? 'bg-orange-50 text-orange-600 dark:bg-orange-950/30 dark:text-orange-400 border-l-3 border-l-orange-500'
                    : 'text-muted-foreground hover:bg-orange-50/50 hover:text-orange-600 dark:hover:bg-orange-950/20 dark:hover:text-orange-400',
                  sidebarCollapsed && 'lg:justify-center'
                )}
                style={{
                  ...(isActive && { borderLeftWidth: '3px', borderLeftColor: '#F97316' }),
                }}
              >
                <Icon className="h-5 w-5 flex-shrink-0" />
                <span
                  className={cn('overflow-hidden whitespace-nowrap', sidebarCollapsed && 'lg:sr-only')}
                >
                  {item.name}
                </span>
                {item.badge && (
                  <span className={cn('ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-orange-100 text-orange-600 dark:bg-orange-950 dark:text-orange-400 px-1.5 text-xs font-medium', sidebarCollapsed && 'lg:hidden')}>
                    {item.badge}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>

        {/* User Profile Section */}
        <div className="border-t border-border p-4">
          <div
            className={cn(
              'flex items-center gap-3',
              sidebarCollapsed && 'lg:flex-col'
            )}
          >
            <Avatar className="h-10 w-10">
              <AvatarImage src={user?.avatar} alt={user?.name || 'User'} />
              <AvatarFallback>{getUserInitials()}</AvatarFallback>
            </Avatar>

            <div className={cn('min-w-0 flex-1', sidebarCollapsed && 'lg:hidden')}>
              <p className="truncate text-sm font-medium">{user?.name || 'User'}</p>
              <p className="truncate text-xs text-muted-foreground">
                {user?.email || 'user@example.com'}
              </p>
            </div>
          </div>

          <Separator className="my-3" />

          <div className={cn('space-y-1', sidebarCollapsed && 'lg:flex lg:flex-col lg:items-center')}>
            <Button
              variant="ghost"
              size="sm"
              className={cn('w-full justify-start', sidebarCollapsed && 'lg:w-auto lg:px-2')}
              onClick={() => router.push('/dashboard/profile')}
            >
              <User className="h-4 w-4" />
              <span className={cn('ml-2', sidebarCollapsed && 'lg:sr-only')}>Profile</span>
            </Button>

            <Button
              variant="ghost"
              size="sm"
              className={cn(
                'w-full justify-start text-red-600 hover:bg-red-100 hover:text-red-700 dark:text-red-400 dark:hover:bg-red-950',
                sidebarCollapsed && 'lg:w-auto lg:px-2'
              )}
              onClick={handleLogout}
            >
              <LogOut className="h-4 w-4" />
              <span className={cn('ml-2', sidebarCollapsed && 'lg:sr-only')}>Logout</span>
            </Button>
          </div>
        </div>
      </div>
    </aside>
  );
}
