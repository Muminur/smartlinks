'use client';

import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/Button';
import type { Domain } from '@/lib/api/domains';

async function copy(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${label} copied to clipboard`);
  } catch {
    toast.error('Failed to copy to clipboard');
  }
}

/** A value to copy exactly, with a button that does it */
export function CopyRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-1">
      <p className="text-sm font-medium">{label}</p>
      <div className="flex items-start gap-2">
        <code className="min-w-0 flex-1 break-all rounded bg-muted px-2 py-2 font-mono text-xs">
          {value}
        </code>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Copy ${label.toLowerCase()}`}
          onClick={() => copy(value, label)}
        >
          <Copy className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

/**
 * The DNS records that send a domain's traffic to this service. A domain that is
 * verified through its own website needs them afterwards, to serve short links.
 */
export function RoutingRecords({ domain }: { domain: Domain }) {
  const routing = domain.dnsRecords.filter((record) => record.type !== 'TXT');
  if (routing.length === 0) return null;

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">
        After verification, send the domain&apos;s traffic here with these DNS records:
      </p>
      {routing.map((record) => (
        <p key={`${record.type}-${record.name}`} className="break-all font-mono text-xs">
          {record.type} {record.name} {record.value}
        </p>
      ))}
    </div>
  );
}

/**
 * Instructions for HTTP file verification. Path and content mirror
 * `verifyHTTPFile` in backend/src/services/domain.service.ts.
 */
export function HttpFileGuide({ domain }: { domain: Domain }) {
  const path = '/.well-known/domain-verification.txt';

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Create a plain text file on the web server that {domain.domain} currently points to,
        then verify the domain.
      </p>
      <CopyRow label="File path" value={path} />
      <CopyRow label="File URL" value={`http://${domain.domain}${path}`} />
      <CopyRow label="File content" value={domain.verificationToken} />
      <ul className="ml-4 list-disc space-y-1 text-sm text-muted-foreground">
        <li>The file must contain only the line above.</li>
        <li>
          It must answer over plain <strong>http</strong> with status 200. Redirects, including to
          https, are not followed.
        </li>
        <li>The server must be reachable from the public internet and reply within 5 seconds.</li>
      </ul>
      <RoutingRecords domain={domain} />
    </div>
  );
}
