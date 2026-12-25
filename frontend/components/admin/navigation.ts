import type { ComponentType } from 'react';
import {
  Activity,
  BarChart3,
  CreditCard,
  LayoutDashboard,
  Link as LinkIcon,
  ScrollText,
  Settings,
  Ticket,
  Users,
} from 'lucide-react';

/** The pages of the admin console */
export const ADMIN_NAVIGATION: Array<{
  name: string;
  href: string;
  icon: ComponentType<{ className?: string }>;
}> = [
  { name: 'Overview', href: '/admin', icon: LayoutDashboard },
  { name: 'Users', href: '/admin/users', icon: Users },
  { name: 'Links', href: '/admin/links', icon: LinkIcon },
  { name: 'Analytics', href: '/admin/analytics', icon: BarChart3 },
  { name: 'Payments', href: '/admin/payments', icon: CreditCard },
  { name: 'Tickets', href: '/admin/tickets', icon: Ticket },
  { name: 'System Health', href: '/admin/health', icon: Activity },
  { name: 'Audit Logs', href: '/admin/audit-logs', icon: ScrollText },
  { name: 'Settings & Backups', href: '/admin/settings', icon: Settings },
];
