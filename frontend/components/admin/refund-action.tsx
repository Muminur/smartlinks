'use client';

import { useId, useState } from 'react';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/label';
import { refundPayment } from '@/lib/api/admin';
import type { ApiError } from '@/lib/axios';
import { MAX_NOTE_LENGTH, type AdminPayment } from '@/types/admin';
import { ConfirmDialog } from './ConfirmDialog';
import { formatDateTime, formatMoney } from './format';
import { useAdminMutation } from './hooks';
import { Details, TextAreaField } from './ui';

const MIN_REASON_LENGTH = 3;

/** The API refunds a payment once, and only while it is completed */
export const isRefundable = (payment: AdminPayment): boolean =>
  payment.status === 'completed' && payment.amount > 0;

/** Positive amount with at most two decimals, otherwise null */
const parseAmount = (text: string): number | null => {
  const amount = Number(text);
  return /^\d+(\.\d{1,2})?$/.test(text.trim()) && amount > 0 ? amount : null;
};

/** After these the money may have moved, so the request must not be repeated */
const isUncertain = (error: ApiError | null): boolean =>
  error !== null &&
  (error.status === undefined || (error.status >= 500 && error.status !== 503));

function describeRefundError(error: ApiError) {
  // The refund route is not part of the admin API, which alone stays open
  if (error.code === 'MAINTENANCE_MODE') {
    return {
      title: 'Refunds are closed during maintenance',
      text: 'No money was moved. Switch maintenance mode off in the settings, then make the refund.',
    };
  }
  switch (error.status) {
    case 409:
      return {
        title: 'The refund was not made',
        text: `${error.message}. If another refund is in progress, wait for it to finish and check the payment before trying again.`,
      };
    case 502:
      return {
        title: 'The payment gateway did not confirm the refund',
        text: 'The refund may still have gone through. Check the payment in the gateway’s control panel before trying again.',
      };
    case 503:
      return {
        title: 'Refunds are not available',
        text: 'The payment gateway is not configured on this server, so no money was moved. Ask the operator to set it up.',
      };
    default:
      // Without an answer the general text already says that the result is unknown
      if (!isUncertain(error) || error.status === undefined) return null;
      return {
        title: 'The result of the refund is unknown',
        text: 'The server failed while handling the refund, which may still have gone through. Check the payment here and in the gateway’s control panel before trying again.',
      };
  }
}

export function RefundDialog({
  payment,
  onClose,
}: {
  payment: AdminPayment;
  onClose: () => void;
}) {
  const amountId = useId();
  const [amountText, setAmountText] = useState(String(payment.amount));
  const [reason, setReason] = useState('');
  const refund = useAdminMutation({
    mutationFn: (amount: number | undefined) =>
      refundPayment(payment._id, reason.trim(), amount),
    affects: ['payments', 'revenue', 'users', 'user', 'stats'],
    success: () => `Payment ${payment.transactionId} has been refunded`,
  });

  const amount = parseAmount(amountText);
  const validAmount = amount !== null && amount <= payment.amount;
  const isFull = amount === payment.amount;
  const maximum = formatMoney(payment.amount, payment.currency);

  return (
    <ConfirmDialog
      title="Refund this payment?"
      description={
        <>
          <p>
            The money goes back to the customer through the payment gateway.
            This cannot be undone.
          </p>
          {isFull ? (
            <p>
              <strong>
                A full refund ends the subscription and moves the customer to
                the Free plan
              </strong>
              , unless a different or newer payment covers their current plan.
            </p>
          ) : (
            <p>
              A partial refund leaves the customer’s plan unchanged. A payment
              can be refunded only once, so the rest cannot be refunded here
              later.
            </p>
          )}
        </>
      }
      confirmLabel={
        validAmount
          ? `Refund ${formatMoney(amount, payment.currency)}`
          : 'Refund'
      }
      typeToConfirm={payment.transactionId}
      canConfirm={
        validAmount &&
        reason.trim().length >= MIN_REASON_LENGTH &&
        !isUncertain(refund.error)
      }
      isPending={refund.isPending}
      error={refund.error}
      describeError={describeRefundError}
      onConfirm={() =>
        // Leaving the amount out is how the API is told to refund everything
        refund.mutate(isFull ? undefined : (amount ?? undefined), {
          onSuccess: onClose,
        })
      }
      onClose={onClose}
    >
      <Details
        items={[
          [
            'Customer',
            payment.userId
              ? `${payment.userId.name} (${payment.userId.email})`
              : 'Deleted account',
          ],
          ['Plan', payment.planId?.name ?? 'Unknown'],
          ['Paid', maximum],
          ['Date', formatDateTime(payment.createdAt)],
        ]}
      />
      <div className="space-y-1.5">
        <Label htmlFor={amountId}>Amount ({payment.currency})</Label>
        <Input
          id={amountId}
          inputMode="decimal"
          autoComplete="off"
          value={amountText}
          aria-invalid={!validAmount}
          aria-describedby={`${amountId}-hint`}
          onChange={event => setAmountText(event.target.value)}
        />
        <p
          id={`${amountId}-hint`}
          className={
            validAmount
              ? 'text-xs text-muted-foreground'
              : 'text-xs text-red-600 dark:text-red-400'
          }
        >
          {validAmount
            ? `At most ${maximum}.`
            : `Enter an amount above zero and at most ${maximum}, with up to two decimals.`}
        </p>
      </div>
      <TextAreaField
        label="Reason"
        value={reason}
        onChange={setReason}
        maxLength={MAX_NOTE_LENGTH}
        required
        hint={`At least ${MIN_REASON_LENGTH} characters.`}
      />
    </ConfirmDialog>
  );
}
