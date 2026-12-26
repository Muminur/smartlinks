'use client';

import React from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { DNSConfigGuide } from './DNSConfigGuide';
import { HttpFileGuide } from './HttpFileGuide';
import { MetaTagGuide } from './MetaTagGuide';
import { RequestRefusal } from '@/components/billing/PlanRefusalNotice';
import { useAddDomain } from '@/hooks/useDomains';
import type { Domain } from '@/lib/api/domains';
import { ChevronLeft, ChevronRight, Globe, Shield, CheckCircle2 } from 'lucide-react';
import { cn } from '@/lib/utils';

const domainSchema = z.object({
  domain: z
    .string()
    .min(1, 'Domain is required')
    .regex(
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/i,
      'Invalid domain format'
    ),
  verificationMethod: z.enum(['dns', 'http', 'meta']),
});

type DomainFormData = z.infer<typeof domainSchema>;

interface AddDomainWizardProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess?: () => void;
}

export function AddDomainWizard({ open, onOpenChange, onSuccess }: AddDomainWizardProps) {
  const [step, setStep] = React.useState(1);
  const [createdDomain, setCreatedDomain] = React.useState<Domain | null>(null);

  const addMutation = useAddDomain();

  const form = useForm<DomainFormData>({
    resolver: zodResolver(domainSchema),
    defaultValues: {
      domain: '',
      verificationMethod: 'dns',
    },
  });

  const verificationMethod = useWatch({ control: form.control, name: 'verificationMethod' });

  const handleSubmit = async (data: DomainFormData) => {
    try {
      const domain = await addMutation.mutateAsync(data);
      setCreatedDomain(domain);
      setStep(3);
    } catch {
      // The refusal is shown above the buttons
    }
  };

  const handleClose = () => {
    setStep(1);
    setCreatedDomain(null);
    form.reset();
    addMutation.reset();
    onOpenChange(false);
  };

  const handleFinish = () => {
    handleClose();
    onSuccess?.();
  };

  const nextStep = () => {
    if (step === 1) {
      form.trigger('domain').then((isValid) => {
        if (isValid) setStep(2);
      });
    } else if (step === 2) {
      form.handleSubmit(handleSubmit)();
    }
  };

  const prevStep = () => {
    if (step > 1) setStep(step - 1);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-2xl font-bold">Add Custom Domain</DialogTitle>
          <DialogDescription>
            Follow these steps to connect your custom domain
          </DialogDescription>
        </DialogHeader>

        {/* Progress Steps */}
        <div className="flex items-center justify-between py-6">
          {[
            { num: 1, label: 'Domain', icon: Globe },
            { num: 2, label: 'Verification', icon: Shield },
            { num: 3, label: 'Setup', icon: CheckCircle2 },
          ].map(({ num, label, icon: Icon }) => (
            <React.Fragment key={num}>
              <div className="flex flex-col items-center gap-2">
                <div
                  className={cn(
                    'flex h-12 w-12 items-center justify-center rounded-full border-2 transition-all duration-300',
                    step >= num
                      ? 'border-purple-500 bg-purple-500 text-white shadow-lg shadow-purple-500/50'
                      : 'border-gray-300 bg-background text-muted-foreground'
                  )}
                >
                  <Icon className="h-5 w-5" />
                </div>
                <span
                  className={cn(
                    'text-sm font-medium',
                    step >= num ? 'text-purple-600' : 'text-muted-foreground'
                  )}
                >
                  {label}
                </span>
              </div>
              {num < 3 && (
                <div
                  className={cn(
                    'h-0.5 flex-1 transition-all duration-300',
                    step > num ? 'bg-purple-500' : 'bg-gray-300'
                  )}
                />
              )}
            </React.Fragment>
          ))}
        </div>

        <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-6">
          {/* Step 1: Enter Domain */}
          {step === 1 && (
            <div className="space-y-4">
              <div className="rounded-lg border border-purple-500/20 bg-purple-500/5 p-6">
                <h3 className="text-lg font-semibold mb-4">Enter Your Domain</h3>
                <div className="space-y-2">
                  <Label htmlFor="domain">Domain Name</Label>
                  <Input
                    id="domain"
                    placeholder="example.com"
                    {...form.register('domain')}
                    variant={form.formState.errors.domain ? 'error' : 'default'}
                    className="text-lg"
                  />
                  {form.formState.errors.domain && (
                    <p className="text-sm text-red-600">
                      {form.formState.errors.domain.message}
                    </p>
                  )}
                  <p className="text-sm text-muted-foreground">
                    Enter the domain you want to use for your short links (e.g., links.yourbrand.com)
                  </p>
                </div>
              </div>

              <div className="rounded-lg border border-blue-500/20 bg-blue-500/5 p-4">
                <p className="text-sm text-blue-700 dark:text-blue-300">
                  <strong>Note:</strong> You&apos;ll need access to your domain&apos;s DNS settings or its web server to complete verification.
                </p>
              </div>
            </div>
          )}

          {/* Step 2: Choose Verification Method */}
          {step === 2 && (
            <div className="space-y-4">
              <div className="rounded-lg border border-purple-500/20 bg-purple-500/5 p-6">
                <h3 className="text-lg font-semibold mb-4">Choose Verification Method</h3>
                <RadioGroup
                  value={verificationMethod}
                  onValueChange={(value) =>
                    form.setValue('verificationMethod', value as DomainFormData['verificationMethod'])
                  }
                  className="space-y-3"
                >
                  <div className="flex items-start space-x-3 rounded-lg border p-4 hover:bg-accent transition-colors">
                    <RadioGroupItem value="dns" id="dns" className="mt-1" />
                    <div className="flex-1">
                      <Label htmlFor="dns" className="text-base font-semibold cursor-pointer">
                        DNS Verification (Recommended)
                      </Label>
                      <p className="text-sm text-muted-foreground mt-1">
                        Add DNS records to verify domain ownership. Works with any hosting provider.
                      </p>
                    </div>
                  </div>

                  <div className="flex items-start space-x-3 rounded-lg border p-4 hover:bg-accent transition-colors">
                    <RadioGroupItem value="http" id="http" className="mt-1" />
                    <div className="flex-1">
                      <Label htmlFor="http" className="text-base font-semibold cursor-pointer">
                        File Upload
                      </Label>
                      <p className="text-sm text-muted-foreground mt-1">
                        Serve a verification file from your web server.
                      </p>
                    </div>
                  </div>

                  <div className="flex items-start space-x-3 rounded-lg border p-4 hover:bg-accent transition-colors">
                    <RadioGroupItem value="meta" id="meta" className="mt-1" />
                    <div className="flex-1">
                      <Label htmlFor="meta" className="text-base font-semibold cursor-pointer">
                        Meta Tag
                      </Label>
                      <p className="text-sm text-muted-foreground mt-1">
                        Add a tag to the &lt;head&gt; of the home page that the domain serves.
                      </p>
                    </div>
                  </div>
                </RadioGroup>
              </div>
            </div>
          )}

          {/* Step 3: DNS Setup */}
          {step === 3 && createdDomain && (
            <div className="space-y-4">
              <div className="rounded-lg border border-green-500/20 bg-green-500/5 p-6">
                <div className="flex items-center gap-2 mb-4">
                  <CheckCircle2 className="h-5 w-5 text-green-600" />
                  <h3 className="text-lg font-semibold">Domain Added Successfully!</h3>
                </div>
                {createdDomain.verificationMethod === 'http' ? (
                  <HttpFileGuide domain={createdDomain} />
                ) : createdDomain.verificationMethod === 'meta' ? (
                  <MetaTagGuide domain={createdDomain} />
                ) : (
                  <>
                    <p className="text-sm text-muted-foreground mb-4">
                      Now configure your DNS records to complete verification.
                    </p>
                    <DNSConfigGuide domain={createdDomain} />
                  </>
                )}
              </div>

              {createdDomain.verificationMethod === 'dns' && (
                <div className="rounded-lg border border-yellow-500/20 bg-yellow-500/5 p-4">
                  <p className="text-sm text-yellow-700 dark:text-yellow-300">
                    <strong>DNS Propagation:</strong> It may take up to 24-48 hours for DNS changes
                    to propagate globally. You can verify your domain after making these changes.
                  </p>
                </div>
              )}

              <p className="text-sm text-muted-foreground">
                The domain is yours once it is verified. Until then it is not reserved: another
                account can add the same name and verify it first, and your entry is then removed.
              </p>
            </div>
          )}

          <RequestRefusal error={addMutation.error} fallback="Failed to add domain" />

          {/* Actions */}
          <div className="flex justify-between pt-4">
            {step > 1 && step < 3 ? (
              <Button type="button" variant="outline" onClick={prevStep}>
                <ChevronLeft className="mr-2 h-4 w-4" />
                Back
              </Button>
            ) : (
              <div />
            )}

            {step < 3 ? (
              <Button
                type="button"
                onClick={nextStep}
                isLoading={addMutation.isPending}
                className="bg-gradient-to-r from-purple-600 to-blue-600 hover:from-purple-700 hover:to-blue-700 text-white"
              >
                {step === 2 ? (
                  <>
                    Add Domain
                    <ChevronRight className="ml-2 h-4 w-4" />
                  </>
                ) : (
                  <>
                    Next
                    <ChevronRight className="ml-2 h-4 w-4" />
                  </>
                )}
              </Button>
            ) : (
              <Button
                type="button"
                onClick={handleFinish}
                className="bg-gradient-to-r from-green-600 to-teal-600 hover:from-green-700 hover:to-teal-700 text-white"
              >
                Done
              </Button>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
