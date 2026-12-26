'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { TableCell, TableRow } from '@/components/ui/table';
import { DataTable, ListView } from '@/components/admin/ListView';
import {
  NO_VALUE,
  formatDateTime,
  formatMoney,
  humanize,
} from '@/components/admin/format';
import {
  isDate,
  isObjectId,
  useAdminQuery,
  useListParams,
} from '@/components/admin/hooks';
import {
  MissingPermissions,
  usePermissions,
} from '@/components/admin/permissions';
import { RefundDialog, isRefundable } from '@/components/admin/refund-action';
import {
  DateField,
  ExternalUrl,
  FilterChip,
  PageHeader,
  SelectField,
  StatusBadge,
  Truncated,
  UserCell,
  type Tone,
} from '@/components/admin/ui';
import { getPayments } from '@/lib/api/admin';
import {
  PAYMENT_STATUSES,
  type AdminPayment,
  type PaymentStatus,
} from '@/types/admin';

const FILTERS = {
  status: PAYMENT_STATUSES,
  startDate: isDate,
  endDate: isDate,
  userId: isObjectId,
};

const STATUS_TONES: Record<PaymentStatus, Tone> = {
  pending: 'warning',
  completed: 'good',
  failed: 'bad',
  refunded: 'neutral',
  cancelled: 'neutral',
};

export default function AdminPaymentsPage() {
  const params = useListParams(FILTERS);
  const { page, limit, filters, setFilters } = params;
  // Outside the table: a reload may drop the row while the dialog shows an error
  const [refunding, setRefunding] = useState<AdminPayment | null>(null);
  const canRefund = usePermissions().can('payments:refund');
  const query = useAdminQuery(
    ['payments', page, limit, filters],
    signal => getPayments({ page, limit, ...filters }, signal),
    { keepPrevious: true }
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="All payments"
        description="Payments of every user, newest first."
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <SelectField
          label="Status"
          anyLabel="All statuses"
          options={PAYMENT_STATUSES}
          value={filters.status}
          onChange={status => setFilters({ status })}
        />
        <DateField
          label="From"
          value={filters.startDate}
          max={filters.endDate}
          onChange={startDate => setFilters({ startDate })}
        />
        <DateField
          label="To"
          value={filters.endDate}
          min={filters.startDate}
          onChange={endDate => setFilters({ endDate })}
        />
      </div>
      {filters.userId && (
        <FilterChip
          label={`User ${filters.userId}`}
          onRemove={() => setFilters({ userId: '' })}
        />
      )}

      <MissingPermissions actions={[['payments:refund', 'refund payments']]} />

      <ListView query={query} params={params} noun="payments">
        {payments => (
          <DataTable
            caption="Payments"
            columns={[
              'Date',
              'User',
              'Plan',
              'Amount',
              'Status',
              'Method',
              'Transaction',
              'Invoice',
              canRefund && 'Actions',
            ]}
          >
            {payments.map(payment => (
              <TableRow key={payment._id}>
                <TableCell className="whitespace-nowrap">
                  {formatDateTime(payment.createdAt)}
                </TableCell>
                <TableCell>
                  <UserCell user={payment.userId} />
                </TableCell>
                <TableCell>{payment.planId?.name ?? NO_VALUE}</TableCell>
                <TableCell className="whitespace-nowrap font-medium">
                  {formatMoney(payment.amount, payment.currency)}
                </TableCell>
                <TableCell>
                  <StatusBadge tone={STATUS_TONES[payment.status]}>
                    {humanize(payment.status)}
                  </StatusBadge>
                  {typeof payment.refundAmount === 'number' && (
                    <div className="mt-1 text-xs text-muted-foreground">
                      {formatMoney(payment.refundAmount, payment.currency)}{' '}
                      refunded{' '}
                      {payment.refundedAt && formatDateTime(payment.refundedAt)}
                      {payment.refundReason && (
                        <Truncated
                          text={payment.refundReason}
                          className="max-w-[12rem]"
                        />
                      )}
                    </div>
                  )}
                </TableCell>
                <TableCell>
                  {humanize(payment.paymentMethod)}
                  <span className="block text-xs text-muted-foreground">
                    {humanize(payment.paymentGateway)}
                  </span>
                </TableCell>
                <TableCell>
                  <Truncated
                    text={payment.transactionId}
                    className="max-w-[12rem] font-mono text-xs"
                  />
                </TableCell>
                <TableCell>
                  {payment.invoiceUrl ? (
                    <ExternalUrl
                      url={payment.invoiceUrl}
                      label={payment.invoiceNumber || 'Invoice'}
                    />
                  ) : (
                    payment.invoiceNumber || NO_VALUE
                  )}
                </TableCell>
                {canRefund && (
                  <TableCell>
                    {isRefundable(payment) ? (
                      <Button
                        variant="outline"
                        size="sm"
                        className="text-red-600 dark:text-red-400"
                        onClick={() => setRefunding(payment)}
                        aria-label={`Refund ${payment.transactionId}`}
                      >
                        Refund
                      </Button>
                    ) : (
                      NO_VALUE
                    )}
                  </TableCell>
                )}
              </TableRow>
            ))}
          </DataTable>
        )}
      </ListView>
      {refunding && (
        <RefundDialog payment={refunding} onClose={() => setRefunding(null)} />
      )}
    </div>
  );
}
