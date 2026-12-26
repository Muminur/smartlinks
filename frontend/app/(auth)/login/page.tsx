'use client';

import { useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { FormInput } from '@/components/ui/FormInput';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { loginSchema, type LoginFormData } from '@/lib/validations/auth';
import { authApi } from '@/lib/api/auth';
import { OAUTH_RETURN_KEY, safeReturnPath } from '@/lib/utils/safe-redirect';
import { useAuthStore } from '@/stores/auth-store';
import { STORAGE_KEYS } from '@/lib/constants';
import { useIsInMaintenance, useIsRegistrationOpen } from '@/stores/site-settings-store';

/** Why the user was sent here (the `reason` query parameter) */
const REASONS: Record<string, { variant: 'info' | 'success' | 'error'; text: string }> = {
  session_expired: { variant: 'info', text: 'Your session has expired. Sign in to continue.' },
  signin_incomplete: { variant: 'info', text: 'Sign-in did not complete. Please sign in again.' },
  password_changed: {
    variant: 'success',
    text: 'Your password was changed and you were signed out everywhere. Sign in with the new password.',
  },
  password_reset: {
    variant: 'success',
    text: 'Your password was reset and you were signed out everywhere. Sign in with the new password.',
  },
  account_banned: {
    variant: 'error',
    text: 'This account has been suspended. Contact support if you think this is a mistake.',
  },
};

function LoginContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const { setUser, setToken } = useAuthStore();
  const inMaintenance = useIsInMaintenance();
  const registrationOpen = useIsRegistrationOpen();

  // Only follow same-site paths, never a full or protocol-relative URL
  const redirectTo = safeReturnPath(searchParams.get('redirect'));
  const verified = searchParams.get('verified');
  const notice = REASONS[searchParams.get('reason') ?? ''];

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(loginSchema),
    defaultValues: {
      email: '',
      password: '',
    },
  });

  const onSubmit = async (data: LoginFormData) => {
    setError(null);
    setIsLoading(true);

    try {
      const response = await authApi.login(data);

      if (response.success && response.data) {
        // Store user and token
        setUser(response.data.user);
        setToken(response.data.accessToken);

        // Store token in localStorage for axios interceptor
        localStorage.setItem(STORAGE_KEYS.AUTH_TOKEN, response.data.accessToken);

        // During maintenance only the admin console works: an administrator goes
        // there instead of to the maintenance page. Otherwise the dashboard or
        // the original destination.
        const toConsole =
          inMaintenance &&
          response.data.user.role === 'admin' &&
          !/^\/admin(\/|$)/.test(redirectTo);
        router.push(toConsole ? '/admin' : redirectTo);
      } else {
        setError(response.error?.message || 'Login failed. Please try again.');
      }
    } catch (err: unknown) {
      // The API client rejects with a plain { message, code, status } object
      const error = err as { message?: string };
      setError(
        error.message ||
          'An error occurred. Please try again.'
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleOAuthLogin = (provider: 'google' | 'github') => {
    const oauthUrl = authApi.getOAuthUrl(provider);
    sessionStorage.setItem(OAUTH_RETURN_KEY, redirectTo);
    window.location.href = oauthUrl;
  };

  return (
    <div className="relative bg-white dark:bg-gray-900 rounded-2xl shadow-2xl p-8 border border-gray-100 dark:border-gray-800 overflow-hidden backdrop-blur-sm">
      {/* Decorative gradient orbs */}
      <div className="absolute -top-24 -right-24 w-48 h-48 bg-gradient-to-br from-orange-400/20 to-amber-400/20 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute -bottom-16 -left-16 w-32 h-32 bg-gradient-to-tr from-orange-500/10 to-amber-500/10 rounded-full blur-2xl pointer-events-none" />

      <div className="relative z-10">
        <div className="mb-8">
          <h2 className="text-4xl font-black text-gray-900 dark:text-white tracking-tight">
            Welcome back
          </h2>
          <p className="mt-3 text-base text-gray-600 dark:text-gray-400 font-medium">
            Sign in to your account to continue
          </p>
        </div>

        {inMaintenance && (
          <Alert variant="warning" role="status" className="mb-6">
            The service is down for maintenance. Only administrators can use it until it is over.
          </Alert>
        )}

        {verified === 'true' && (
          <Alert variant="success" className="mb-6">
            <p>
              Your email has been verified successfully! You can now log in to
              your account.
            </p>
          </Alert>
        )}

        {notice && !error && (
          <Alert variant={notice.variant} className="mb-6">
            {notice.text}
          </Alert>
        )}

        {error && (
          <Alert variant="error" className="mb-6" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
          <FormInput
            {...register('email')}
            type="email"
            label="Email address"
            placeholder="you@example.com"
            error={errors.email?.message}
            icon={
              <svg
                className="h-5 w-5 text-gray-400"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M16 12a4 4 0 10-8 0 4 4 0 008 0zm0 0v1.5a2.5 2.5 0 005 0V12a9 9 0 10-9 9m4.5-1.206a8.959 8.959 0 01-4.5 1.207"
                />
              </svg>
            }
          />

          <PasswordInput
            {...register('password')}
            label="Password"
            placeholder="Enter your password"
            error={errors.password?.message}
          />

          <div className="flex justify-end">
            <Link
              href="/forgot-password"
              className="text-sm font-semibold text-orange-600 hover:text-orange-700 dark:text-orange-500 dark:hover:text-orange-400 transition-colors"
            >
              Forgot password?
            </Link>
          </div>

          <Button
            type="submit"
            size="lg"
            className="w-full h-12 bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 text-white font-semibold shadow-lg shadow-orange-500/30 hover:shadow-xl hover:shadow-orange-500/40 transition-all duration-300"
            isLoading={isLoading}
          >
            Sign in
          </Button>
        </form>

        <div className="mt-7">
          <div className="relative">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-gray-200 dark:border-gray-700" />
            </div>
            <div className="relative flex justify-center text-sm">
              <span className="px-3 bg-white dark:bg-gray-900 text-gray-500 dark:text-gray-400 font-medium">
                Or continue with
              </span>
            </div>
          </div>

          <div className="mt-6 grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => handleOAuthLogin('google')}
              disabled={isLoading}
              className="flex items-center justify-center gap-3 h-12 px-4 bg-white dark:bg-gray-800 border-2 border-gray-200 dark:border-gray-700 rounded-lg font-medium text-gray-700 dark:text-gray-300 hover:border-orange-300 dark:hover:border-orange-600 hover:shadow-md transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <svg className="h-5 w-5" viewBox="0 0 24 24">
                <path
                  d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                  fill="#4285F4"
                />
                <path
                  d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                  fill="#34A853"
                />
                <path
                  d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                  fill="#FBBC05"
                />
                <path
                  d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                  fill="#EA4335"
                />
              </svg>
              Google
            </button>

            <button
              type="button"
              onClick={() => handleOAuthLogin('github')}
              disabled={isLoading}
              className="flex items-center justify-center gap-3 h-12 px-4 bg-white dark:bg-gray-800 border-2 border-gray-200 dark:border-gray-700 rounded-lg font-medium text-gray-700 dark:text-gray-300 hover:border-orange-300 dark:hover:border-orange-600 hover:shadow-md transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <svg
                className="h-5 w-5"
                fill="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  fillRule="evenodd"
                  d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
                  clipRule="evenodd"
                />
              </svg>
              GitHub
            </button>
          </div>
        </div>

        <p className="mt-8 text-center text-sm text-gray-600 dark:text-gray-400">
          {registrationOpen ? (
            <>
              Don&apos;t have an account?{' '}
              <Link
                href="/register"
                className="font-semibold text-orange-600 hover:text-orange-700 dark:text-orange-500 dark:hover:text-orange-400 transition-colors"
              >
                Sign up for free
              </Link>
            </>
          ) : (
            'Registration is closed at the moment. Existing accounts can sign in.'
          )}
        </p>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="bg-card rounded-lg shadow-xl p-8 flex items-center justify-center min-h-[400px]">
      <div className="text-muted-foreground">Loading...</div>
    </div>}>
      <LoginContent />
    </Suspense>
  );
}
