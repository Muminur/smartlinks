'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { format } from 'date-fns';
import { Monitor, Moon, Sun } from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/Button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { authApi } from '@/lib/api/auth';
import { navigation } from '@/lib/axios';
import { errorWithWait } from '@/lib/utils/format-wait';
import { useAuthStore } from '@/stores/auth-store';
import { useUIStore } from '@/stores/ui-store';
import type { User } from '@/types';

// Same rules as changePasswordSchema in backend/src/middleware/auth.validation.ts
const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required'),
    newPassword: z
      .string()
      .min(8, 'Password must be at least 8 characters long')
      .max(128, 'Password cannot exceed 128 characters')
      .regex(
        /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/,
        'Password must contain at least one uppercase letter, one lowercase letter, and one number'
      ),
    confirmPassword: z.string().min(1, 'Password confirmation is required'),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

type ChangePasswordValues = z.infer<typeof changePasswordSchema>;

type Status = { type: 'success' | 'error'; message: string } | null;

const THEMES = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
] as const;

function ProfileCard() {
  const storedUser = useAuthStore((state) => state.user);
  const [resend, setResend] = useState<Status>(null);
  const [isResending, setIsResending] = useState(false);

  const { data: freshUser, error } = useQuery({
    queryKey: ['current-user'],
    queryFn: async () => {
      const response = await authApi.getCurrentUser();
      return response.data?.user ?? null;
    },
  });

  const user = (freshUser ?? storedUser) as (User & { emailVerified?: boolean }) | null;

  const handleResend = async () => {
    if (!user) return;
    setResend(null);
    setIsResending(true);
    try {
      await authApi.resendVerification(user.email);
      setResend({
        type: 'success',
        message: `If ${user.email} still needs verifying, we have sent it a link.`,
      });
    } catch (err) {
      setResend({
        type: 'error',
        message: errorWithWait(err, 'Could not send the verification email.'),
      });
    } finally {
      setIsResending(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Profile</CardTitle>
        <CardDescription>Your account details. These cannot be edited here.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <Alert variant="error">
            Could not refresh your account details. What you see may be out of date.
          </Alert>
        )}
        <dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">Name</dt>
            <dd className="font-medium">{user?.name ?? '-'}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Email</dt>
            <dd className="break-all font-medium">{user?.email ?? '-'}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Plan</dt>
            <dd className="font-medium capitalize">{user?.plan?.type ?? '-'}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Member since</dt>
            <dd className="font-medium">
              {user?.createdAt ? format(new Date(user.createdAt), 'PP') : '-'}
            </dd>
          </div>
        </dl>

        {freshUser && (
          <div className="flex flex-wrap items-center gap-3 border-t pt-4">
            <span className="text-sm text-muted-foreground">Email verification</span>
            {user?.emailVerified ? (
              <Badge>Verified</Badge>
            ) : (
              <>
                <Badge variant="secondary">Not verified</Badge>
                <Button variant="outline" size="sm" onClick={handleResend} isLoading={isResending}>
                  Resend verification email
                </Button>
              </>
            )}
          </div>
        )}
        {resend && <Alert variant={resend.type}>{resend.message}</Alert>}
      </CardContent>
    </Card>
  );
}

function ChangePasswordCard() {
  const [status, setStatus] = useState<Status>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ChangePasswordValues>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
  });

  const onSubmit = async (values: ChangePasswordValues) => {
    setStatus(null);
    try {
      await authApi.changePassword(values);
      // Every session has ended, this one included: leave before anything 401s
      useAuthStore.getState().logout('password_changed');
      navigation.assign('/login?reason=password_changed');
    } catch (err) {
      setStatus({ type: 'error', message: errorWithWait(err, 'Could not change your password.') });
    }
  };

  return (
    <Card id="security">
      <CardHeader>
        <CardTitle>Change password</CardTitle>
        <CardDescription>
          Changing it signs you out on all devices. You have 5 attempts per 15 minutes.{' '}
          Signed up with Google or GitHub and never set a password? Use{' '}
          <Link href="/forgot-password" className="underline">
            forgot password
          </Link>{' '}
          to create one.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit(onSubmit)} className="max-w-md space-y-4" noValidate>
          {status && <Alert variant={status.type}>{status.message}</Alert>}
          <PasswordInput
            {...register('currentPassword')}
            label="Current password"
            autoComplete="current-password"
            error={errors.currentPassword?.message}
          />
          <PasswordInput
            {...register('newPassword')}
            label="New password"
            autoComplete="new-password"
            error={errors.newPassword?.message}
          />
          <PasswordInput
            {...register('confirmPassword')}
            label="Confirm new password"
            autoComplete="new-password"
            error={errors.confirmPassword?.message}
          />
          <Button type="submit" isLoading={isSubmitting}>
            Change password
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function AppearanceCard() {
  const { theme, setTheme } = useUIStore();

  return (
    <Card>
      <CardHeader>
        <CardTitle>Appearance</CardTitle>
        <CardDescription>Saved in this browser.</CardDescription>
      </CardHeader>
      <CardContent>
        <div role="group" aria-label="Theme" className="flex flex-wrap gap-2">
          {THEMES.map(({ value, label, icon: Icon }) => (
            <Button
              key={value}
              variant={theme === value ? 'default' : 'outline'}
              aria-pressed={theme === value}
              onClick={() => setTheme(value)}
            >
              <Icon className="h-4 w-4" />
              {label}
            </Button>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

export default function SettingsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold">Settings</h1>
        <p className="text-muted-foreground mt-1">Manage your account and preferences.</p>
      </div>
      <ProfileCard />
      <ChangePasswordCard />
      <AppearanceCard />
    </div>
  );
}
