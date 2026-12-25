import type { Metadata } from 'next';
import Link from 'next/link';
import { LegalPage } from '@/components/landing/LegalPage';
import { APP_NAME } from '@/lib/constants';

export const metadata: Metadata = {
  title: `Privacy - ${APP_NAME}`,
};

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy">
      <p>What {APP_NAME} stores, and why.</p>

      <h2>Your account</h2>
      <ul>
        <li>Your name and email address.</li>
        <li>
          Your password, stored only as a one-way hash. If you sign in with Google or GitHub, the
          name, email address and profile picture that service returns.
        </li>
        <li>
          Your plan, usage counts, whether your email is verified, when you last signed in, and the
          tokens used to keep you signed in, verify your email or reset your password.
        </li>
        <li>
          If you buy a paid plan, records of the payment. Payments are handled through 2Checkout.
        </li>
      </ul>

      <h2>Your links</h2>
      <p>
        The destination address, short code, and whatever you add: title, description, tags,
        expiry, click limit and password (hashed). Links can also be created without an account.
        The server fetches the destination page to read its title, description and image.
      </p>

      <h2>When someone opens a short link</h2>
      <p>For each counted click the database records:</p>
      <ul>
        <li>the time;</li>
        <li>a shortened, one-way hash of the IP address, not the address itself;</li>
        <li>an approximate location looked up from the IP address;</li>
        <li>device type, operating system and browser;</li>
        <li>the page the visitor came from, if the browser sends it;</li>
        <li>campaign (UTM) tags in the link.</li>
      </ul>
      <p>
        The owner of the link sees statistics built from these records. The database is configured
        to delete click records after two years.
      </p>

      <h2>Server logs</h2>
      <p>
        The server logs requests, which can include the IP address, browser user agent and the
        addresses involved. It also uses IP addresses to apply rate limits.
      </p>

      <h2>Performance measurements</h2>
      <p>
        Your browser may report page speed measurements, with the page path and browser user agent.
        The server keeps only the combined speed figures.
      </p>

      <h2>Analytics of this website</h2>
      <p>
        Google Analytics loads only if the site operator has turned it on and you have accepted
        cookies. See <Link href="/cookies">cookies and browser storage</Link>.
      </p>

      <h2>Deleting data</h2>
      <p>
        Deleting a link in the dashboard deactivates it; the link and its click records can remain
        in the database. Links with an expiry date are removed once it passes. There is no
        self-service account deletion, so ask the operator of this site. Operators and
        administrators can see account and link data.
      </p>
    </LegalPage>
  );
}
