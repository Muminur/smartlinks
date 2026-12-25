'use client';

import { useEffect, useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { authApi } from '@/lib/api/auth';
import { errorWithWait } from '@/lib/utils/format-wait';
import { useAuthStore } from '@/stores/auth-store';

function VerifyEmailContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get('token');

  const [status, setStatus] = useState<'verifying' | 'success' | 'error'>(
    'verifying'
  );
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [isResending, setIsResending] = useState(false);
  const [resendSuccess, setResendSuccess] = useState(false);
  const userEmail = useAuthStore((state) => state.user?.email);
  const [typedEmail, setTypedEmail] = useState<string | null>(null);
  const email = typedEmail ?? userEmail ?? '';

  useEffect(() => {
    if (!token) {
      setStatus('error');
      setErrorMessage('Invalid verification link. No token provided.');
      return;
    }

    const verifyEmail = async () => {
      try {
        const response = await authApi.verifyEmail({ token });

        if (response.success) {
          setStatus('success');
          // Redirect to login page after 3 seconds
          setTimeout(() => {
            router.push('/login?verified=true');
          }, 3000);
        } else {
          setStatus('error');
          setErrorMessage(
            response.error?.message || 'Email verification failed.'
          );
        }
      } catch (err: unknown) {
        // The API client rejects with a plain { message, code, status } object
        const error = err as { message?: string };
        setStatus('error');
        setErrorMessage(
          error.message ||
            'An error occurred during verification. The link may have expired.'
        );
      }
    };

    verifyEmail();
  }, [token, router]);

  const handleResendVerification = async () => {
    setIsResending(true);
    setResendSuccess(false);

    try {
      const response = await authApi.resendVerification(email.trim());

      if (response.success) {
        setResendSuccess(true);
      } else {
        alert(response.error?.message || 'Failed to resend verification email.');
      }
    } catch (err: unknown) {
      alert(errorWithWait(err, 'An error occurred. Please try again.'));
    } finally {
      setIsResending(false);
    }
  };

  return (
    <div className="relative bg-white dark:bg-gray-900 rounded-2xl shadow-2xl p-8 border border-gray-100 dark:border-gray-800 overflow-hidden backdrop-blur-sm">
      {/* Dynamic background based on status */}
      {status === 'verifying' && (
        <div className="absolute inset-0 bg-gradient-to-br from-blue-50 to-indigo-50 dark:from-blue-950/20 dark:to-indigo-950/20 pointer-events-none" />
      )}
      {status === 'success' && (
        <div className="absolute inset-0 bg-gradient-to-br from-green-50 to-emerald-50 dark:from-green-950/20 dark:to-emerald-950/20 pointer-events-none" />
      )}
      {status === 'error' && (
        <div className="absolute inset-0 bg-gradient-to-br from-red-50 to-rose-50 dark:from-red-950/20 dark:to-rose-950/20 pointer-events-none" />
      )}

      <div className="relative z-10 text-center">
        {status === 'verifying' && (
          <div>
            <div className="mx-auto flex items-center justify-center h-20 w-20 rounded-full bg-gradient-to-br from-blue-500 to-indigo-600 mb-6 shadow-lg shadow-blue-500/30">
              <svg
                className="animate-spin h-10 w-10 text-white"
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
              >
                <circle
                  className="opacity-25"
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="4"
                ></circle>
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                ></path>
              </svg>
            </div>
            <h2 className="text-3xl font-black text-gray-900 dark:text-white mb-3">
              Verifying your email
            </h2>
            <p className="text-base text-gray-600 dark:text-gray-400 font-medium">
              Please wait while we verify your email address...
            </p>
          </div>
        )}

        {status === 'success' && (
          <div>
            <div className="mx-auto flex items-center justify-center h-20 w-20 rounded-full bg-gradient-to-br from-green-500 to-emerald-600 mb-6 shadow-lg shadow-green-500/30 animate-bounce">
              <svg
                className="h-10 w-10 text-white"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={3}
                  d="M5 13l4 4L19 7"
                />
              </svg>
            </div>
            <h2 className="text-3xl font-black text-gray-900 dark:text-white mb-3">
              Email verified successfully!
            </h2>
            <p className="text-base text-gray-700 dark:text-gray-300 mb-6">
              Your email has been verified. You can now log in to your account.
            </p>
            <Alert variant="success" className="mb-6">
              Redirecting to login page in 3 seconds...
            </Alert>
            <div className="mt-6">
              <Link href="/login?verified=true">
                <Button
                  size="lg"
                  className="bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 text-white font-semibold shadow-lg shadow-orange-500/30 hover:shadow-xl hover:shadow-orange-500/40 transition-all duration-300"
                >
                  Go to Login
                </Button>
              </Link>
            </div>
          </div>
        )}

        {status === 'error' && (
          <div>
            <div className="mx-auto flex items-center justify-center h-20 w-20 rounded-full bg-gradient-to-br from-red-500 to-rose-600 mb-6 shadow-lg shadow-red-500/30">
              <svg
                className="h-10 w-10 text-white"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={3}
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </div>
            <h2 className="text-3xl font-black text-gray-900 dark:text-white mb-3">
              Verification failed
            </h2>
            <p className="text-base text-gray-700 dark:text-gray-300 mb-6">{errorMessage}</p>

            {resendSuccess && (
              <Alert variant="success" className="mb-6">
                If an unverified account exists for that address, we&apos;ve sent it a new verification
                link.
              </Alert>
            )}

            <div className="space-y-3">
              <input
                type="email"
                aria-label="Email address"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setTypedEmail(e.target.value)}
                className="w-full h-12 px-4 rounded-lg border-2 border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
              />
              <Button
                size="lg"
                disabled={!email.trim()}
                onClick={handleResendVerification}
                isLoading={isResending}
                className="w-full h-12 bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 text-white font-semibold shadow-lg shadow-orange-500/30 hover:shadow-xl hover:shadow-orange-500/40 transition-all duration-300"
              >
                Resend verification email
              </Button>
              <Link href="/login" className="block">
                <button className="w-full h-12 px-4 bg-white dark:bg-gray-800 border-2 border-gray-200 dark:border-gray-700 rounded-lg font-medium text-gray-700 dark:text-gray-300 hover:border-orange-300 dark:hover:border-orange-600 hover:shadow-md transition-all duration-200">
                  Back to Login
                </button>
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={<div className="bg-white rounded-lg shadow-xl p-8 flex items-center justify-center min-h-[400px]">
      <div className="text-gray-600">Loading...</div>
    </div>}>
      <VerifyEmailContent />
    </Suspense>
  );
}
