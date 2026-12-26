import type { Metadata } from 'next';
import Link from 'next/link';
import { LegalPage } from '@/components/landing/LegalPage';
import { APP_NAME } from '@/lib/constants';

export const metadata: Metadata = {
  title: `Cookies and browser storage - ${APP_NAME}`,
};

export default function CookiesPage() {
  return (
    <LegalPage title="Cookies and browser storage">
      <h2>Sign-in cookie</h2>
      <p>
        When you sign in, the server sets a <code>refreshToken</code> cookie that scripts cannot
        read. It lasts up to seven days and is cleared when the server processes a sign-out.
      </p>

      <h2>Stored in your browser (local storage)</h2>
      <ul>
        <li>
          Your sign-in token and account details (<code>auth-token</code>,{' '}
          <code>auth-storage</code>).
        </li>
        <li>
          Theme and sidebar settings and link list filters (<code>ui-storage</code>,{' '}
          <code>link-storage</code>).
        </li>
        <li>
          Notifications and recent searches (<code>notification-storage</code>,{' '}
          <code>recent-searches</code>).
        </li>
        <li>
          Your answer to the cookie banner (<code>cookie-consent</code>).
        </li>
        <li>
          The announcement you closed, so that it is not shown again (
          <code>announcement-dismissed</code>).
        </li>
      </ul>
      <p>You can remove any of these by clearing this site&apos;s data in your browser.</p>

      <h2>Google Analytics</h2>
      <p>
        If the operator has turned on Google Analytics, it loads only after you choose “Accept All”
        in the cookie banner, and then sets its own cookies. If you decline or do not answer, it is
        not loaded.
      </p>
      <p>
        See also <Link href="/privacy">privacy</Link>.
      </p>
    </LegalPage>
  );
}
