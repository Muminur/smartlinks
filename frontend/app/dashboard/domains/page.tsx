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
  Settings,
  Star,
  BarChart3,
  BookOpen,
} from 'lucide-react';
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
import { useDomains, useDeleteDomain, useSetDefaultDomain } from '@/hooks/useDomains';
import type { Domain } from '@/lib/api/domains';
import { toast } from 'sonner';
import { announceToScreenReader } from '@/lib/accessibility';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { useRouter } from 'next/navigation';

export default function DomainsPage() {
  const router = useRouter();

  // State
  const [wizardOpen, setWizardOpen] = React.useState(false);
  const [verificationModalOpen, setVerificationModalOpen] = React.useState(false);
  const [selectedDomain, setSelectedDomain] = React.useState<Domain | null>(null);
  const [searchQuery, setSearchQuery] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState<Domain['status'] | 'all'>('all');

  // Queries
  const { data, isLoading, error, refetch } = useDomains({
    search: searchQuery,
    status: statusFilter,
  });

  // Mutations
  const deleteMutation = useDeleteDomain();
  const setDefaultMutation = useSetDefaultDomain();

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

  const handleSetDefault = async (domain: Domain) => {
    setDefaultMutation.mutate(domain._id);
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
      active: {
        variant: 'default',
        icon: <Shield className="h-3 w-3" />,
        className: 'bg-blue-500/10 text-blue-600 border-blue-500/20 dark:bg-blue-500/20 dark:text-blue-400',
      },
      inactive: {
        variant: 'outline',
        icon: <AlertCircle className="h-3 w-3" />,
        className: 'bg-gray-500/10 text-gray-600 border-gray-500/20 dark:bg-gray-500/20 dark:text-gray-400',
      },
      failed: {
        variant: 'outline',
        icon: <AlertCircle className="h-3 w-3" />,
        className: 'bg-red-500/10 text-red-600 border-red-500/20 dark:bg-red-500/20 dark:text-red-400',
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
        <div className="grid gap-4 md:grid-cols-4">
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
                {data.data.filter((d) => d.status === 'verified' || d.status === 'active').length}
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

          <Card className="border-blue-500/20 bg-gradient-to-br from-blue-500/5 to-blue-500/10 hover:shadow-lg transition-all duration-300">
            <CardContent className="pt-6">
              <div className="flex items-center justify-between">
                <div className="text-sm font-medium text-muted-foreground">SSL Protected</div>
                <div className="rounded-lg bg-blue-100 p-2 dark:bg-blue-950">
                  <Shield className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                </div>
              </div>
              <div className="mt-2 text-3xl font-bold">
                {data.data.filter((d) => d.sslStatus === 'active').length}
              </div>
            </CardContent>
          </Card>
        </div>
      )}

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
            <div className="flex gap-2">
              {(['all', 'verified', 'pending', 'active', 'inactive', 'failed'] as const).map(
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
                  <TableHead>SSL</TableHead>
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
                        {domain.isDefault && (
                          <Star className="h-4 w-4 fill-yellow-500 text-yellow-500" />
                        )}
                      </div>
                    </TableCell>
                    <TableCell>{getStatusBadge(domain.status)}</TableCell>
                    <TableCell>
                      {domain.sslStatus === 'active' ? (
                        <Badge className="bg-green-500/10 text-green-600 border-green-500/20">
                          <Shield className="h-3 w-3 mr-1" />
                          Active
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-muted-foreground">
                          None
                        </Badge>
                      )}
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
                          <Button variant="ghost" size="icon">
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
                          {!domain.isDefault && domain.status === 'verified' && (
                            <DropdownMenuItem onClick={() => handleSetDefault(domain)}>
                              <Star className="mr-2 h-4 w-4" />
                              Set as Default
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem
                            onClick={() => router.push(`/dashboard/domains/${domain._id}/analytics`)}
                          >
                            <BarChart3 className="mr-2 h-4 w-4" />
                            View Analytics
                          </DropdownMenuItem>
                          <DropdownMenuItem>
                            <Settings className="mr-2 h-4 w-4" />
                            Settings
                          </DropdownMenuItem>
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
          open={verificationModalOpen}
          onOpenChange={setVerificationModalOpen}
          domain={selectedDomain}
          onVerified={() => {
            refetch();
            setVerificationModalOpen(false);
          }}
        />
      )}
    </div>
  );
}
