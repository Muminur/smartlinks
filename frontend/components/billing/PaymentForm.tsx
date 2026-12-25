'use client';

import { useCallback, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ExternalLink, ShieldCheck } from 'lucide-react';
import { z } from 'zod';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/label';
import {
  formatMoney,
  formatPlanPrice,
  goToCheckout,
  type BillingDetails,
  type Plan,
  type Proration,
} from '@/lib/api/billing';

export interface PaymentFormProps {
  plan: Plan;
  /** Without it the full plan price is shown */
  proration?: Pick<Proration, 'currency' | 'creditAmount' | 'totalDue'>;
  /** Receives only the fields the user filled in */
  onSubmit: (billingDetails?: BillingDetails) => void;
  onCancel: () => void;
  isLoading?: boolean;
  error?: string;
}

// ISO 3166-1 alpha-2
const COUNTRY_CODES =
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(
    ' '
  );

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
const countries = COUNTRY_CODES.map((code) => ({ code, name: regionNames.of(code) ?? code })).sort(
  (a, b) => a.name.localeCompare(b.name)
);

const schema = z.object({
  name: z.string().trim().max(100, 'Use at most 100 characters'),
  email: z.union([z.literal(''), z.email('Enter a valid email address').max(254)]),
  country: z.string(),
});

type FormValues = z.infer<typeof schema>;

/**
 * The step before the hosted checkout: what will be charged, optional billing
 * details, then a redirect. Card details are entered on the gateway's page only.
 */
export function PaymentForm({
  plan,
  proration,
  onSubmit,
  onCancel,
  isLoading = false,
  error,
}: PaymentFormProps) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { name: '', email: '', country: '' },
  });

  const currency = proration?.currency ?? plan.currency;
  const totalDue = proration?.totalDue ?? plan.price;
  const isCovered = totalDue <= 0;

  const submit = handleSubmit(({ name, email, country }) => {
    const details: BillingDetails = {
      ...(name && { name }),
      ...(email && { email }),
      ...(country && { address: { country } }),
    };
    onSubmit(Object.keys(details).length > 0 ? details : undefined);
  });

  return (
    <Dialog open onOpenChange={(open) => !open && !isLoading && onCancel()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Subscribe to {plan.name}</DialogTitle>
          <DialogDescription>
            Check the amount, then continue to the payment page.
          </DialogDescription>
        </DialogHeader>

        <dl className="space-y-2 rounded-lg border border-border p-4 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">{plan.name} plan</dt>
            <dd className="text-foreground">{formatPlanPrice(plan)}</dd>
          </div>
          {proration && proration.creditAmount > 0 && (
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Credit for your current plan</dt>
              <dd className="text-foreground">
                {formatMoney(-proration.creditAmount, currency)}
              </dd>
            </div>
          )}
          <div className="flex justify-between gap-4 border-t border-border pt-2 text-base font-semibold">
            <dt>Due today</dt>
            <dd>{formatMoney(totalDue, currency)}</dd>
          </div>
        </dl>

        {isCovered ? (
          <Alert variant="info">
            Your remaining credit covers this plan, so it cannot be bought online. Please contact
            support to complete the change.
          </Alert>
        ) : (
          <p className="text-sm text-muted-foreground">
            The plan then renews automatically at {formatPlanPrice(plan)} until you cancel.
          </p>
        )}

        <form onSubmit={submit} noValidate className="space-y-4">
          <fieldset className="space-y-4" disabled={isLoading || isCovered}>
            <legend className="mb-2 text-sm font-medium text-foreground">
              Billing details (optional)
            </legend>
            <p className="text-sm text-muted-foreground">
              Leave these blank to use the name and email of your account.
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="billing-name">Name</Label>
              <Input
                id="billing-name"
                autoComplete="name"
                aria-invalid={Boolean(errors.name)}
                aria-describedby={errors.name && 'billing-name-error'}
                {...register('name')}
              />
              {errors.name && (
                <p id="billing-name-error" role="alert" className="text-sm text-destructive">
                  {errors.name.message}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="billing-email">Email</Label>
              <Input
                id="billing-email"
                type="email"
                autoComplete="email"
                aria-invalid={Boolean(errors.email)}
                aria-describedby={errors.email && 'billing-email-error'}
                {...register('email')}
              />
              {errors.email && (
                <p id="billing-email-error" role="alert" className="text-sm text-destructive">
                  {errors.email.message}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="billing-country">Country</Label>
              <select
                id="billing-country"
                autoComplete="country"
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm text-foreground shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
                {...register('country')}
              >
                <option value="">Not specified</option>
                {countries.map(({ code, name }) => (
                  <option key={code} value={code}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
          </fieldset>

          <div className="flex items-start gap-3 rounded-lg bg-muted p-4 text-sm text-muted-foreground">
            <ShieldCheck className="h-5 w-5 flex-shrink-0 text-primary" aria-hidden="true" />
            <p>
              You pay on 2Checkout&apos;s secure page. We never ask for or store your card number
              or security code.
            </p>
          </div>

          {error && (
            <Alert variant="error" role="alert">
              {error}
            </Alert>
          )}

          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" onClick={onCancel} disabled={isLoading}>
              Cancel
            </Button>
            <Button type="submit" isLoading={isLoading} disabled={isLoading || isCovered}>
              Continue to secure payment
              <ExternalLink aria-hidden="true" />
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Goes to the hosted checkout, reporting that the page is about to be left */
export function useCheckoutRedirect() {
  const [isRedirecting, setIsRedirecting] = useState(false);

  // The Back button can restore this page exactly as it was left
  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setIsRedirecting(false);
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  /** Throws if the URL is not a valid https URL */
  const redirect = useCallback((checkoutUrl: string) => {
    goToCheckout(checkoutUrl);
    setIsRedirecting(true);
  }, []);

  return { isRedirecting, redirect };
}
