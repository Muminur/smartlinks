import { Suspense, type ReactNode } from 'react';
import type { Metadata } from 'next';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';

export const metadata: Metadata = {
  title: 'Admin - ShortLinks',
  robots: { index: false, follow: false },
};

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <AdminGuard>
      <AdminShell>
        {/* The lists read their filters from the URL (useSearchParams) */}
        <Suspense>{children}</Suspense>
      </AdminShell>
    </AdminGuard>
  );
}
