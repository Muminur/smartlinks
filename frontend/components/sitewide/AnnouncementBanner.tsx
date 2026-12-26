'use client';

import { Megaphone, X } from 'lucide-react';
import { useSiteSettingsStore } from '@/stores/site-settings-store';
import { cn } from '@/lib/utils';

/**
 * The operator's announcement, as plain text, until the visitor closes it. A
 * closed announcement stays closed in this browser; a new text is shown again.
 */
export function AnnouncementBanner({ className }: { className?: string }) {
  const announcement = useSiteSettingsStore((state) => state.settings?.announcement ?? '');
  const dismissed = useSiteSettingsStore((state) => state.dismissedAnnouncement);
  const dismiss = useSiteSettingsStore((state) => state.dismissAnnouncement);

  if (!announcement || announcement === dismissed) return null;

  return (
    <div
      role="region"
      aria-label="Announcement"
      className={cn(
        'flex items-start gap-3 bg-blue-600 px-4 py-3 text-sm text-white sm:px-6',
        className
      )}
    >
      <Megaphone className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <p className="min-w-0 flex-1 whitespace-pre-line break-words">{announcement}</p>
      <button
        type="button"
        onClick={() => dismiss(announcement)}
        aria-label="Dismiss announcement"
        className="-my-1.5 -mr-2 flex h-8 w-8 shrink-0 items-center justify-center rounded hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
