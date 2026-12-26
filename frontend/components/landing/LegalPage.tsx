import Link from 'next/link';
import { APP_NAME } from '@/lib/constants';
import { AnnouncementBanner } from '@/components/sitewide/AnnouncementBanner';

export function LegalPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-background">
      <AnnouncementBanner />
      <main id="main-content" className="mx-auto max-w-2xl px-4 py-12 sm:px-6">
        <Link href="/" className="text-sm font-medium text-primary hover:underline">
          ← {APP_NAME} home
        </Link>
        <h1 className="mt-6 text-3xl font-bold text-foreground">{title}</h1>
        <div className="mt-6 space-y-4 leading-relaxed text-muted-foreground [&_a]:text-primary [&_a]:underline [&_h2]:pt-4 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-foreground [&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:pl-6">
          {children}
        </div>
        <p className="mt-10 border-t border-border pt-6 text-sm text-muted-foreground">
          This page describes how the software behaves. The operator of this site is responsible
          for its legal terms.
        </p>
      </main>
    </div>
  );
}
