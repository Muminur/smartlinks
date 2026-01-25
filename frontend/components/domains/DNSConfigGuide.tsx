'use client';

import React from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/badge';
import type { Domain } from '@/lib/api/domains';
import { Copy, Check, ExternalLink, CheckCircle2, AlertCircle } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';

interface DNSConfigGuideProps {
  domain: Domain;
}

export function DNSConfigGuide({ domain }: DNSConfigGuideProps) {
  const [copiedValue, setCopiedValue] = React.useState<string | null>(null);

  const copyToClipboard = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedValue(text);
      toast.success(`${label} copied to clipboard`);
      setTimeout(() => setCopiedValue(null), 2000);
    } catch (error) {
      toast.error('Failed to copy to clipboard');
    }
  };

  const CopyButton = ({ text, label }: { text: string; label: string }) => (
    <Button
      variant="outline"
      size="sm"
      onClick={() => copyToClipboard(text, label)}
      className="shrink-0"
    >
      {copiedValue === text ? (
        <>
          <Check className="h-3 w-3 mr-1 text-green-600" />
          Copied
        </>
      ) : (
        <>
          <Copy className="h-3 w-3 mr-1" />
          Copy
        </>
      )}
    </Button>
  );

  const RecordRow = ({
    record,
  }: {
    record: Domain['dnsRecords'][0];
  }) => (
    <div className="flex flex-col gap-3 rounded-lg border p-4 bg-card">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="font-mono">
            {record.type}
          </Badge>
          {record.verified ? (
            <CheckCircle2 className="h-4 w-4 text-green-600" />
          ) : (
            <AlertCircle className="h-4 w-4 text-yellow-600" />
          )}
        </div>
        <span className="text-xs text-muted-foreground">
          {record.verified ? 'Verified' : 'Pending'}
        </span>
      </div>

      <div className="grid gap-2">
        <div>
          <label className="text-xs font-medium text-muted-foreground">Name/Host</label>
          <div className="flex items-center gap-2 mt-1">
            <code className="flex-1 rounded bg-muted px-3 py-2 text-sm font-mono break-all">
              {record.name}
            </code>
            <CopyButton text={record.name} label="Name" />
          </div>
        </div>

        <div>
          <label className="text-xs font-medium text-muted-foreground">Value</label>
          <div className="flex items-center gap-2 mt-1">
            <code className="flex-1 rounded bg-muted px-3 py-2 text-sm font-mono break-all">
              {record.value}
            </code>
            <CopyButton text={record.value} label="Value" />
          </div>
        </div>

        {record.type === 'TXT' && (
          <div className="rounded bg-blue-500/10 px-3 py-2 text-xs text-blue-700 dark:text-blue-300">
            This TXT record verifies domain ownership
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      {/* DNS Records to Add */}
      <div>
        <h4 className="text-sm font-semibold mb-3">Required DNS Records</h4>
        <div className="space-y-3">
          {domain.dnsRecords.map((record, index) => (
            <RecordRow key={index} record={record} />
          ))}
        </div>
      </div>

      {/* Provider-Specific Instructions */}
      <div>
        <h4 className="text-sm font-semibold mb-3">Provider Instructions</h4>
        <Tabs defaultValue="cloudflare" className="w-full">
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="cloudflare">Cloudflare</TabsTrigger>
            <TabsTrigger value="godaddy">GoDaddy</TabsTrigger>
            <TabsTrigger value="namecheap">Namecheap</TabsTrigger>
          </TabsList>

          <TabsContent value="cloudflare" className="space-y-4">
            <Card className="border-orange-500/20 bg-gradient-to-br from-orange-500/5 to-orange-500/10">
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  Cloudflare DNS Setup
                  <ExternalLink className="h-4 w-4" />
                </CardTitle>
                <CardDescription>Follow these steps to configure DNS on Cloudflare</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <ol className="list-decimal list-inside space-y-2">
                  <li>Log in to your Cloudflare account</li>
                  <li>Select your domain from the dashboard</li>
                  <li>Go to the <strong>DNS</strong> tab</li>
                  <li>Click <strong>Add record</strong></li>
                  <li>For each record above:
                    <ul className="list-disc list-inside ml-6 mt-1 space-y-1">
                      <li>Select the record <strong>Type</strong> (A, CNAME, or TXT)</li>
                      <li>Enter the <strong>Name</strong></li>
                      <li>Enter the <strong>Content/Value</strong></li>
                      <li>Set TTL to <strong>Auto</strong></li>
                      <li>For A and CNAME records, toggle <strong>Proxy status</strong> to <span className="text-orange-600">OFF (DNS only)</span></li>
                      <li>Click <strong>Save</strong></li>
                    </ul>
                  </li>
                </ol>
                <div className="rounded-lg bg-yellow-500/10 p-3 text-yellow-700 dark:text-yellow-300">
                  <strong>Important:</strong> Proxy must be disabled (gray cloud) for verification to work.
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="godaddy" className="space-y-4">
            <Card className="border-green-500/20 bg-gradient-to-br from-green-500/5 to-green-500/10">
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  GoDaddy DNS Setup
                  <ExternalLink className="h-4 w-4" />
                </CardTitle>
                <CardDescription>Follow these steps to configure DNS on GoDaddy</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <ol className="list-decimal list-inside space-y-2">
                  <li>Log in to your GoDaddy account</li>
                  <li>Go to <strong>My Products</strong></li>
                  <li>Click <strong>DNS</strong> next to your domain</li>
                  <li>Scroll to <strong>Records</strong> section</li>
                  <li>Click <strong>Add</strong> for each record:
                    <ul className="list-disc list-inside ml-6 mt-1 space-y-1">
                      <li>Select the record <strong>Type</strong></li>
                      <li>Enter the <strong>Name</strong> (use @ for root domain)</li>
                      <li>Enter the <strong>Value/Points to</strong></li>
                      <li>Set TTL to <strong>1 Hour</strong> or default</li>
                      <li>Click <strong>Save</strong></li>
                    </ul>
                  </li>
                </ol>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="namecheap" className="space-y-4">
            <Card className="border-purple-500/20 bg-gradient-to-br from-purple-500/5 to-purple-500/10">
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  Namecheap DNS Setup
                  <ExternalLink className="h-4 w-4" />
                </CardTitle>
                <CardDescription>Follow these steps to configure DNS on Namecheap</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <ol className="list-decimal list-inside space-y-2">
                  <li>Log in to your Namecheap account</li>
                  <li>Go to <strong>Domain List</strong></li>
                  <li>Click <strong>Manage</strong> next to your domain</li>
                  <li>Go to <strong>Advanced DNS</strong> tab</li>
                  <li>Click <strong>Add New Record</strong> for each record:
                    <ul className="list-disc list-inside ml-6 mt-1 space-y-1">
                      <li>Select the record <strong>Type</strong></li>
                      <li>Enter the <strong>Host</strong> (@ for root, or subdomain)</li>
                      <li>Enter the <strong>Value</strong></li>
                      <li>Set TTL to <strong>Automatic</strong></li>
                      <li>Click the green checkmark to save</li>
                    </ul>
                  </li>
                </ol>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      {/* Verification Info */}
      <div className="rounded-lg border border-blue-500/20 bg-blue-500/5 p-4">
        <h4 className="text-sm font-semibold mb-2 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 text-blue-600" />
          Next Steps
        </h4>
        <ul className="text-sm text-muted-foreground space-y-1 ml-6 list-disc">
          <li>Add all DNS records to your domain provider</li>
          <li>Wait 5-10 minutes for DNS propagation</li>
          <li>Click &quot;Verify Domain&quot; in the Domains page</li>
          <li>Once verified, your domain will be active for creating short links</li>
        </ul>
      </div>
    </div>
  );
}
