'use client';

import React from 'react';
import {
  Plus,
  RefreshCw,
  Globe,
  CheckCircle2,
  AlertCircle,
  Clock,
  Shield,
  Search,
  MoreVertical,
  Trash2,
  ArrowRightLeft,
  BarChart3,
  BookOpen,
} from 'lucide-react';
import { format } from 'date-fns';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { AddDomainWizard } from '@/components/domains/AddDomainWizard';
import { VerificationStatus } from '@/components/domains/VerificationStatus';
import { CertificateDialog } from '@/components/domains/CertificateDialog';
import { TransferOfferDialog } from '@/components/domains/TransferOfferDialog';
import { IncomingTransfers } from '@/components/domains/IncomingTransfers';
import {
  useDomains,
  useDeleteDomain,
  useCancelTransferOffer,
  useCheckCertificate,
} from '@/hooks/useDomains';
import type { Domain } from '@/lib/api/domains';
import { toast } from 'sonner';
import { announceToScreenReader } from '@/lib/accessibility';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { useRouter } from 'next/navigation';

const day = (date: string) => format(new Date(date), 'MMM d, yyyy');

/**
 * What is on record from the last certificate check. Nothing looks at the
 * certificate in between, so every wording is that of the last check: one that
 * fails takes "valid" away again.
 */
function CertificateState({ domain }: { domain: Domain }) {
  const { sslStatus, sslExpiresAt } = domain;
  const detailClass = 'mt-1 block text-xs text-muted-foreground';

  if (sslStatus === 'valid') {
    return (
      <div data-testid="certificate-state">
        <Badge variant="outline">
          <Shield className="mr-1 h-3 w-3" aria-hidden="true" />
          Valid at last check
        </Badge>
        {sslExpiresAt && <span className={detailClass}>until {day(sslExpiresAt)}</span>}
      </div>
    );
  }
  // Valid when it was checked, but that certificate has run out since: it may
  // have been renewed, which only a new check can tell
  if (sslStatus === 'stale' && sslExpiresAt) {
    return (
      <div data-testid="certificate-state">
        <Badge variant="outline" className="border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400">
          Check again
        </Badge>
        <span className={detailClass}>was valid until {day(sslExpiresAt)}</span>
      </div>
    );
  }
  if (sslStatus === 'expired' && sslExpiresAt) {
    return (
      <div data-testid="certificate-state">
        <Badge variant="outline" className="border-red-500/20 bg-red-500/10 text-red-600">
          Expired {day(sslExpiresAt)}
        </Badge>
      </div>
    );
  }
  // Never checked, or the last check found no certificate that is valid for the domain
  return (
    <div data-testid="certificate-state">
      <Badge variant="outline" className="text-muted-foreground">
        Not confirmed
      </Badge>
    </div>
  );
}

export default function DomainsPage() {
  const router = useRouter();

  // State
  const [wizardOpen, setWizardOpen] = React.useState(false);
  const [verificationModalOpen, setVerificationModalOpen] = React.useState(false);
  const [selectedDomain, setSelectedDomain] = React.useState<Domain | null>(null);
  const [transferDomain, setTransferDomain] = React.useState<Domain | null>(null);
  const [certificateDomain, setCertificateDomain] = React.useState<Domain | null>(null);
  const [searchQuery, setSearchQuery] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState<Domain['status'] | 'all'>('all');

  // Queries
  const { data, isLoading, error, refetch } = useDomains({
    search: searchQuery,
    status: statusFilter,
  });

  // Mutations
  const deleteMutation = useDeleteDomain();
  const cancelOffer = useCancelTransferOffer();
  const certificateCheck = useCheckCertificate();

  // Show error toast
  React.useEffect(() => {
    if (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to load domains';
      toast.error(errorMessage);
    }
  }, [error]);

  // Announce to screen readers
  React.useEffect(() => {
    if (!isLoading && data) {
      const domainCount = data.data?.length || 0;
      announceToScreenReader(`${domainCount} domain${domainCount !== 1 ? 's' : ''} loaded`);
    }
  }, [isLoading, data]);

  // Handlers
  const handleRefresh = () => {
    refetch();
    toast.success('Domains refreshed');
  };

  const handleVerify = (domain: Domain) => {
    setSelectedDomain(domain);
    setVerificationModalOpen(true);
  };

  const handleCheckCertificate = (domain: Domain) => {
    setCertificateDomain(domain);
    certificateCheck.mutate(domain._id);
  };

  const handleDelete = async (domain: Domain) => {
    if (
      !confirm(
        `Are you sure you want to delete "${domain.domain}"? This action cannot be undone.`
      )
    ) {
      return;
    }

    deleteMutation.mutate(domain._id);
  };

  const getStatusBadge = (status: Domain['status']) => {
    const variants: Record<Domain['status'], { variant: 'default' | 'secondary' | 'outline'; icon: React.ReactNode; className: string }> = {
      verified: {
        variant: 'default',
        icon: <CheckCircle2 className="h-3 w-3" />,
        className: 'bg-green-500/10 text-green-600 border-green-500/20 dark:bg-green-500/20 dark:text-green-400',
      },
      pending: {
        variant: 'secondary',
        icon: <Clock className="h-3 w-3" />,
        className: 'bg-yellow-500/10 text-yellow-600 border-yellow-500/20 dark:bg-yellow-500/20 dark:text-yellow-400',
      },
      inactive: {
        variant: 'outline',
        icon: <AlertCircle className="h-3 w-3" />,
        className: 'bg-gray-500/10 text-gray-600 border-gray-500/20 dark:bg-gray-500/20 dark:text-gray-400',
      },
    };

    const config = variants[status];

    return (
      <Badge variant={config.variant} className={config.className}>
        {config.icon}
        <span className="ml-1 capitalize">{status}</span>
      </Badge>
    );
  };

  const filteredDomains = React.useMemo(() => {
    if (!data?.data) return [];
    return data.data;
  }, [data]);

  return (
    <div className="space-y-6">
      {/* Header with geometric accent */}
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-purple-600 via-blue-600 to-cyan-500 p-8 text-white shadow-2xl">
        <div className="absolute inset-0 bg-[url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNjAiIGhlaWdodD0iNjAiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PGRlZnM+PHBhdHRlcm4gaWQ9ImdyaWQiIHdpZHRoPSI2MCIgaGVpZ2h0PSI2MCIgcGF0dGVyblVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+PHBhdGggZD0iTSAxMCAwIEwgMCAwIDAgMTAiIGZpbGw9Im5vbmUiIHN0cm9rZT0id2hpdGUiIHN0cm9rZS1vcGFjaXR5PSIwLjA1IiBzdHJva2Utd2lkdGg9IjEiLz48L3BhdHRlcm4+PC9kZWZzPjxyZWN0IHdpZHRoPSIxMDAlIiBoZWlnaHQ9IjEwMCUiIGZpbGw9InVybCgjZ3JpZCkiLz48L3N2Zz4=')] opacity-30" />
        <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-4xl font-bold tracking-tight">Custom Domains</h1>
            <p className="mt-2 text-lg text-white/90">
              Connect your own domains for branded short links
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Button
              variant="outline"
              onClick={() => router.push('/dashboard/domains/docs')}
              className="border-white/20 bg-white/10 text-white hover:bg-white/20 hover:text-white backdrop-blur-sm"
            >
              <BookOpen className="mr-2 h-4 w-4" />
              Documentation
            </Button>
            <Button
              variant="outline"
              onClick={handleRefresh}
              className="border-white/20 bg-white/10 text-white hover:bg-white/20 hover:text-white backdrop-blur-sm"
            >
              <RefreshCw className="mr-2 h-4 w-4" />
              Refresh
            </Button>
            <Button
              onClick={() => setWizardOpen(true)}
              className="bg-white text-purple-600 hover:bg-white/90 font-semibold shadow-lg"
            >
              <Plus className="mr-2 h-4 w-4" />
              Add Domain
            </Button>
          </div>
        </div>
      </div>

      {/* Error State */}
      {error && !isLoading && (
        <Card className="border-red-500/50 bg-red-500/10">
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <AlertCircle className="h-5 w-5 text-red-600" />
              <div className="flex-1">
                <p className="font-medium text-red-600">Failed to load domains</p>
                <p className="text-sm text-muted-foreground">
                  {error instanceof Error ? error.message : 'An unexpected error occurred'}
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={() => refetch()}>
                Try Again
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Stats Cards */}
      {data && !error && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
          <Card className="border-purple-500/20 bg-gradient-to-br from-purple-500/5 to-purple-500/10 hover:shadow-lg transition-all duration-300">
            <CardContent className="pt-6">
              <div className="flex items-center justify-between">
                <div className="text-sm font-medium text-muted-foreground">Total Domains</div>
                <div className="rounded-lg bg-purple-100 p-2 dark:bg-purple-950">
                  <Globe className="h-4 w-4 text-purple-600 dark:text-purple-400" />
                </div>
              </div>
              <div className="mt-2 text-3xl font-bold">{data.total}</div>
            </CardContent>
          </Card>

          <Card className="border-green-500/20 bg-gradient-to-br from-green-500/5 to-green-500/10 hover:shadow-lg transition-all duration-300">
            <CardContent className="pt-6">
              <div className="flex items-center justify-between">
                <div className="text-sm font-medium text-muted-foreground">Verified</div>
                <div className="rounded-lg bg-green-100 p-2 dark:bg-green-950">
                  <CheckCircle2 className="h-4 w-4 text-green-600 dark:text-green-400" />
                </div>
              </div>
              <div className="mt-2 text-3xl font-bold">
                {data.data.filter((d) => d.status === 'verified').length}
              </div>
            </CardContent>
          </Card>

          <Card className="border-yellow-500/20 bg-gradient-to-br from-yellow-500/5 to-yellow-500/10 hover:shadow-lg transition-all duration-300">
            <CardContent className="pt-6">
              <div className="flex items-center justify-between">
                <div className="text-sm font-medium text-muted-foreground">Pending</div>
                <div className="rounded-lg bg-yellow-100 p-2 dark:bg-yellow-950">
                  <Clock className="h-4 w-4 text-yellow-600 dark:text-yellow-400" />
                </div>
              </div>
              <div className="mt-2 text-3xl font-bold">
                {data.data.filter((d) => d.status === 'pending').length}
              </div>
            </CardContent>
          </Card>

          <Card
            data-testid="certificate-count"
            className="border-blue-500/20 bg-gradient-to-br from-blue-500/5 to-blue-500/10 hover:shadow-lg transition-all duration-300"
          >
            <CardContent className="pt-6">
              <div className="flex items-center justify-between">
                <div className="text-sm font-medium text-muted-foreground">
                  Certificate valid at last check
                </div>
                <div className="rounded-lg bg-blue-100 p-2 dark:bg-blue-950">
                  <Shield className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                </div>
              </div>
              <div className="mt-2 text-3xl font-bold">
                {data.data.filter((d) => d.sslStatus === 'valid').length}
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      <IncomingTransfers />

      {/* Search & Filters */}
      <Card>
        <CardContent className="pt-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search domains..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-10"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              {(['all', 'verified', 'pending', 'inactive'] as const).map(
                (status) => (
                  <Button
                    key={status}
                    variant={statusFilter === status ? 'default' : 'outline'}
                    size="sm"
                    onClick={() => setStatusFilter(status)}
                    className="capitalize"
                  >
                    {status}
                  </Button>
                )
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Domains Table */}
      <Card>
        <CardHeader>
          <CardTitle>Your Domains</CardTitle>
          <CardDescription>
            Manage and verify your custom domains for branded short links
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="space-y-3">
              {[...Array(5)].map((_, i) => (
                <Skeleton key={i} className="h-16 w-full" />
              ))}
            </div>
          ) : filteredDomains.length === 0 ? (
            <EmptyState
              icon={Globe}
              title="No domains found"
              description="Get started by adding your first custom domain"
              action={{
                label: 'Add Domain',
                onClick: () => setWizardOpen(true),
              }}
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Domain</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Certificate</TableHead>
                  <TableHead>Verification</TableHead>
                  <TableHead>Added</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredDomains.map((domain) => (
                  <TableRow key={domain._id}>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Globe className="h-4 w-4 text-muted-foreground" />
                        <span className="font-medium">{domain.domain}</span>
                      </div>
                      {domain.pendingTransfer && (
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                          <span className="break-all">
                            Offered to {domain.pendingTransfer.toEmail} until{' '}
                            {day(domain.pendingTransfer.expiresAt)}
                          </span>
                          <button
                            type="button"
                            className="rounded font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                            onClick={() => cancelOffer.mutate(domain._id)}
                            disabled={cancelOffer.isPending}
                            aria-label={`Cancel the transfer offer for ${domain.domain}`}
                          >
                            Cancel offer
                          </button>
                        </div>
                      )}
                    </TableCell>
                    <TableCell>{getStatusBadge(domain.status)}</TableCell>
                    <TableCell>
                      <CertificateState domain={domain} />
                    </TableCell>
                    <TableCell>
                      <span className="text-sm capitalize">{domain.verificationMethod}</span>
                    </TableCell>
                    <TableCell>
                      <span className="text-sm text-muted-foreground">
                        {new Date(domain.createdAt).toLocaleDateString()}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Actions for ${domain.domain}`}
                          >
                            <MoreVertical className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {domain.status === 'pending' && (
                            <>
                              <DropdownMenuItem onClick={() => handleVerify(domain)}>
                                <CheckCircle2 className="mr-2 h-4 w-4" />
                                Verify Domain
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                            </>
                          )}
                          <DropdownMenuItem
                            onClick={() => router.push(`/dashboard/domains/${domain._id}/analytics`)}
                          >
                            <BarChart3 className="mr-2 h-4 w-4" />
                            View Analytics
                          </DropdownMenuItem>
                          {domain.status !== 'pending' && (
                            <DropdownMenuItem onClick={() => handleCheckCertificate(domain)}>
                              <Shield className="mr-2 h-4 w-4" />
                              Check certificate
                            </DropdownMenuItem>
                          )}
                          {domain.status !== 'pending' && !domain.pendingTransfer && (
                            <DropdownMenuItem onClick={() => setTransferDomain(domain)}>
                              <ArrowRightLeft className="mr-2 h-4 w-4" />
                              Transfer to another account
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            onClick={() => handleDelete(domain)}
                            className="text-red-600 focus:text-red-600"
                          >
                            <Trash2 className="mr-2 h-4 w-4" />
                            Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Modals */}
      <AddDomainWizard
        open={wizardOpen}
        onOpenChange={setWizardOpen}
        onSuccess={() => {
          refetch();
          setWizardOpen(false);
        }}
      />

      {selectedDomain && (
        <VerificationStatus
          key={selectedDomain._id}
          open={verificationModalOpen}
          onOpenChange={setVerificationModalOpen}
          domain={selectedDomain}
          onVerified={() => {
            refetch();
            setVerificationModalOpen(false);
          }}
        />
      )}

      {transferDomain && (
        <TransferOfferDialog
          domain={transferDomain}
          onOpenChange={(open) => !open && setTransferDomain(null)}
        />
      )}

      {certificateDomain && (
        <CertificateDialog
          domain={certificateDomain}
          check={certificateCheck}
          onOpenChange={(open) => !open && setCertificateDomain(null)}
        />
      )}
    </div>
  );
}
