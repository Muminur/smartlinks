'use client';

import { useSyncExternalStore } from 'react';
import Script from 'next/script';

// Key and value written by components/landing/CookieConsent.tsx
const CONSENT_KEY = 'cookie-consent';
const CONSENT_ACCEPTED = 'accepted';
const CONSENT_POLL_MS = 1000;

// GA4 (G-), Google tag (GT-) and legacy Universal Analytics (UA-) ids
const GA_ID_PATTERN = /^(?:(?:G|GT)-[A-Z0-9]{4,20}|UA-\d{4,12}-\d{1,4})$/;

function readConsent(): string | null {
  try {
    return window.localStorage.getItem(CONSENT_KEY);
  } catch {
    // Storage can be blocked; treat that as "no consent"
    return null;
  }
}

function subscribeToConsent(onChange: () => void) {
  // `storage` only fires for changes made in other tabs, so poll until the
  // visitor has answered the banner in this one.
  const timer = window.setInterval(() => {
    if (readConsent() !== null) {
      window.clearInterval(timer);
      onChange();
    }
  }, CONSENT_POLL_MS);
  window.addEventListener('storage', onChange);

  return () => {
    window.clearInterval(timer);
    window.removeEventListener('storage', onChange);
  };
}

const getServerConsent = () => null;

/**
 * Loads gtag.js once the visitor has accepted cookies. Renders nothing when
 * `gaId` is missing or malformed, or when consent has not been given.
 */
export function GoogleAnalytics({ gaId }: { gaId?: string }) {
  const consent = useSyncExternalStore(subscribeToConsent, readConsent, getServerConsent);

  if (!gaId || !GA_ID_PATTERN.test(gaId) || consent !== CONSENT_ACCEPTED) {
    return null;
  }

  return (
    <>
      <Script
        id="google-analytics-src"
        src={`https://www.googletagmanager.com/gtag/js?id=${gaId}`}
        strategy="afterInteractive"
      />
      <Script id="google-analytics-init" strategy="afterInteractive">
        {`window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
gtag('js', new Date());
gtag('config', ${JSON.stringify(gaId)});`}
      </Script>
    </>
  );
}
