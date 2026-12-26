'use client';

import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/label';
import { RequestRefusal } from '@/components/billing/PlanRefusalNotice';
import { useOfferTransfer } from '@/hooks/useDomains';
import type { Domain } from '@/lib/api/domains';

/**
 * Lets the owner of a verified domain offer it to the account with an email
 * address. Mount it to open it, so that every use starts empty.
 */
export function TransferOfferDialog({
  domain,
  onOpenChange,
}: {
  domain: Domain;
  onOpenChange: (open: boolean) => void;
}) {
  const [email, setEmail] = useState('');
  const offer = useOfferTransfer();

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      const { message } = await offer.mutateAsync({ id: domain._id, email: email.trim() });
      // The server's wording: the same whether or not the address has an account
      toast.success(message || 'Transfer offered', { duration: 10000 });
      onOpenChange(false);
    } catch {
      // The refusal is shown above the buttons
    }
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Transfer {domain.domain} to another account</DialogTitle>
          <DialogDescription>
            When the other account accepts, the domain and all the links you created on it move to
            that account. You keep both until then.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="transfer-email">Email address of the receiving account</Label>
            <Input
              id="transfer-email"
              type="email"
              autoComplete="off"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              aria-describedby="transfer-email-note"
            />
            <p id="transfer-email-note" className="text-sm text-muted-foreground">
              If this address has an account, it sees the offer on its Domains page. You are not
              told whether it has one. The offer ends after 7 days, and you can cancel it before
              that.
            </p>
          </div>

          <RequestRefusal error={offer.error} fallback="Failed to offer the domain" />

          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" isLoading={offer.isPending} disabled={!email.trim()}>
              Offer domain
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
