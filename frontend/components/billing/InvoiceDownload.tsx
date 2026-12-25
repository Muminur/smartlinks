'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { FileText, Printer } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  describeBillingError,
  formatBillingDate,
  formatMoney,
  type Invoice,
  type Payment,
} from '@/lib/api/billing';
import { APP_NAME } from '@/lib/constants';

export interface InvoiceDownloadProps {
  payment: Payment;
  onFetchInvoice: (paymentId: string) => Promise<Invoice>;
}

const PRINT_ID = 'invoice-print';

/** Prints the invoice alone, in black on white whatever the theme */
const printStyles = `
@media print {
  body > :not(#${PRINT_ID}) { display: none !important; }
  #${PRINT_ID} {
    position: static !important; transform: none !important; translate: none !important;
    max-width: none !important; max-height: none !important; overflow: visible !important;
    border: 0 !important; box-shadow: none !important;
  }
  #${PRINT_ID}, #${PRINT_ID} * { color: #000 !important; background: #fff !important; }
  #${PRINT_ID} button { display: none !important; }
}`;

const ADDRESS_FIELDS = ['line1', 'line2', 'city', 'state', 'postalCode', 'country'];

function addressLines(address: unknown): string[] {
  if (!address || typeof address !== 'object') return [];
  const fields = address as Record<string, unknown>;
  return ADDRESS_FIELDS.map((key) => fields[key]).filter(
    (value): value is string => typeof value === 'string' && value !== ''
  );
}

/** Browsers suggest the document title as the name of the saved PDF */
function printInvoice(invoiceNumber: string) {
  const title = document.title;
  document.title = `Invoice ${invoiceNumber}`;
  window.addEventListener('afterprint', () => (document.title = title), { once: true });
  window.print();
}

function InvoiceView({ invoice }: { invoice: Invoice }) {
  const { currency, customer } = invoice;
  const date = formatBillingDate(invoice.invoiceDate);
  const money = (amount: number) => formatMoney(amount, currency);

  return (
    <div className="space-y-6 text-sm">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {date && (
          <>
            <dt className="text-muted-foreground">Date</dt>
            <dd>{date}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Status</dt>
        <dd>{invoice.status === 'refunded' ? 'Refunded' : 'Paid'}</dd>
        <dt className="text-muted-foreground">Transaction</dt>
        <dd className="break-all">{invoice.transactionId}</dd>
        <dt className="text-muted-foreground">Billed to</dt>
        <dd>
          {[customer.name, customer.email, ...addressLines(customer.address)]
            .filter(Boolean)
            .map((line, index) => (
              <span key={index} className="block break-words">
                {line}
              </span>
            ))}
        </dd>
      </dl>

      <table className="w-full text-left">
        <thead>
          <tr className="border-b border-border">
            <th scope="col" className="py-2 font-medium">
              Description
            </th>
            <th scope="col" className="py-2 text-right font-medium">
              Quantity
            </th>
            <th scope="col" className="py-2 text-right font-medium">
              Price
            </th>
            <th scope="col" className="py-2 text-right font-medium">
              Total
            </th>
          </tr>
        </thead>
        <tbody>
          {invoice.items.map((item, index) => (
            <tr key={index} className="border-b border-border">
              <td className="py-2">{item.description}</td>
              <td className="py-2 text-right">{item.quantity}</td>
              <td className="py-2 text-right">{money(item.unitPrice)}</td>
              <td className="py-2 text-right">{money(item.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <dl className="ml-auto grid w-fit grid-cols-2 gap-x-8 gap-y-1 text-right">
        <dt className="text-muted-foreground">Subtotal</dt>
        <dd>{money(invoice.subtotal)}</dd>
        <dt className="text-muted-foreground">Tax</dt>
        <dd>{money(invoice.tax)}</dd>
        <dt className="font-semibold">Total</dt>
        <dd className="font-semibold">{money(invoice.total)}</dd>
        {invoice.refundAmount !== undefined && invoice.refundAmount > 0 && (
          <>
            <dt className="text-muted-foreground">Refunded</dt>
            <dd>{money(invoice.refundAmount)}</dd>
          </>
        )}
      </dl>
    </div>
  );
}

/**
 * Shows an invoice that can be printed or saved as a PDF by the browser, which,
 * unlike jsPDF's built-in fonts, renders names in any script.
 */
export function InvoiceDownload({ payment, onFetchInvoice }: InvoiceDownloadProps) {
  const [isOpen, setIsOpen] = useState(false);
  const { mutate, data: invoice, error, isPending } = useMutation({
    mutationFn: () => onFetchInvoice(payment._id),
    retry: false,
  });

  // The server issues invoices for paid payments only
  if (payment.status !== 'completed' && payment.status !== 'refunded') return null;

  const number = payment.invoiceNumber ?? payment.transactionId;
  const open = () => {
    setIsOpen(true);
    mutate();
  };

  return (
    <>
      <Button variant="outline" size="sm" onClick={open} aria-label={`View invoice ${number}`}>
        <FileText aria-hidden="true" />
        Invoice
      </Button>
      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent id={PRINT_ID} className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <style>{printStyles}</style>
          <DialogHeader>
            <DialogTitle>Invoice {invoice?.invoiceNumber ?? number}</DialogTitle>
            <DialogDescription>{APP_NAME} subscription</DialogDescription>
          </DialogHeader>
          {isPending && <p role="status">Loading the invoice…</p>}
          {error && (
            <div role="alert" className="space-y-3 text-sm">
              <p className="text-destructive">{describeBillingError(error).message}</p>
              <Button variant="outline" size="sm" onClick={() => mutate()}>
                Try again
              </Button>
            </div>
          )}
          {invoice && (
            <>
              <InvoiceView invoice={invoice} />
              <Button onClick={() => printInvoice(invoice.invoiceNumber)}>
                <Printer aria-hidden="true" />
                Print or save as PDF
              </Button>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
