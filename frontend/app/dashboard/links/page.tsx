'use client';

import React from 'react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Plus,
  Upload,
  RefreshCw,
  AlertCircle,
  Link as LinkIcon,
  TrendingUp,
  MousePointerClick,
} from 'lucide-react';
import { Button } from '@/components/ui';
import { LinksTable } from '@/components/links/LinksTable';
import { FilterToolbar } from '@/components/links/FilterToolbar';
import { BulkActionsBar } from '@/components/links/BulkActionsBar';
import { Pagination } from '@/components/links/Pagination';
import {
  useLinks,
  useTags,
  useBulkDeleteLinks,
  useExportLinks,
  useBulkAddTags,
  useBulkSetStatus,
} from '@/hooks/useLinks';
import { getLinkById } from '@/lib/api/links';
import type { Link, LinkFilters } from '@/types';
import { useLinkStore } from '@/stores/link-store';
import { toast } from 'sonner';
import { announceToScreenReader } from '@/lib/accessibility';

// Dynamically import modal/dialog components to reduce initial bundle
const CreateLinkModal = dynamic(() => import('@/components/links/CreateLinkModal').then((mod) => ({ default: mod.CreateLinkModal })), {
  ssr: false,
});

const EditLinkModal = dynamic(() => import('@/components/links/EditLinkModal').then((mod) => ({ default: mod.EditLinkModal })), {
  ssr: false,
});

const QRCodeGenerator = dynamic(() => import('@/components/links/QRCodeGenerator').then((mod) => ({ default: mod.QRCodeGenerator })), {
  ssr: false,
});

const ShareLinkDialog = dynamic(() => import('@/components/links/ShareLinkDialog').then((mod) => ({ default: mod.ShareLinkDialog })), {
  ssr: false,
});

const ImportExportDialog = dynamic(() => import('@/components/links/ImportExportDialog').then((mod) => ({ default: mod.ImportExportDialog })), {
  ssr: false,
});

// Use the backend URL for short links (where redirects are handled)
// Falls back to environment variable or default backend URL
const SHORT_URL_BASE = process.env.NEXT_PUBLIC_SHORT_URL_BASE || 'http://localhost:5000';

/**
 * Handles /dashboard/links?create=1, ?import=1 and ?edit=<id>, then drops the
 * parameter so that the same link works again. Separate component because
 * useSearchParams needs a Suspense boundary.
 */
function DeepLinks({
  onCreate,
  onImport,
  onEdit,
}: {
  onCreate: () => void;
  onImport: () => void;
  onEdit: (id: string) => void;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const create = searchParams.get('create') === '1';
  const importing = searchParams.get('import') === '1';
  const editId = searchParams.get('edit');

  React.useEffect(() => {
    if (!create && !importing && !editId) return;
    if (create) onCreate();
    if (importing) onImport();
    if (editId) onEdit(editId);
    router.replace('/dashboard/links', { scroll: false });
  }, [create, importing, editId, onCreate, onImport, onEdit, router]);

  return null;
}

export default function LinksPage() {
  // Router
  const router = useRouter();

  // State
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);
  const [createModalOpen, setCreateModalOpen] = React.useState(false);
  const [editModalOpen, setEditModalOpen] = React.useState(false);
  const [qrCodeModalOpen, setQRCodeModalOpen] = React.useState(false);
  const [shareModalOpen, setShareModalOpen] = React.useState(false);
  const [importExportModalOpen, setImportExportModalOpen] = React.useState(false);
  const [selectedLink, setSelectedLink] = React.useState<Link | null>(null);

  const openImportExport = React.useCallback(() => setImportExportModalOpen(true), []);
  const openCreate = React.useCallback(() => setCreateModalOpen(true), []);
  const openEditById = React.useCallback((id: string) => {
    getLinkById(id)
      .then((link) => {
        setSelectedLink(link);
        setEditModalOpen(true);
      })
      .catch((err: { message?: string }) => toast.error(err.message || 'Link not found'));
  }, []);

  // Store
  const { filters, page, limit, setFilters, setPage, setLimit, resetFilters } = useLinkStore();

  // Queries
  const { data, isLoading, error, refetch } = useLinks({ ...filters, page, limit });
  const { data: tags } = useTags();

  // Show error toast when links fail to load
  React.useEffect(() => {
    if (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to load links';
      toast.error(errorMessage);
    }
  }, [error]);

  // Announce content loaded to screen readers
  React.useEffect(() => {
    if (!isLoading && data) {
      const linkCount = data.data?.length || 0;
      announceToScreenReader(`${linkCount} link${linkCount !== 1 ? 's' : ''} loaded`);
    }
  }, [isLoading, data]);

  // Mutations
  const bulkDeleteMutation = useBulkDeleteLinks();
  const exportMutation = useExportLinks();
  const bulkAddTagsMutation = useBulkAddTags();
  const bulkStatusMutation = useBulkSetStatus();

  // Handlers
  const handleFiltersChange = (newFilters: Partial<LinkFilters>) => {
    setFilters(newFilters);
    setPage(1); // Reset to first page when filters change
  };

  const handleClearFilters = () => {
    resetFilters();
    setPage(1);
  };

  const handlePageChange = (newPage: number) => {
    setPage(newPage);
  };

  const handlePageSizeChange = (newSize: number) => {
    setLimit(newSize);
    setPage(1);
  };

  const handleSort = (field: string) => {
    const newSortOrder =
      filters.sortBy === field && filters.sortOrder === 'desc' ? 'asc' : 'desc';
    setFilters({ sortBy: field as LinkFilters['sortBy'], sortOrder: newSortOrder });
  };

  const handleEdit = (link: Link) => {
    setSelectedLink(link);
    setEditModalOpen(true);
  };

  const handleDelete = (link: Link) => {
    // Deleting deactivates: the link stays in the list and keeps its analytics
    if (
      confirm(
        `Delete the link "${link.slug}"? It stops redirecting and stays in your list as inactive.`
      )
    ) {
      bulkDeleteMutation.mutate([link._id], {
        onSuccess: () => {
          setSelectedIds((prev) => prev.filter((id) => id !== link._id));
        },
      });
    }
  };

  const handleViewAnalytics = (link: Link) => {
    // Navigate to analytics page
    router.push(`/dashboard/analytics/${link._id}`);
  };

  const handleShowQR = (link: Link) => {
    setSelectedLink(link);
    setQRCodeModalOpen(true);
  };

  const handleShare = (link: Link) => {
    setSelectedLink(link);
    setShareModalOpen(true);
  };

  const handleBulkExport = (format: 'csv' | 'json') => {
    if (selectedIds.length === 0) return;

    exportMutation.mutate({ format, params: { linkIds: selectedIds } });
  };

  const handleBulkDelete = () => {
    bulkDeleteMutation.mutate(selectedIds, {
      onSuccess: () => {
        setSelectedIds([]);
      },
    });
  };

  const setSelectedStatus = (isActive: boolean) => {
    bulkStatusMutation.mutate(
      { linkIds: selectedIds, isActive },
      {
        // Keep only the links that failed selected, so they can be retried
        onSuccess: (result) =>
          setSelectedIds(result.results.filter((r) => !r.success).map((r) => r.linkId)),
      }
    );
  };

  const handleBulkActivate = () => setSelectedStatus(true);
  const handleBulkDeactivate = () => setSelectedStatus(false);

  const handleBulkAddTags = () => {
    const tagsInput = prompt('Enter tags (comma-separated):');
    if (!tagsInput) return;

    const newTags = tagsInput.split(',').map((tag) => tag.trim()).filter(Boolean);
    if (newTags.length === 0) return;

    bulkAddTagsMutation.mutate(
      { linkIds: selectedIds, tags: newTags },
      {
        onSuccess: (result) =>
          setSelectedIds(result.results.filter((r) => !r.success).map((r) => r.linkId)),
      }
    );
  };

  const handleRefresh = () => {
    refetch();
    toast.success('Links refreshed');
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-3xl font-bold">Links</h1>
          <p className="text-muted-foreground">
            Manage your shortened links and track their performance
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={handleRefresh}>
            <RefreshCw className="mr-2 h-4 w-4" />
            Refresh
          </Button>
          <Button variant="outline" onClick={() => setImportExportModalOpen(true)}>
            <Upload className="mr-2 h-4 w-4" />
            Import/Export
          </Button>
          <Button
            onClick={() => setCreateModalOpen(true)}
            className="bg-gradient-to-r from-orange-500 to-orange-600 hover:from-orange-600 hover:to-orange-700 text-white font-semibold shadow-md"
          >
            <Plus className="mr-2 h-4 w-4" />
            Create Link
          </Button>
        </div>
      </div>

      {/* Error State */}
      {error && !isLoading && (
        <div className="rounded-lg border border-destructive/50 bg-destructive/10 p-4">
          <div className="flex items-center gap-3">
            <AlertCircle className="h-5 w-5 text-destructive" />
            <div className="flex-1">
              <p className="font-medium text-destructive">Failed to load links</p>
              <p className="text-sm text-muted-foreground">
                {error instanceof Error ? error.message : 'An unexpected error occurred'}
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={() => refetch()}>
              Try Again
            </Button>
          </div>
        </div>
      )}

      {/* Stats Cards */}
      {data && !error && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="rounded-lg border bg-card p-6 hover:shadow-md transition-shadow">
            <div className="flex items-center justify-between">
              <div className="text-sm font-medium text-muted-foreground">
                Total Links
              </div>
              <div className="rounded-lg bg-orange-100 p-2 dark:bg-orange-950">
                <LinkIcon className="h-4 w-4 text-orange-600 dark:text-orange-400" />
              </div>
            </div>
            <div className="mt-2 text-3xl font-bold">{data.total}</div>
          </div>
          <div className="rounded-lg border bg-card p-6 hover:shadow-md transition-shadow">
            <div className="flex items-center justify-between">
              <div className="text-sm font-medium text-muted-foreground">
                Active Links
              </div>
              <div className="rounded-lg bg-orange-100 p-2 dark:bg-orange-950">
                <TrendingUp className="h-4 w-4 text-orange-600 dark:text-orange-400" />
              </div>
            </div>
            <div className="mt-2 text-3xl font-bold">
              {data.data.filter((l) => l.isActive).length}
            </div>
          </div>
          <div className="rounded-lg border bg-card p-6 hover:shadow-md transition-shadow">
            <div className="flex items-center justify-between">
              <div className="text-sm font-medium text-muted-foreground">
                Total Clicks
              </div>
              <div className="rounded-lg bg-orange-100 p-2 dark:bg-orange-950">
                <MousePointerClick className="h-4 w-4 text-orange-600 dark:text-orange-400" />
              </div>
            </div>
            <div className="mt-2 text-3xl font-bold">
              {data.data.reduce((sum, l) => sum + l.clicks, 0).toLocaleString()}
            </div>
          </div>
        </div>
      )}

      {/* Filters */}
      <FilterToolbar
        filters={filters}
        onFiltersChange={handleFiltersChange}
        onClearFilters={handleClearFilters}
        availableTags={tags || []}
      />

      {/* Bulk Actions */}
      <BulkActionsBar
        selectedCount={selectedIds.length}
        onExport={handleBulkExport}
        onDelete={handleBulkDelete}
        onActivate={handleBulkActivate}
        onDeactivate={handleBulkDeactivate}
        onAddTags={handleBulkAddTags}
        onClearSelection={() => setSelectedIds([])}
      />

      {/* Table */}
      <LinksTable
        links={data?.data || []}
        isLoading={isLoading}
        selectedIds={selectedIds}
        onSelectionChange={setSelectedIds}
        onEdit={handleEdit}
        onDelete={handleDelete}
        onViewAnalytics={handleViewAnalytics}
        onShowQR={handleShowQR}
        onShare={handleShare}
        baseUrl={SHORT_URL_BASE}
        sortBy={filters.sortBy}
        sortOrder={filters.sortOrder}
        onSort={handleSort}
      />

      {/* Pagination */}
      {data && data.totalPages > 1 && (
        <Pagination
          currentPage={page}
          totalPages={data.totalPages}
          pageSize={limit}
          totalItems={data.total}
          onPageChange={handlePageChange}
          onPageSizeChange={handlePageSizeChange}
        />
      )}

      <React.Suspense fallback={null}>
        <DeepLinks onCreate={openCreate} onImport={openImportExport} onEdit={openEditById} />
      </React.Suspense>

      {/* Modals */}
      <CreateLinkModal
        open={createModalOpen}
        onOpenChange={setCreateModalOpen}
        onSuccess={() => {
          refetch();
        }}
      />

      {selectedLink && (
        <>
          <EditLinkModal
            open={editModalOpen}
            onOpenChange={setEditModalOpen}
            link={selectedLink}
            onDeleted={() => {
              setSelectedIds((prev) => prev.filter((id) => id !== selectedLink._id));
            }}
          />

          <QRCodeGenerator
            open={qrCodeModalOpen}
            onOpenChange={setQRCodeModalOpen}
            url={`${SHORT_URL_BASE}/${selectedLink.slug}`}
            title={selectedLink.title || selectedLink.slug}
          />

          <ShareLinkDialog
            open={shareModalOpen}
            onOpenChange={setShareModalOpen}
            url={`${SHORT_URL_BASE}/${selectedLink.slug}`}
            title={selectedLink.title || selectedLink.slug}
            onShowQRCode={() => {
              setShareModalOpen(false);
              setQRCodeModalOpen(true);
            }}
          />
        </>
      )}

      <ImportExportDialog
        open={importExportModalOpen}
        onOpenChange={setImportExportModalOpen}
      />
    </div>
  );
}
