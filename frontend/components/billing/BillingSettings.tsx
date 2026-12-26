'use client';

import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { CreditCard, ExternalLink, RefreshCw } from 'lucide-react';
import { z } from 'zod';
import { Alert } from '@/components/ui/Alert';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button, buttonVariants } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { EndedPlanNotice } from './EndedPlanNotice';
import {
  describeBillingError,
  formatBillingDate,
  formatPlanPrice,
  toHttpsUrl,
  type PaymentMethodMeta,
  type PaymentMethodResult,
  type Subscription,
} from '@/lib/api/billing';

export interface BillingSettingsProps {
  subscription: Subscription;
  onUpdatePaymentMethod: (meta: PaymentMethodMeta) => Promise<PaymentMethodResult>;
  /** Stops renewal; access continues until the end of the period */
  onCancelSubscription: (reason: string) => Promise<unknown>;
  onToggleAutoRenew: (enabled: boolean) => Promise<unknown>;
}

type DialogMode = 'disable' | 'enable' | 'cancel';

export interface AutoRenewDialogProps {
  mode: DialogMode;
  subscription: Subscription;
  /** Rejections are shown in the dialog, which stays open */
  onConfirm: (reason: string) => Promise<unknown>;
  onClose: () => void;
}

const selectClass =
  'flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm text-foreground shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50';

const dialogText = {
  disable: { title: 'Turn off auto-renew?', confirm: 'Turn off and cancel', keep: 'Keep auto-renew' },
  enable: { title: 'Turn on auto-renew?', confirm: 'Reactivate subscription', keep: 'Not now' },
  cancel: { title: 'Cancel your subscription?', confirm: 'Cancel subscription', keep: 'Keep subscription' },
};

/** Confirms cancelling or reactivating, the two actions behind auto-renew */
export function AutoRenewDialog({ mode, subscription, onConfirm, onClose }: AutoRenewDialogProps) {
  const [reason, setReason] = useState('');
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { title, confirm, keep } = dialogText[mode];
  const { planDetails, currentPlan } = subscription;
  const endDate = formatBillingDate(subscription.endDate);
  const planName = planDetails?.name ?? currentPlan;
  const price = planDetails ? ` at ${formatPlanPrice(planDetails)}` : '';

  const description =
    mode === 'enable'
      ? `This reactivates your ${planName} subscription. It renews automatically${price}${
          endDate ? `, next on ${endDate}` : ''
        }, until you cancel.`
      : `This cancels your ${planName} subscription, so it will not renew. You keep access until ${
          endDate ?? 'the date shown after you confirm'
        }; after that your account moves to the Free plan.`;

  const handleConfirm = async () => {
    setIsPending(true);
    setError(null);
    try {
      await onConfirm(reason.trim());
      onClose();
    } catch (cause) {
      setError(describeBillingError(cause).message);
      setIsPending(false);
    }
  };

  return (
    <AlertDialog open onOpenChange={(open) => !open && !isPending && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {mode === 'cancel' && (
          <div className="space-y-1.5">
            <Label htmlFor="cancel-reason">Why are you cancelling? (optional)</Label>
            <Input
              id="cancel-reason"
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              disabled={isPending}
            />
          </div>
        )}
        {error && (
          <Alert variant="error" role="alert">
            {error}
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>{keep}</AlertDialogCancel>
          <Button
            variant={mode === 'enable' ? 'default' : 'destructive'}
            onClick={handleConfirm}
            isLoading={isPending}
          >
            {confirm}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const CARD_BRANDS = ['Visa', 'Mastercard', 'American Express', 'Discover', 'JCB', 'Other'];
const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1);

const paymentMethodSchema = z
  .object({
    brand: z.enum(CARD_BRANDS, { error: 'Choose a card brand' }),
    last4: z.string().regex(/^\d{4}$/, 'Enter exactly the last 4 digits'),
    expiryMonth: z.number({ error: 'Choose a month' }).int().min(1).max(12),
    expiryYear: z.number({ error: 'Choose a year' }).int(),
  })
  // A card is valid through the last day of its expiry month
  .refine(
    ({ expiryMonth, expiryYear }) => new Date(expiryYear, expiryMonth, 1).getTime() > Date.now(),
    { path: ['expiryMonth'], error: 'This card has expired' }
  );

type PaymentMethodValues = z.infer<typeof paymentMethodSchema>;

/** Records which card is on file, for display. The card itself is changed at the gateway. */
function PaymentMethodForm({
  onSave,
}: {
  onSave: BillingSettingsProps['onUpdatePaymentMethod'];
}) {
  const [years] = useState(() => {
    const thisYear = new Date().getFullYear();
    return Array.from({ length: 16 }, (_, index) => thisYear + index);
  });
  const [result, setResult] = useState<PaymentMethodResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<PaymentMethodValues>({ resolver: zodResolver(paymentMethodSchema) });

  const submit = handleSubmit(async ({ brand, last4, expiryMonth, expiryYear }) => {
    setError(null);
    setResult(null);
    try {
      setResult(await onSave({ brand, last4, expiryMonth, expiryYear }));
    } catch (cause) {
      setError(describeBillingError(cause).message);
    }
  });

  const describe = (field: keyof PaymentMethodValues) => ({
    'aria-invalid': Boolean(errors[field]),
    'aria-describedby': errors[field] && `method-${field}-error`,
  });
  const fieldError = (field: keyof PaymentMethodValues) =>
    errors[field] && (
      <p id={`method-${field}-error`} role="alert" className="text-sm text-destructive">
        {errors[field].message}
      </p>
    );

  const manageUrl = result && toHttpsUrl(result.manageUrl);

  return (
    <form onSubmit={submit} noValidate autoComplete="off" className="space-y-4">
      <fieldset
        disabled={isSubmitting}
        className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        <legend className="sr-only">Details of the card on file</legend>
        <div className="space-y-1.5">
          <Label htmlFor="method-brand">Card brand</Label>
          <select
            id="method-brand"
            defaultValue=""
            className={selectClass}
            {...describe('brand')}
            {...register('brand')}
          >
            <option value="" disabled>
              Choose
            </option>
            {CARD_BRANDS.map((brand) => (
              <option key={brand}>{brand}</option>
            ))}
          </select>
          {fieldError('brand')}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="method-last4">Last 4 digits only</Label>
          <Input
            id="method-last4"
            inputMode="numeric"
            maxLength={4}
            autoComplete="off"
            {...describe('last4')}
            {...register('last4')}
          />
          {fieldError('last4')}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="method-month">Expiry month</Label>
          <select
            id="method-month"
            defaultValue=""
            autoComplete="off"
            className={selectClass}
            {...describe('expiryMonth')}
            {...register('expiryMonth', { valueAsNumber: true })}
          >
            <option value="" disabled>
              Month
            </option>
            {MONTHS.map((month) => (
              <option key={month} value={month}>
                {String(month).padStart(2, '0')}
              </option>
            ))}
          </select>
          {fieldError('expiryMonth')}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="method-year">Expiry year</Label>
          <select
            id="method-year"
            defaultValue=""
            autoComplete="off"
            className={selectClass}
            {...describe('expiryYear')}
            {...register('expiryYear', { valueAsNumber: true })}
          >
            <option value="" disabled>
              Year
            </option>
            {years.map((year) => (
              <option key={year}>{year}</option>
            ))}
          </select>
          {fieldError('expiryYear')}
        </div>
      </fieldset>

      {error && (
        <Alert variant="error" role="alert">
          {error}
        </Alert>
      )}
      {result && (
        <Alert variant="info" role="status">
          <p>{result.message}</p>
          {manageUrl && (
            <a
              href={manageUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ size: 'sm', className: 'mt-3' })}
            >
              Change the card at 2Checkout
              <ExternalLink aria-hidden="true" />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          )}
        </Alert>
      )}

      <Button type="submit" variant="outline" isLoading={isSubmitting}>
        Save card details
      </Button>
    </form>
  );
}

export function BillingSettings({
  subscription,
  onUpdatePaymentMethod,
  onCancelSubscription,
  onToggleAutoRenew,
}: BillingSettingsProps) {
  const [dialog, setDialog] = useState<DialogMode | null>(null);

  if (subscription.currentPlan === 'free') {
    return (
      <div className="space-y-6">
        <EndedPlanNotice subscription={subscription} />
        <Card>
          <CardHeader>
            <CardTitle>Billing Settings</CardTitle>
            <CardDescription>
              You are on the Free plan, so there is no renewal or payment method to manage.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  const { autoRenew, isTrial } = subscription;
  const endDate = formatBillingDate(subscription.endDate);
  const status = isTrial
    ? 'A trial does not renew. Choose a plan to keep your features.'
    : autoRenew
      ? `On. Your subscription renews ${endDate ? `on ${endDate}` : 'automatically'}.`
      : `Off. Your subscription ends ${
          endDate ? `on ${endDate}` : 'at the end of the current period'
        }.`;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <RefreshCw className="h-5 w-5 text-primary" aria-hidden="true" />
            Renewal
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-1">
              <Label htmlFor="auto-renew">Auto-renew</Label>
              <p id="auto-renew-status" className="text-sm text-muted-foreground">
                {status}
              </p>
            </div>
            <Switch
              id="auto-renew"
              checked={autoRenew}
              onCheckedChange={(enabled) => setDialog(enabled ? 'enable' : 'disable')}
              disabled={isTrial}
              aria-describedby="auto-renew-status"
            />
          </div>
          {autoRenew && (
            <Button variant="outline" onClick={() => setDialog('cancel')}>
              Cancel subscription
            </Button>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CreditCard className="h-5 w-5 text-primary" aria-hidden="true" />
            Payment Method
          </CardTitle>
          <CardDescription>
            Your card is stored by 2Checkout and can only be changed there. Save these details for
            your own reference; never enter a full card number here.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <PaymentMethodForm onSave={onUpdatePaymentMethod} />
        </CardContent>
      </Card>

      {dialog && (
        <AutoRenewDialog
          mode={dialog}
          subscription={subscription}
          onConfirm={(reason) =>
            dialog === 'cancel'
              ? onCancelSubscription(reason)
              : onToggleAutoRenew(dialog === 'enable')
          }
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
