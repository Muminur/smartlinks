'use client';

import { useState, Suspense } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { FormInput } from '@/components/ui/FormInput';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Label } from '@/components/ui/label';
import { Alert } from '@/components/ui/Alert';
import { registerSchema, type RegisterFormData } from '@/lib/validations/auth';
import { OAUTH_RETURN_KEY } from '@/lib/utils/safe-redirect';
import { authApi } from '@/lib/api/auth';
import { useIsRegistrationOpen, useSiteSettingsStore } from '@/stores/site-settings-store';

const CLOSED = 'Registration is closed at the moment.';

function RegisterForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  // What the server said when it refused a registration because none are accepted
  const [closedMessage, setClosedMessage] = useState<string | null>(null);
  const registrationOpen = useIsRegistrationOpen();
  const [success, setSuccess] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  const {
    register,
    control,
    handleSubmit,
    watch,
    formState: { errors },
  } = useForm<RegisterFormData>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      name: '',
      email: '',
      password: '',
      confirmPassword: '',
      agreedToTerms: false,
    },
  });

  const password = watch('password');

  const onSubmit = async (data: RegisterFormData) => {
    setError(null);
    setIsLoading(true);

    try {
      const response = await authApi.register({
        name: data.name,
        email: data.email,
        password: data.password,
      });

      if (response.success) {
        setSuccess(true);
        // Redirect to login page after 2 seconds
        setTimeout(() => {
          router.push('/login');
        }, 2000);
      } else {
        setError(response.error?.message || 'Registration failed. Please try again.');
      }
    } catch (err: unknown) {
      // The API client rejects with a plain { message, code, status } object
      const error = err as { message?: string; code?: string };
      if (error.code === 'REGISTRATION_CLOSED') {
        setClosedMessage(error.message || CLOSED);
        // The rest of the site should stop inviting people too
        useSiteSettingsStore.getState().requestRefresh();
      } else {
        setError(error.message || 'An error occurred. Please try again.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleOAuthRegister = (provider: 'google' | 'github') => {
    const oauthUrl = authApi.getOAuthUrl(provider);
    sessionStorage.removeItem(OAUTH_RETURN_KEY);
    window.location.href = oauthUrl;
  };

  if (success) {
    return (
      <div className="relative bg-white dark:bg-gray-900 rounded-2xl shadow-2xl p-8 border border-gray-100 dark:border-gray-800 overflow-hidden">
        {/* Success celebration background */}
        <div className="absolute inset-0 bg-gradient-to-br from-green-50 to-emerald-50 dark:from-green-950/20 dark:to-emerald-950/20 pointer-events-none" />

        <div className="relative z-10">
          <div className="text-center">
            <div className="mx-auto flex items-center justify-center h-20 w-20 rounded-full bg-gradient-to-br from-green-500 to-emerald-600 mb-6 shadow-lg shadow-green-500/30">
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
            <h3 className="text-2xl font-black text-gray-900 dark:text-white mb-3">Account created successfully!</h3>
            <p className="text-base text-gray-700 dark:text-gray-300 mb-2">
              You can sign in now. Check your inbox for a verification email to
              confirm your address.
            </p>
            <p className="text-sm text-gray-600 dark:text-gray-400 font-medium">
              Redirecting to login page...
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (closedMessage || !registrationOpen) {
    return (
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-2xl p-8 border border-gray-100 dark:border-gray-800">
        <h2 className="text-3xl font-black text-gray-900 dark:text-white tracking-tight">
          Registration is closed
        </h2>
        <p className="mt-4 text-base text-gray-700 dark:text-gray-300">{closedMessage ?? CLOSED}</p>
        <p className="mt-2 text-base text-gray-700 dark:text-gray-300">
          New accounts cannot be created, by email or with Google or GitHub. If you already have
          an account, you can sign in as before.
        </p>
        <p className="mt-8">
          <Link
            href="/login"
            className="font-semibold text-orange-600 hover:text-orange-700 dark:text-orange-500 dark:hover:text-orange-400 transition-colors"
          >
            Sign in
          </Link>
        </p>
      </div>
    );
  }

  return (
    <div className="relative bg-white dark:bg-gray-900 rounded-2xl shadow-2xl p-8 border border-gray-100 dark:border-gray-800 overflow-hidden backdrop-blur-sm">
      {/* Decorative gradient orbs */}
      <div className="absolute -top-24 -right-24 w-48 h-48 bg-gradient-to-br from-orange-400/20 to-amber-400/20 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute -bottom-16 -left-16 w-32 h-32 bg-gradient-to-tr from-orange-500/10 to-amber-500/10 rounded-full blur-2xl pointer-events-none" />

      <div className="relative z-10">
        <div className="mb-8">
          <h2 className="text-4xl font-black text-gray-900 dark:text-white tracking-tight">Create an account</h2>
          <p className="mt-3 text-base text-gray-600 dark:text-gray-400 font-medium">
            Start shortening URLs and tracking analytics
          </p>
        </div>

        {error && (
          <Alert variant="error" className="mb-6" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <FormInput
            {...register('name')}
            type="text"
            label="Full name"
            placeholder="John Doe"
            error={errors.name?.message}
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
                  d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"
                />
              </svg>
            }
          />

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
            placeholder="Create a strong password"
            error={errors.password?.message}
            showStrength={true}
            value={password}
          />

          <PasswordInput
            {...register('confirmPassword')}
            label="Confirm password"
            placeholder="Re-enter your password"
            error={errors.confirmPassword?.message}
          />

          <div className="flex items-start space-x-2 pt-2">
            <Controller
              control={control}
              name="agreedToTerms"
              render={({ field, fieldState }) => (
                <Checkbox
                  id="agreedToTerms"
                  ref={field.ref}
                  checked={field.value}
                  onCheckedChange={(checked) => field.onChange(checked === true)}
                  onBlur={field.onBlur}
                  aria-invalid={fieldState.invalid}
                  aria-describedby={fieldState.error ? 'agreedToTerms-error' : undefined}
                  className="mt-1"
                />
              )}
            />
            <Label htmlFor="agreedToTerms" className="text-sm font-medium leading-relaxed text-gray-700 dark:text-gray-300 peer-disabled:cursor-not-allowed peer-disabled:opacity-70">
              I agree to the{' '}
              <Link
                href="/terms"
                className="text-orange-600 hover:text-orange-700 dark:text-orange-500 dark:hover:text-orange-400 underline font-semibold"
                target="_blank"
              >
                Terms of Service
              </Link>{' '}
              and{' '}
              <Link
                href="/privacy"
                className="text-orange-600 hover:text-orange-700 dark:text-orange-500 dark:hover:text-orange-400 underline font-semibold"
                target="_blank"
              >
                Privacy Policy
              </Link>
            </Label>
          </div>
          {errors.agreedToTerms && (
            <p id="agreedToTerms-error" role="alert" className="text-sm text-red-600 dark:text-red-400 mt-1">
              {errors.agreedToTerms.message}
            </p>
          )}

          <div className="pt-2">
            <Button
              type="submit"
              size="lg"
              className="w-full h-12 bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 text-white font-semibold shadow-lg shadow-orange-500/30 hover:shadow-xl hover:shadow-orange-500/40 transition-all duration-300"
              isLoading={isLoading}
            >
              Create account
            </Button>
          </div>
        </form>

        <div className="mt-7">
          <div className="relative">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-gray-200 dark:border-gray-700" />
            </div>
            <div className="relative flex justify-center text-sm">
              <span className="px-3 bg-white dark:bg-gray-900 text-gray-500 dark:text-gray-400 font-medium">
                Or register with
              </span>
            </div>
          </div>

          <div className="mt-6 grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => handleOAuthRegister('google')}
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
              onClick={() => handleOAuthRegister('github')}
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
          Already have an account?{' '}
          <Link
            href="/login"
            className="font-semibold text-orange-600 hover:text-orange-700 dark:text-orange-500 dark:hover:text-orange-400 transition-colors"
          >
            Sign in
          </Link>
        </p>
      </div>
    </div>
  );
}

function LoadingFallback() {
  return (
    <div className="bg-card rounded-lg shadow-xl p-8">
      <div className="animate-pulse">
        <div className="h-8 bg-muted rounded w-3/4 mb-4"></div>
        <div className="h-4 bg-muted rounded w-1/2 mb-8"></div>
        <div className="space-y-4">
          <div className="h-10 bg-muted rounded"></div>
          <div className="h-10 bg-muted rounded"></div>
          <div className="h-10 bg-muted rounded"></div>
          <div className="h-10 bg-muted rounded"></div>
        </div>
      </div>
    </div>
  );
}

export default function RegisterPage() {
  return (
    <Suspense fallback={<LoadingFallback />}>
      <RegisterForm />
    </Suspense>
  );
}
