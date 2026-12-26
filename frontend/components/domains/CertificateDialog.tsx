'use client';

import { useId } from 'react';
import Link from 'next/link';
import type { UseMutationResult } from '@tanstack/react-query';
import { format } from 'date-fns';
import { Check, RefreshCw, X } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils';
import { RequestRefusal } from '@/components/billing/PlanRefusalNotice';
import type { CertificateCheck, CertificateChecks, Domain } from '@/lib/api/domains';

const day = (date: string) => format(new Date(date), 'MMM d, yyyy');

/** The three checks in the order they are shown, each with the fact it stands for */
const factsOf = (
  checks: CertificateChecks,
  host: string
): Array<[fact: string, holds: boolean]> => [
  ['Within its dates', checks.withinDates],
  [`Lists ${host}`, checks.matchesHostname],
  ['From a trusted authority', checks.trusted],
];

/** One checked fact with its state, in words as well as by its mark */
function Fact({ fact, holds }: { fact: string; holds: boolean }) {
  const Mark = holds ? Check : X;
  return (
    <li className="flex items-start gap-2">
      <Mark
        className={cn('mt-0.5 h-4 w-4 shrink-0', holds ? 'text-green-600' : 'text-red-600')}
        aria-hidden="true"
      />
      <span>
        {fact}: <span className="font-medium">{holds ? 'yes' : 'no'}</span>
      </span>
    </li>
  );
}

function CertificateResult({ check, host }: { check: CertificateCheck; host: string }) {
  const factsId = useId();
  const recorded = check.sslEnabled
    ? 'The Domains page shows this certificate as valid at the last check.'
    : 'The Domains page shows no valid certificate for this domain until a check finds one.';

  // Nothing answered, or what answered had no certificate that could be read
  if (!check.checks) {
    return (
      <div className="space-y-4">
        <Alert variant="warning" role="alert">
          {check.message || 'No certificate could be read.'}
        </Alert>
        <p className="text-xs text-muted-foreground">{recorded}</p>
      </div>
    );
  }

  const details: Array<[string, string | undefined]> = [
    ['Issued by', check.issuer],
    ['Issued for', check.names?.length ? check.names.join(', ') : check.subject],
    ['Valid from', check.validFrom && day(check.validFrom)],
    ['Valid until', check.expiresAt && day(check.expiresAt)],
  ];

  return (
    <div className="space-y-4">
      {check.valid ? (
        <Alert variant="success" role="status">
          The certificate is valid for {host}
          {check.expiresAt && ` until ${day(check.expiresAt)}`}.
        </Alert>
      ) : (
        <Alert variant="warning" role="alert">
          {check.message || `The certificate is not valid for ${host}.`}
        </Alert>
      )}
      <div className="space-y-2 text-sm">
        <h3 id={factsId} className="font-medium">
          What was checked
        </h3>
        <ul aria-labelledby={factsId} className="space-y-1">
          {factsOf(check.checks, host).map(([fact, holds]) => (
            <Fact key={fact} fact={fact} holds={holds} />
          ))}
        </ul>
      </div>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        {details.map(
          ([label, value]) =>
            value && (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="break-words font-medium">{value}</dd>
              </div>
            )
        )}
      </dl>
      <p className="text-xs text-muted-foreground">
        Trust is checked against the public certificate authorities this service knows; a browser
        with its own list can differ in rare cases. {recorded}
      </p>
    </div>
  );
}

/**
 * The certificate that answers for a domain over HTTPS, as the server just
 * judged it: three facts, and the server's words for each one that does not
 * hold. The check is started by whoever opens the dialog and can be repeated here.
 */
export function CertificateDialog({
  domain,
  check,
  onOpenChange,
}: {
  domain: Domain;
  check: UseMutationResult<CertificateCheck, Error, string>;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Certificate of {domain.domain}</DialogTitle>
          <DialogDescription>
            What answers at https://{domain.domain} right now. A certificate for your domain is not
            issued automatically; the{' '}
            <Link href="/dashboard/domains/docs" className="font-medium underline underline-offset-4">
              domain guide
            </Link>{' '}
            says how it gets one.
          </DialogDescription>
        </DialogHeader>

        {check.isPending && (
          <p aria-live="polite" className="text-sm text-muted-foreground">
            Checking the certificate…
          </p>
        )}
        <RequestRefusal error={check.error} fallback="Failed to check the certificate" />
        {check.data && !check.isPending && <CertificateResult check={check.data} host={domain.domain} />}

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button onClick={() => check.mutate(domain._id)} disabled={check.isPending}>
            <RefreshCw className="mr-2 h-4 w-4" />
            Check again
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
