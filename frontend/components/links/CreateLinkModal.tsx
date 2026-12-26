'use client';

import React from 'react';
import Image from 'next/image';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  Link as LinkIcon,
  Loader2,
  Check,
  X,
  Eye,
  EyeOff,
  Info,
  Calendar,
  Hash,
  Lock,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button, Input, Label } from '@/components/ui';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  createLinkSchema,
  type CreateLinkFormData,
} from '@/lib/validations/link-validations';
import {
  useCreateLink,
  useCheckSlugAvailability,
  useGetLinkPreview,
} from '@/hooks/useLinks';
import { debounce } from '@/lib/utils';
import { isPlanRefusal } from '@/lib/plan-refusal';
import { PlanRefusalNotice, PlansLink } from '@/components/billing/PlanRefusalNotice';
import { usePlanFeature } from '@/hooks/usePlanFeature';
import { LinkDomainField } from './LinkDomainField';
import type { CreateLinkData } from '@/types';

/** "Pro, Business and Enterprise" */
const PLAN_NAMES = new Intl.ListFormat('en-GB', { style: 'long', type: 'conjunction' });

interface CreateLinkModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess?: (linkId: string) => void;
}

export function CreateLinkModal({
  open,
  onOpenChange,
  onSuccess,
}: CreateLinkModalProps) {
  const [step, setStep] = React.useState<'basic' | 'advanced'>('basic');
  const [showPassword, setShowPassword] = React.useState(false);
  // Known to be missing from the plan in force: the server would refuse the link
  const passwords = usePlanFeature('passwordProtection');
  const hasNoPasswords = passwords.included === false;
  const [customSlugStatus, setCustomSlugStatus] = React.useState<
    'idle' | 'checking' | 'available' | 'unavailable'
  >('idle');
  const [urlMetadata, setUrlMetadata] = React.useState<{
    title?: string;
    description?: string;
    image?: string;
    favicon?: string;
  } | null>(null);

  // A refusal by the plan is shown in this dialog, above its buttons
  const createMutation = useCreateLink({ showsPlanRefusal: true });
  const planRefusal = isPlanRefusal(createMutation.error)
    ? (createMutation.error as { message?: string }).message
    : undefined;
  // A mutation's mutateAsync stays the same function for the life of the dialog
  const { mutateAsync: checkSlug } = useCheckSlugAvailability();
  const { mutateAsync: fetchPreview } = useGetLinkPreview();

  const {
    register,
    handleSubmit,
    control,
    getValues,
    setValue,
    formState: { errors },
    reset,
  } = useForm<CreateLinkFormData>({
    resolver: zodResolver(createLinkSchema),
    defaultValues: {
      tags: [],
    },
  });

  const [originalUrl, customSlug, hasPassword] = useWatch({
    control,
    name: ['originalUrl', 'customSlug', 'password'],
  });

  // Debounced slug availability check
  const checkSlugDebounced = React.useMemo(
    () =>
      debounce(((slug: string) => {
        if (!slug || typeof slug !== 'string' || slug.length < 3) {
          setCustomSlugStatus('idle');
          return;
        }

        setCustomSlugStatus('checking');
        checkSlug(slug).then((result) => {
          setCustomSlugStatus(result.available ? 'available' : 'unavailable');
        }).catch(() => {
          setCustomSlugStatus('idle');
        });
      }) as (...args: unknown[]) => unknown, 500),
    [checkSlug]
  );

  // Watch custom slug and check availability
  React.useEffect(() => {
    if (customSlug) {
      checkSlugDebounced(customSlug);
    } else {
      setCustomSlugStatus('idle');
    }
  }, [customSlug, checkSlugDebounced]);

  // Fetch URL metadata when URL changes
  React.useEffect(() => {
    if (originalUrl && originalUrl.length > 10) {
      const timeoutId = setTimeout(async () => {
        try {
          const metadata = await fetchPreview(originalUrl);
          setUrlMetadata(metadata);

          // Auto-fill title if empty
          if (metadata.title && !getValues('title')) {
            setValue('title', metadata.title);
          }
        } catch {
          // Silently fail
        }
      }, 1000);

      return () => clearTimeout(timeoutId);
    }
    return undefined;
  }, [originalUrl, setValue, getValues, fetchPreview]);

  const onSubmit = async (data: CreateLinkFormData) => {
    // Clean form data before sending - remove empty strings and NaN values
    const cleanData: Record<string, unknown> = {
      originalUrl: data.originalUrl,
    };

    if (data.domain) {
      cleanData.domain = data.domain;
    }
    if (data.customSlug && data.customSlug.trim() !== '') {
      cleanData.customSlug = data.customSlug.trim();
    }
    if (data.title && data.title.trim() !== '') {
      cleanData.title = data.title.trim();
    }
    if (data.description && data.description.trim() !== '') {
      cleanData.description = data.description.trim();
    }
    if (data.expiresAt && data.expiresAt !== '') {
      cleanData.expiresAt = data.expiresAt;
    }
    if (data.maxClicks && !isNaN(data.maxClicks) && data.maxClicks > 0) {
      cleanData.maxClicks = data.maxClicks;
    }
    if (data.password && data.password.trim() !== '') {
      cleanData.password = data.password.trim();
    }

    createMutation.mutate(cleanData as unknown as CreateLinkData, {
      onSuccess: ({ link }) => {
        reset();
        setStep('basic');
        setUrlMetadata(null);
        onOpenChange(false);
        onSuccess?.(link._id);
      },
    });
  };

  const handleClose = () => {
    reset();
    setStep('basic');
    setUrlMetadata(null);
    setCustomSlugStatus('idle');
    createMutation.reset();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Create Short Link</DialogTitle>
          <DialogDescription>
            {step === 'basic'
              ? 'Enter the URL you want to shorten'
              : 'Customize your short link with advanced options'}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
          {step === 'basic' ? (
            <>
              {/* Original URL */}
              <div className="space-y-2">
                <Label htmlFor="originalUrl">
                  Destination URL <span className="text-destructive">*</span>
                </Label>
                <div className="relative">
                  <LinkIcon className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    id="originalUrl"
                    type="url"
                    placeholder="https://example.com/very-long-url"
                    {...register('originalUrl')}
                    className="pl-10"
                    autoFocus
                  />
                </div>
                {errors.originalUrl && (
                  <p className="text-sm text-destructive">
                    {errors.originalUrl.message}
                  </p>
                )}
              </div>

              {/* URL Metadata Preview */}
              {urlMetadata && (
                <div className="rounded-lg border bg-muted/50 p-4">
                  <div className="flex gap-3">
                    {urlMetadata.favicon && (
                      // The icon is on the destination's own server: the browser
                      // loads it from there, not through this app's image optimizer
                      <Image
                        src={urlMetadata.favicon}
                        alt=""
                        width={40}
                        height={40}
                        unoptimized
                        className="h-10 w-10 rounded"
                      />
                    )}
                    <div className="flex-1 space-y-1">
                      <div className="font-medium">
                        {urlMetadata.title || 'No title found'}
                      </div>
                      {urlMetadata.description && (
                        <div className="text-sm text-muted-foreground line-clamp-2">
                          {urlMetadata.description}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Domain */}
              <Controller
                control={control}
                name="domain"
                render={({ field }) => (
                  <LinkDomainField value={field.value ?? ''} onChange={field.onChange} />
                )}
              />

              {/* Custom Slug */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor="customSlug">
                    Custom Slug (Optional)
                  </Label>
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Info className="h-4 w-4 text-muted-foreground" />
                      </TooltipTrigger>
                      <TooltipContent>
                        <p className="max-w-xs text-sm">
                          Create a custom short URL. Leave empty for auto-generated slug.
                        </p>
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                </div>
                <div className="relative">
                  <Input
                    id="customSlug"
                    type="text"
                    placeholder="my-custom-slug"
                    {...register('customSlug')}
                  />
                  {customSlugStatus !== 'idle' && (
                    <div className="absolute right-3 top-3">
                      {customSlugStatus === 'checking' && (
                        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                      )}
                      {customSlugStatus === 'available' && (
                        <Check className="h-4 w-4 text-green-500" />
                      )}
                      {customSlugStatus === 'unavailable' && (
                        <X className="h-4 w-4 text-destructive" />
                      )}
                    </div>
                  )}
                </div>
                {errors.customSlug && (
                  <p className="text-sm text-destructive">
                    {errors.customSlug.message}
                  </p>
                )}
                {customSlugStatus === 'unavailable' && (
                  <p className="text-sm text-destructive">
                    This slug is already taken
                  </p>
                )}
              </div>

              {/* Title */}
              <div className="space-y-2">
                <Label htmlFor="title">Title (Optional)</Label>
                <Input
                  id="title"
                  type="text"
                  placeholder="My awesome link"
                  {...register('title')}
                />
                {errors.title && (
                  <p className="text-sm text-destructive">{errors.title.message}</p>
                )}
              </div>
            </>
          ) : (
            <>
              {/* Description */}
              <div className="space-y-2">
                <Label htmlFor="description">Description (Optional)</Label>
                <textarea
                  id="description"
                  rows={3}
                  placeholder="Add a description for this link"
                  {...register('description')}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                />
                {errors.description && (
                  <p className="text-sm text-destructive">
                    {errors.description.message}
                  </p>
                )}
              </div>

              {/* Expiration Date */}
              <div className="space-y-2">
                <Label htmlFor="expiresAt" className="flex items-center gap-2">
                  <Calendar className="h-4 w-4" />
                  Expiration Date (Optional)
                </Label>
                <Input
                  id="expiresAt"
                  type="datetime-local"
                  {...register('expiresAt')}
                />
                {errors.expiresAt && (
                  <p className="text-sm text-destructive">
                    {errors.expiresAt.message}
                  </p>
                )}
              </div>

              {/* Max Clicks */}
              <div className="space-y-2">
                <Label htmlFor="maxClicks" className="flex items-center gap-2">
                  <Hash className="h-4 w-4" />
                  Maximum Clicks (Optional)
                </Label>
                <Input
                  id="maxClicks"
                  type="number"
                  placeholder="1000"
                  {...register('maxClicks', { valueAsNumber: true })}
                />
                {errors.maxClicks && (
                  <p className="text-sm text-destructive">
                    {errors.maxClicks.message}
                  </p>
                )}
              </div>

              {/* Password Protection */}
              <div className="space-y-2">
                <Label htmlFor="password" className="flex items-center gap-2">
                  <Lock className="h-4 w-4" />
                  Password Protection (Optional)
                </Label>
                <div className="relative">
                  <Input
                    id="password"
                    type={showPassword ? 'text' : 'password'}
                    placeholder="Enter password"
                    disabled={hasNoPasswords}
                    aria-describedby={hasNoPasswords ? 'password-plan-note' : undefined}
                    {...register('password')}
                  />
                  {hasPassword && (
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-3"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4 text-muted-foreground" />
                      ) : (
                        <Eye className="h-4 w-4 text-muted-foreground" />
                      )}
                    </button>
                  )}
                </div>
                {hasNoPasswords && (
                  <p id="password-plan-note" className="text-sm text-muted-foreground">
                    Password protection is not included in your plan.
                    {passwords.availableIn.length > 0 &&
                      ` It comes with ${PLAN_NAMES.format(passwords.availableIn)}.`}{' '}
                    <PlansLink className="text-foreground" />
                  </p>
                )}
                {errors.password && (
                  <p className="text-sm text-destructive">
                    {errors.password.message}
                  </p>
                )}
              </div>

            </>
          )}

          {planRefusal && <PlanRefusalNotice message={planRefusal} />}

          {/* Form Actions */}
          <div className="flex justify-between gap-3">
            {step === 'basic' ? (
              <>
                <Button type="button" variant="outline" onClick={handleClose}>
                  Cancel
                </Button>
                <div className="flex gap-2">
                  <Button
                    type="submit"
                    disabled={
                      createMutation.isPending ||
                      customSlugStatus === 'unavailable' ||
                      customSlugStatus === 'checking'
                    }
                  >
                    {createMutation.isPending && (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    )}
                    Create Link
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setStep('advanced')}
                  >
                    Advanced Options
                  </Button>
                </div>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setStep('basic')}
                >
                  Back
                </Button>
                <Button
                  type="submit"
                  disabled={
                    createMutation.isPending ||
                    customSlugStatus === 'unavailable' ||
                    customSlugStatus === 'checking'
                  }
                >
                  {createMutation.isPending && (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  )}
                  Create Link
                </Button>
              </>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
