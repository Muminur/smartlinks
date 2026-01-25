'use client';

import React from 'react';
import { Shield, AlertTriangle, XCircle, Clock } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useSSLInfo, useSSLExpiration } from '@/hooks/useDomains';

interface SSLStatusIndicatorProps {
  domainId: string;
  className?: string;
}

export function SSLStatusIndicator({ domainId, className }: SSLStatusIndicatorProps) {
  const { data: sslInfo, isLoading: infoLoading } = useSSLInfo(domainId);
  const { data: expiration, isLoading: expirationLoading } = useSSLExpiration(domainId);

  const isLoading = infoLoading || expirationLoading;

  if (isLoading) {
    return (
      <Card className={className}>
        <CardContent className="pt-6">
          <div className="space-y-3">
            <Skeleton className="h-6 w-32" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-3/4" />
          </div>
        </CardContent>
      </Card>
    );
  }

  // No SSL certificate
  if (!expiration?.hasSSL) {
    return (
      <Card className={className}>
        <CardContent className="pt-6">
          <div className="flex items-start gap-3">
            <div className="rounded-lg bg-gray-100 p-2 dark:bg-gray-900">
              <Shield className="h-5 w-5 text-gray-400" />
            </div>
            <div className="flex-1">
              <div className="flex items-center gap-2">
                <h3 className="font-medium text-gray-900 dark:text-gray-100">No SSL Certificate</h3>
                <Badge variant="outline" className="bg-gray-500/10 text-gray-600 border-gray-500/20">
                  None
                </Badge>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                No SSL certificate detected for this domain.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>
    );
  }

  // Determine status
  const isExpired = expiration.daysUntilExpiration !== undefined && expiration.daysUntilExpiration < 0;
  const isExpiringSoon = expiration.expiring && !isExpired;

  // Status config
  const statusConfig = isExpired
    ? {
        icon: XCircle,
        color: 'red',
        label: 'Expired',
        bgClass: 'bg-red-100 dark:bg-red-950',
        iconClass: 'text-red-600 dark:text-red-400',
        badgeClass: 'bg-red-500/10 text-red-600 border-red-500/20 dark:bg-red-500/20 dark:text-red-400',
      }
    : isExpiringSoon
    ? {
        icon: AlertTriangle,
        color: 'yellow',
        label: 'Expiring Soon',
        bgClass: 'bg-yellow-100 dark:bg-yellow-950',
        iconClass: 'text-yellow-600 dark:text-yellow-400',
        badgeClass: 'bg-yellow-500/10 text-yellow-600 border-yellow-500/20 dark:bg-yellow-500/20 dark:text-yellow-400',
      }
    : {
        icon: Shield,
        color: 'green',
        label: 'Valid',
        bgClass: 'bg-green-100 dark:bg-green-950',
        iconClass: 'text-green-600 dark:text-green-400',
        badgeClass: 'bg-green-500/10 text-green-600 border-green-500/20 dark:bg-green-500/20 dark:text-green-400',
      };

  const StatusIcon = statusConfig.icon;

  return (
    <Card className={className}>
      <CardContent className="pt-6">
        <div className="flex items-start gap-3">
          <div className={`rounded-lg p-2 ${statusConfig.bgClass}`}>
            <StatusIcon className={`h-5 w-5 ${statusConfig.iconClass}`} />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <h3 className="font-medium text-gray-900 dark:text-gray-100">SSL Certificate</h3>
              <Badge variant="outline" className={statusConfig.badgeClass}>
                {statusConfig.label}
              </Badge>
            </div>

            {/* SSL Info */}
            {sslInfo && (
              <div className="mt-2 space-y-1 text-sm">
                <div className="flex items-start gap-2">
                  <span className="text-muted-foreground min-w-20">Issuer:</span>
                  <span className="font-mono text-xs truncate" title={sslInfo.issuer}>
                    {sslInfo.issuer}
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <span className="text-muted-foreground min-w-20">Valid Until:</span>
                  <span className="font-medium">
                    {new Date(sslInfo.validTo).toLocaleDateString()}
                  </span>
                </div>
                {expiration.daysUntilExpiration !== undefined && (
                  <div className="flex items-start gap-2">
                    <span className="text-muted-foreground min-w-20">
                      {isExpired ? 'Expired' : 'Expires In'}:
                    </span>
                    <span className={isExpired ? 'text-red-600 font-medium' : 'font-medium'}>
                      {isExpired
                        ? `${Math.abs(expiration.daysUntilExpiration)} days ago`
                        : `${expiration.daysUntilExpiration} days`}
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Warning message */}
            {isExpiringSoon && (
              <div className="mt-3 flex items-start gap-2 rounded-lg bg-yellow-500/10 p-3 border border-yellow-500/20">
                <Clock className="h-4 w-4 text-yellow-600 dark:text-yellow-400 mt-0.5 shrink-0" />
                <p className="text-sm text-yellow-700 dark:text-yellow-300">
                  {expiration.message || 'Your SSL certificate will expire soon. Please renew it to avoid downtime.'}
                </p>
              </div>
            )}

            {/* Expired message */}
            {isExpired && (
              <div className="mt-3 flex items-start gap-2 rounded-lg bg-red-500/10 p-3 border border-red-500/20">
                <XCircle className="h-4 w-4 text-red-600 dark:text-red-400 mt-0.5 shrink-0" />
                <p className="text-sm text-red-700 dark:text-red-300">
                  {expiration.message || 'Your SSL certificate has expired. Renew it immediately to restore secure connections.'}
                </p>
              </div>
            )}

            {/* Auto-renewal status */}
            {expiration.autoRenewEnabled !== undefined && (
              <div className="mt-3 flex items-center gap-2 text-sm">
                <Shield className="h-4 w-4 text-muted-foreground" />
                <span className="text-muted-foreground">
                  Auto-renewal: {expiration.autoRenewEnabled ? (
                    <span className="text-green-600 font-medium">Enabled</span>
                  ) : (
                    <span className="text-gray-600 font-medium">Disabled</span>
                  )}
                </span>
              </div>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
