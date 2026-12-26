'use client';

import { useState } from 'react';
import Link from 'next/link';
import { format } from 'date-fns';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { RequestRefusal } from '@/components/billing/PlanRefusalNotice';
import {
  useAcceptTransfer,
  useDeclineTransfer,
  useIncomingTransfers,
} from '@/hooks/useDomains';
import type { ApiError } from '@/lib/axios';
import type { IncomingTransfer } from '@/lib/api/domains';
import { isPlanRefusal } from '@/lib/plan-refusal';

const HEADING_ID = 'incoming-transfers-heading';

/** What comes with the domain, for the entry in the list */
function linksNote({ total, active }: IncomingTransfer['links']): string {
  if (total === 0) return 'No links are on this domain.';
  const [noun, verb] = total === 1 ? ['link', 'moves'] : ['links', 'move'];
  return `${total} ${noun} on this domain (${active} active) ${verb} to your account with it.`;
}

/** What accepting does, for the question before it */
function acceptanceNote({ total, active }: IncomingTransfer['links'], owner: string): string {
  if (total === 0) {
    return `The domain moves from ${owner} to your account; no links are on it. It counts towards the custom domains of your plan.`;
  }
  return `The domain and its ${total} link${total === 1 ? '' : 's'} (${active} active) move from ${owner} to your account. The domain counts towards the custom domains of your plan, and the active links count towards the links of your plan.`;
}

function IncomingOffer({ offer }: { offer: IncomingTransfer }) {
  const [asking, setAsking] = useState<'accept' | 'decline' | null>(null);
  const accept = useAcceptTransfer();
  const decline = useDeclineTransfer();
  const owner = `${offer.from.name} (${offer.from.email})`;
  const busy = accept.isPending || decline.isPending;

  const handleAccept = () => {
    setAsking(null);
    accept.mutate(offer.domainId, {
      onError: (error) => {
        // The offer is gone: the list is refreshed and this entry leaves with it
        if ((error as ApiError).code === 'TRANSFER_NOT_FOUND') toast.error(error.message);
      },
    });
  };

  const handleDecline = () => {
    setAsking(null);
    decline.mutate(offer.domainId);
  };

  // A refusal by the plan leaves the offer as it is, to be accepted once there is room
  const refusal =
    accept.error && isPlanRefusal(accept.error)
      ? { ...accept.error, message: `${accept.error.message} The offer stays open.` }
      : accept.error;

  return (
    <li className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1 text-sm">
          <p className="break-all text-base font-semibold">{offer.domain}</p>
          <p className="break-words text-muted-foreground">
            Offered by {owner}, until {format(new Date(offer.expiresAt), 'MMM d, yyyy')}.
          </p>
          <p>{linksNote(offer.links)}</p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button
            size="sm"
            onClick={() => setAsking('accept')}
            isLoading={accept.isPending}
            disabled={busy}
            aria-label={`Accept ${offer.domain}`}
          >
            Accept
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setAsking('decline')}
            isLoading={decline.isPending}
            disabled={busy}
            aria-label={`Decline ${offer.domain}`}
          >
            Decline
          </Button>
        </div>
      </div>

      <RequestRefusal error={refusal} fallback="Failed to accept the transfer" />

      <AlertDialog open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {asking === 'decline' ? 'Decline' : 'Accept'} {offer.domain}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {asking === 'decline'
                ? `The domain stays with ${owner}. To get it later, they have to offer it again.`
                : acceptanceNote(offer.links, owner)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            {asking === 'decline' ? (
              <AlertDialogAction onClick={handleDecline}>Decline offer</AlertDialogAction>
            ) : (
              <AlertDialogAction onClick={handleAccept}>Accept domain</AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

/**
 * The domains that other accounts offer to the caller, with accept and decline.
 * Renders nothing while there is nothing to answer.
 */
export function IncomingTransfers() {
  const { data, error, refetch } = useIncomingTransfers();

  if (error) {
    return (
      <p className="text-sm text-muted-foreground">
        The domains offered to you could not be loaded.{' '}
        <button type="button" className="font-medium underline underline-offset-4" onClick={() => refetch()}>
          Try again
        </button>
      </p>
    );
  }
  if (!data) return null;

  // Offers are addressed to an email address, so the server shows them only to
  // an account that has proven the address is its own
  if (!data.emailVerified) {
    return (
      <section aria-label="Domain transfers" className="text-sm text-muted-foreground">
        <p>
          Another account can offer you one of its domains. Offers made to your email address
          appear here once you have verified it.{' '}
          <Link href="/dashboard/settings" className="font-medium underline underline-offset-4">
            Verify your email
          </Link>
        </p>
      </section>
    );
  }
  if (data.transfers.length === 0) return null;

  return (
    <section aria-labelledby={HEADING_ID}>
      <Card className="border-blue-500/30">
        <CardHeader>
          <CardTitle id={HEADING_ID}>Domains offered to you</CardTitle>
          <CardDescription>
            Accepting moves a domain and the links on it to your account. An offer you do not
            answer ends on its own.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="space-y-3">
            {data.transfers.map((offer) => (
              <IncomingOffer key={offer.domainId} offer={offer} />
            ))}
          </ul>
        </CardContent>
      </Card>
    </section>
  );
}
