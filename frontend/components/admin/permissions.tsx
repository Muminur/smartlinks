'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { getMe } from '@/lib/api/admin';
import type { AdminPermission } from '@/types/admin';
import { LoadError } from './feedback';
import { useAdminQuery } from './hooks';

/**
 * What the signed-in admin may do. `permissions` is null when that is unknown:
 * then everything is offered and the API's refusals explain themselves.
 */
interface Permissions {
  permissions: readonly string[] | null;
  /** Asks the server again */
  refresh: () => void;
}

const PermissionsContext = createContext<Permissions>({
  permissions: null,
  refresh: () => {},
});

/** Loads the permissions once for the whole console */
export function PermissionsProvider({
  children,
}: {
  children: (isLoading: boolean) => ReactNode;
}) {
  const query = useAdminQuery(['me'], getMe, { retry: false });
  return (
    <PermissionsContext.Provider
      value={{
        permissions: query.data?.permissions ?? null,
        refresh: () => void query.refetch(),
      }}
    >
      {children(query.isPending)}
    </PermissionsContext.Provider>
  );
}

export function usePermissions() {
  const { permissions, refresh } = useContext(PermissionsContext);
  return {
    can: (permission: AdminPermission): boolean =>
      permissions === null || permissions.includes(permission),
    refresh,
  };
}

/** Pages whose main content needs a permission; any one of the list is enough */
const PAGE_PERMISSIONS: Record<string, readonly AdminPermission[]> = {
  '/admin/users': ['users:read'],
  '/admin/links': ['links:read'],
  '/admin/payments': ['audit:read'],
  '/admin/tickets': ['tickets:read'],
  '/admin/audit-logs': ['audit:read'],
  '/admin/settings': ['config:read', 'backup:create'],
};

const getPagePermissions = (href: string): readonly AdminPermission[] => {
  const page = Object.keys(PAGE_PERMISSIONS).find(path =>
    /^($|[/?])/.test(href.startsWith(path) ? href.slice(path.length) : '-')
  );
  return page ? (PAGE_PERMISSIONS[page] ?? []) : [];
};

/** Whether these permissions open an admin page. Unknown permissions (null) do */
export function canOpenWith(
  permissions: readonly string[] | null,
  href: string
): boolean {
  const accepted = getPagePermissions(href);
  return (
    accepted.length === 0 ||
    permissions === null ||
    accepted.some(permission => permissions.includes(permission))
  );
}

/** Tells whether the admin may open an admin page */
export function useCanOpen(): (href: string) => boolean {
  const { can } = usePermissions();
  return href => {
    const accepted = getPagePermissions(href);
    return accepted.length === 0 || accepted.some(can);
  };
}

/** Explains a missing permission instead of rendering (and loading) the content */
export function RequirePermission({
  permission,
  children,
}: {
  permission: AdminPermission;
  children: ReactNode;
}) {
  const { can, refresh } = usePermissions();
  if (can(permission)) return <>{children}</>;
  return (
    <LoadError
      error={{ status: 403, message: `Required permission: ${permission}` }}
      onRetry={refresh}
    />
  );
}

/** The same for a whole page, by its path */
export function PageGate({
  pathname,
  children,
}: {
  pathname: string;
  children: ReactNode;
}) {
  const canOpen = useCanOpen();
  const [permission] = getPagePermissions(pathname);
  if (!permission || canOpen(pathname)) return <>{children}</>;
  return (
    <RequirePermission permission={permission}>{children}</RequirePermission>
  );
}

/** Says why some controls are missing; nothing if none are */
export function MissingPermissions({
  actions,
}: {
  actions: Array<[permission: AdminPermission, action: string]>;
}) {
  const { can } = usePermissions();
  const missing = actions.filter(([permission]) => !can(permission));
  if (missing.length === 0) return null;
  return (
    <p className="text-sm text-muted-foreground">
      Your admin account cannot{' '}
      {missing.map(([permission, action], index) => (
        <span key={permission}>
          {index > 0 && ', '}
          {action} (<code className="font-mono text-xs">{permission}</code>)
        </span>
      ))}
      . A super admin can grant this.
    </p>
  );
}
