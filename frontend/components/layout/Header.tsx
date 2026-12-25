'use client';

import { useRouter } from 'next/navigation';
import {
  Menu,
  Search,
  Moon,
  Sun,
  Monitor,
  User,
  Settings,
  CreditCard,
  LogOut,
} from 'lucide-react';
import { signOut } from '@/lib/sign-out';
import { useAuthStore } from '@/stores/auth-store';
import { useUIStore } from '@/stores/ui-store';
import { Button } from '@/components/ui/Button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '@/components/ui/dropdown-menu';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Breadcrumb, MobileBreadcrumb } from './Breadcrumb';
import { NotificationCenter } from './NotificationCenter';
import { getShortcutDisplay } from '@/hooks/useKeyboardShortcuts';
import { KEYBOARD_SHORTCUTS } from '@/lib/constants/shortcuts';

interface HeaderProps {
  /** The navigation drawer below `lg` */
  menuOpen?: boolean;
  onMenuOpen?: () => void;
  menuButtonRef?: React.Ref<HTMLButtonElement>;
}

export function Header({ menuOpen = false, onMenuOpen, menuButtonRef }: HeaderProps) {
  const router = useRouter();
  const { user } = useAuthStore();
  const { theme, setTheme, setCommandPaletteOpen } = useUIStore();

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

  const ThemeIcon = theme === 'light' ? Sun : theme === 'dark' ? Moon : Monitor;

  return (
    <header role="banner" className="sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="flex h-16 items-center justify-between px-4 sm:px-6 lg:px-8">
        <Button
          ref={menuButtonRef}
          variant="ghost"
          size="icon"
          className="-ml-2 mr-1 shrink-0 lg:hidden"
          onClick={onMenuOpen}
          aria-label="Open menu"
          aria-expanded={menuOpen}
          aria-controls="dashboard-sidebar"
        >
          <Menu className="h-5 w-5" />
        </Button>

        {/* Left: Breadcrumb */}
        <div className="min-w-0 flex-1">
          <div className="hidden md:block">
            <Breadcrumb />
          </div>
          <div className="block md:hidden">
            <MobileBreadcrumb />
          </div>
        </div>

        {/* Right: Actions */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          {/* Search Button */}
          <Button
            variant="outline"
            className="hidden h-9 gap-2 sm:flex focus-within:ring-2 focus-within:ring-orange-500 focus-within:border-orange-500"
            onClick={() => setCommandPaletteOpen(true)}
          >
            <Search className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm text-muted-foreground">Search...</span>
            <kbd className="pointer-events-none ml-2 hidden h-5 select-none items-center gap-1 rounded border border-border bg-muted px-1.5 font-mono text-xs font-medium opacity-100 sm:flex">
              {getShortcutDisplay(KEYBOARD_SHORTCUTS.OPEN_COMMAND_PALETTE)}
            </kbd>
          </Button>

          {/* Mobile Search Button */}
          <Button
            variant="ghost"
            size="icon"
            className="sm:hidden"
            onClick={() => setCommandPaletteOpen(true)}
            aria-label="Open search"
          >
            <Search className="h-5 w-5" />
          </Button>

          {/* Theme Toggle */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Toggle theme">
                <ThemeIcon className="h-5 w-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Theme</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuRadioGroup value={theme} onValueChange={(value) => setTheme(value as 'light' | 'dark' | 'system')}>
                <DropdownMenuRadioItem value="light">
                  <Sun className="mr-2 h-4 w-4" />
                  Light
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="dark">
                  <Moon className="mr-2 h-4 w-4" />
                  Dark
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="system">
                  <Monitor className="mr-2 h-4 w-4" />
                  System
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Notifications */}
          <NotificationCenter />

          {/* User Menu */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="relative h-9 w-9 rounded-full" aria-label="Open user menu">
                <Avatar className="h-9 w-9">
                  <AvatarImage src={user?.avatar} alt={user?.name || 'User'} />
                  <AvatarFallback>{getUserInitials()}</AvatarFallback>
                </Avatar>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-56" align="end" forceMount>
              <DropdownMenuLabel className="font-normal">
                <div className="flex flex-col space-y-1">
                  <p className="text-sm font-medium leading-none">{user?.name || 'User'}</p>
                  <p className="text-xs leading-none text-muted-foreground">
                    {user?.email || 'user@example.com'}
                  </p>
                  {user?.plan?.type && (
                    <p className="text-xs leading-none text-muted-foreground">
                      <span className="inline-flex items-center rounded-full bg-orange-50 dark:bg-orange-950/30 px-2 py-0.5 text-xs font-medium text-orange-600 dark:text-orange-400 mt-1">
                        {user.plan.type.charAt(0).toUpperCase() + user.plan.type.slice(1)} Plan
                      </span>
                    </p>
                  )}
                </div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => router.push('/dashboard/profile')}
                className="hover:bg-orange-50 dark:hover:bg-orange-950/30 hover:text-orange-600 dark:hover:text-orange-400"
              >
                <User className="mr-2 h-4 w-4" />
                <span>Profile</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => router.push('/dashboard/settings')}
                className="hover:bg-orange-50 dark:hover:bg-orange-950/30 hover:text-orange-600 dark:hover:text-orange-400"
              >
                <Settings className="mr-2 h-4 w-4" />
                <span>Settings</span>
                <kbd className="ml-auto text-xs text-muted-foreground">
                  {getShortcutDisplay(KEYBOARD_SHORTCUTS.GO_TO_SETTINGS)}
                </kbd>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => router.push('/dashboard/billing')}
                className="hover:bg-orange-50 dark:hover:bg-orange-950/30 hover:text-orange-600 dark:hover:text-orange-400"
              >
                <CreditCard className="mr-2 h-4 w-4" />
                <span>Billing</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={handleLogout}
                className="text-red-600 focus:bg-red-100 focus:text-red-700 dark:text-red-400 dark:focus:bg-red-950"
              >
                <LogOut className="mr-2 h-4 w-4" />
                <span>Log out</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </header>
  );
}
