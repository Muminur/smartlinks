'use client';

import React from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import type { Domain } from '@/lib/api/domains';
import { HttpFileGuide } from './HttpFileGuide';
import { MetaTagGuide } from './MetaTagGuide';
import { RequestRefusal } from '@/components/billing/PlanRefusalNotice';
import { useVerifyDomain, useDomainStatus } from '@/hooks/useDomains';
import {
  CheckCircle2,
  XCircle,
  Clock,
  RefreshCw,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';

interface VerificationStatusProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  domain: Domain;
  onVerified?: () => void;
}

export function VerificationStatus({
  open,
  onOpenChange,
  domain,
  onVerified,
}: VerificationStatusProps) {
  const [isChecking, setIsChecking] = React.useState(false);
  const [lastChecked, setLastChecked] = React.useState<Date | null>(null);
  const [rateLimitWarning, setRateLimitWarning] = React.useState(false);

  // Ownership is proven through the domain's own website, not through DNS
  const siteGuide =
    domain.verificationMethod === 'http' ? (
      <HttpFileGuide domain={domain} />
    ) : domain.verificationMethod === 'meta' ? (
      <MetaTagGuide domain={domain} />
    ) : null;
  const verifyMutation = useVerifyDomain();
  const { data: statusData, refetch: refetchStatus } = useDomainStatus(domain._id);

  const handleVerify = async () => {
    // Rate limit: Only allow verification every 30 seconds
    if (lastChecked && Date.now() - lastChecked.getTime() < 30000) {
      setRateLimitWarning(true);
      const remainingTime = Math.ceil((30000 - (Date.now() - lastChecked.getTime())) / 1000);
      toast.error(`Please wait ${remainingTime} seconds before trying again`);
      return;
    }

    setIsChecking(true);
    setRateLimitWarning(false);

    try {
      const result = await verifyMutation.mutateAsync(domain._id);
      setLastChecked(new Date());

      if (result.verified) onVerified?.();

      // Refresh status
      refetchStatus();
    } catch {
      // The reason is shown above the buttons
    } finally {
      setIsChecking(false);
    }
  };

  const records = statusData?.dnsRecords || domain.dnsRecords;
  const verifiedCount = records.filter((r) => r.verified).length;
  const totalCount = records.length;
  const progressPercent = (verifiedCount / totalCount) * 100;

  const getRecordStatus = (verified: boolean) => {
    if (verified) {
      return {
        icon: CheckCircle2,
        className: 'text-green-600',
        bgClassName: 'bg-green-500/10 border-green-500/20',
        label: 'Verified',
      };
    }
    return {
      icon: XCircle,
      className: 'text-red-600',
      bgClassName: 'bg-red-500/10 border-red-500/20',
      label: 'Not Verified',
    };
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="text-2xl font-bold">Domain Verification</DialogTitle>
          <DialogDescription>
            {siteGuide ? 'Verify' : 'Check the status of your DNS records for'} {domain.domain}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6 py-4">
          {siteGuide ?? (
            <>
              {/* Overall Progress */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">Verification Progress</span>
                  <span className="text-sm text-muted-foreground">
                    {verifiedCount} / {totalCount} records verified
                  </span>
                </div>
                <Progress value={progressPercent} className="h-3" />
              </div>

              {/* DNS Records Status */}
              <div className="space-y-3">
                <h4 className="text-sm font-semibold">DNS Records Status</h4>
                <div className="space-y-2">
                  {records.map((record, index) => {
                    const status = getRecordStatus(record.verified);
                    const StatusIcon = status.icon;

                    return (
                      <div
                        key={index}
                        className={cn(
                          'flex items-start gap-3 rounded-lg border p-4 transition-all duration-300',
                          status.bgClassName
                        )}
                      >
                        <StatusIcon className={cn('h-5 w-5 mt-0.5 shrink-0', status.className)} />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-1">
                            <Badge variant="outline" className="font-mono">
                              {record.type}
                            </Badge>
                            <span className="text-xs font-medium">{status.label}</span>
                          </div>
                          <div className="space-y-1">
                            <div className="text-sm">
                              <span className="text-muted-foreground">Name:</span>{' '}
                              <code className="rounded bg-muted px-2 py-0.5 font-mono text-xs">
                                {record.name}
                              </code>
                            </div>
                            <div className="text-sm break-all">
                              <span className="text-muted-foreground">Value:</span>{' '}
                              <code className="rounded bg-muted px-2 py-0.5 font-mono text-xs">
                                {record.value}
                              </code>
                            </div>
                            {record.lastChecked && (
                              <div className="text-xs text-muted-foreground">
                                Last checked: {new Date(record.lastChecked).toLocaleString()}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Warning Messages */}
              {verifiedCount === 0 && (
                <div className="rounded-lg border border-yellow-500/20 bg-yellow-500/5 p-4">
                  <div className="flex items-start gap-3">
                    <AlertCircle className="h-5 w-5 text-yellow-600 shrink-0 mt-0.5" />
                    <div className="flex-1">
                      <h5 className="text-sm font-semibold text-yellow-700 dark:text-yellow-300">
                        DNS Records Not Found
                      </h5>
                      <p className="text-sm text-yellow-600 dark:text-yellow-400 mt-1">
                        We couldn&apos;t find any of the required DNS records. Please ensure you&apos;ve added
                        them to your domain provider. DNS changes can take 5-10 minutes to propagate.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {verifiedCount > 0 && verifiedCount < totalCount && (
                <div className="rounded-lg border border-blue-500/20 bg-blue-500/5 p-4">
                  <div className="flex items-start gap-3">
                    <Clock className="h-5 w-5 text-blue-600 shrink-0 mt-0.5" />
                    <div className="flex-1">
                      <h5 className="text-sm font-semibold text-blue-700 dark:text-blue-300">
                        Partial Verification
                      </h5>
                      <p className="text-sm text-blue-600 dark:text-blue-400 mt-1">
                        Some DNS records have been verified. Please ensure all records are added
                        correctly and allow time for DNS propagation.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {verifiedCount === totalCount && (
                <div className="rounded-lg border border-green-500/20 bg-green-500/5 p-4">
                  <div className="flex items-start gap-3">
                    <CheckCircle2 className="h-5 w-5 text-green-600 shrink-0 mt-0.5" />
                    <div className="flex-1">
                      <h5 className="text-sm font-semibold text-green-700 dark:text-green-300">
                        Verification Complete!
                      </h5>
                      <p className="text-sm text-green-600 dark:text-green-400 mt-1">
                        All DNS records have been verified. Your domain is ready to use for creating
                        short links.
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}

          {/* Rate Limit Warning */}
          {rateLimitWarning && (
            <div className="rounded-lg border border-orange-500/20 bg-orange-500/5 p-4">
              <div className="flex items-start gap-3">
                <AlertCircle className="h-5 w-5 text-orange-600 shrink-0 mt-0.5" />
                <div className="flex-1">
                  <h5 className="text-sm font-semibold text-orange-700 dark:text-orange-300">
                    Rate Limit
                  </h5>
                  <p className="text-sm text-orange-600 dark:text-orange-400 mt-1">
                    Please wait at least 30 seconds between verification attempts.
                  </p>
                </div>
              </div>
            </div>
          )}

          <RequestRefusal error={verifyMutation.error} fallback="Failed to verify domain" />

          {/* Propagation Info */}
          {!siteGuide && (
            <div className="rounded-lg border border-purple-500/20 bg-purple-500/5 p-4">
              <h5 className="text-sm font-semibold mb-2">DNS Propagation Timeline</h5>
              <ul className="text-sm text-muted-foreground space-y-1 ml-4 list-disc">
                <li><strong>5-10 minutes:</strong> Minimum time for initial propagation</li>
                <li><strong>1-2 hours:</strong> Most DNS servers updated</li>
                <li><strong>24-48 hours:</strong> Full global propagation (rare cases)</li>
              </ul>
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="flex justify-between items-center pt-4 border-t">
          <div className="text-sm text-muted-foreground">
            {lastChecked && (
              <span>
                Last checked: {lastChecked.toLocaleTimeString()}
              </span>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Close
            </Button>
            <Button
              onClick={handleVerify}
              isLoading={isChecking}
              disabled={verifyMutation.isPending}
              className="bg-gradient-to-r from-purple-600 to-blue-600 hover:from-purple-700 hover:to-blue-700 text-white"
            >
              {isChecking ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Verifying...
                </>
              ) : (
                <>
                  <RefreshCw className="mr-2 h-4 w-4" />
                  Verify Domain
                </>
              )}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
