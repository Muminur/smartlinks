'use client';

import { useEffect, useRef, useState, Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuthStore } from '@/stores/auth-store';
import { authApi } from '@/lib/api/auth';
import { restoreSession, type ApiError } from '@/lib/axios';
import { OAUTH_RETURN_KEY, safeReturnPath } from '@/lib/utils/safe-redirect';

const BANNED = 'This account has been suspended. Contact support if you think this is a mistake.';
const FAILED = 'Sign-in with that provider failed. Please try again.';

/** The codes the backend can send (controllers/oauth.controller.ts) */
const ERROR_MESSAGES: Record<string, string> = {
  oauth_denied: 'The sign-in request was cancelled.',
  no_code: 'The provider did not return an authorization code. Please try again.',
  invalid_state:
    'This sign-in attempt expired or was started in another browser. Please start again.',
  email_not_verified:
    'Your email address is not verified with the provider. Verify it there, then try again.',
  account_banned: BANNED,
  registration_closed:
    'Registration is closed at the moment, so no account could be created for you. If you already have an account, sign in with the email address or provider it was created with.',
  oauth_failed: FAILED,
};

function Panel({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-gray-900 via-blue-900 to-purple-900">
      <div className="mx-4 w-full max-w-md rounded-lg bg-white p-8 text-center text-gray-900 shadow-xl dark:bg-gray-800 dark:text-white">
        {children}
      </div>
    </div>
  );
}

const loading = (
  <Panel>
    <div
      role="status"
      aria-label="Completing sign in"
      className="mb-4 inline-block h-12 w-12 animate-spin rounded-full border-4 border-blue-500 border-t-transparent"
    />
    <h2 className="text-xl font-semibold">Completing Sign In</h2>
  </Panel>
);

/**
 * Where the backend sends the browser after Google/GitHub sign-in. The URL only
 * carries `status` or `error`; the access token is obtained with the refresh
 * cookie, never read from the URL.
 */
function OAuthCallbackContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [failure, setFailure] = useState<string | null>(null);
  // Run once: cleaning the URL changes searchParams, and dev mode runs effects twice
  const handled = useRef(false);

  useEffect(() => {
    if (handled.current) return;
    handled.current = true;

    const status = searchParams.get('status');
    const error = searchParams.get('error');
    // Drop the query (and anything an old link put there, such as a token)
    const cleanUrl = () => window.history.replaceState(null, '', window.location.pathname);

    if (error) {
      cleanUrl();
      setFailure(ERROR_MESSAGES[error] ?? FAILED);
      return;
    }

    if (status !== 'success') {
      cleanUrl();
      router.replace(useAuthStore.getState().token ? '/dashboard' : '/login');
      return;
    }

    const signIn = async () => {
      try {
        await restoreSession();
        const response = await authApi.getCurrentUser();
        if (!response.data?.user) throw new Error('No user in response');
        useAuthStore.getState().setUser(response.data.user);

        const returnTo = safeReturnPath(sessionStorage.getItem(OAUTH_RETURN_KEY));
        sessionStorage.removeItem(OAUTH_RETURN_KEY);
        router.replace(returnTo);
      } catch (caught) {
        const { status: httpStatus, code } = caught as Partial<ApiError>;
        if (code === 'ACCOUNT_BANNED') {
          useAuthStore.getState().logout();
          cleanUrl();
          setFailure(BANNED);
        } else if (httpStatus === 401) {
          router.replace('/login?reason=signin_incomplete');
        } else {
          // Transient: the query stays, so reloading tries again
          setFailure('We could not finish signing you in. Reload this page to try again.');
        }
      }
    };

    void signIn();
  }, [searchParams, router]);

  if (!failure) return loading;

  return (
    <Panel>
      <h2 className="mb-2 text-xl font-semibold">Sign In Failed</h2>
      <p role="alert" className="mb-6 text-gray-600 dark:text-gray-300">
        {failure}
      </p>
      <Link href="/login" className="font-semibold text-orange-600 hover:underline">
        Back to sign in
      </Link>
    </Panel>
  );
}

export default function OAuthCallbackPage() {
  return (
    <Suspense fallback={loading}>
      <OAuthCallbackContent />
    </Suspense>
  );
}
