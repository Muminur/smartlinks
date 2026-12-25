import type { Metadata } from 'next';
import Link from 'next/link';
import { LegalPage } from '@/components/landing/LegalPage';
import { APP_NAME } from '@/lib/constants';

export const metadata: Metadata = {
  title: `Acceptable use - ${APP_NAME}`,
};

export default function TermsPage() {
  return (
    <LegalPage title="Acceptable use">
      <h2>What you must not do</h2>
      <p>Do not use {APP_NAME} to create or share links that lead to or support:</p>
      <ul>
        <li>malware or other harmful software;</li>
        <li>phishing or other attempts to deceive people into giving up information or money;</li>
        <li>spam;</li>
        <li>anything illegal.</li>
      </ul>

      <h2>Moderation</h2>
      <p>Administrators can review and flag links, and links may be disabled or removed.</p>

      <h2>Limits</h2>
      <p>
        Rate limits apply to requests, and your plan sets quotas such as how many links you can
        create and how many clicks are covered.
      </p>

      <h2>No warranty</h2>
      <p>The service is provided as it is. Short links can stop working.</p>

      <p>
        See also <Link href="/privacy">privacy</Link>.
      </p>
    </LegalPage>
  );
}
