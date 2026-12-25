import { Suspense, type ReactNode } from 'react';

export default function SupportLayout({ children }: { children: ReactNode }) {
  // The ticket list reads its page and filter from the URL (useSearchParams)
  return <Suspense>{children}</Suspense>;
}
