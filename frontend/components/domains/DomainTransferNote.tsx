import Link from 'next/link';

/** Transfers are an admin-only operation: owners ask support */
export function DomainTransferNote() {
  return (
    <p className="text-sm text-muted-foreground">
      Need to move a domain to another account? Our support team handles transfers.{' '}
      <Link href="/dashboard/support" className="font-medium underline">
        Contact support
      </Link>
    </p>
  );
}
