'use client';

import { useState } from 'react';
import Link from 'next/link';
import { formatDistanceToNow } from 'date-fns';
import { motion } from 'framer-motion';
import { useQuery } from '@tanstack/react-query';
import {
  ExternalLink,
  Copy,
  MoreVertical,
  Trash2,
  Edit,
  BarChart,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/Button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Badge } from '@/components/ui/badge';
import { getLinks } from '@/lib/api/links';
import { useDeleteLink } from '@/hooks/useLinks';
import type { Link as LinkType } from '@/types';

interface LinkItem {
  id: string;
  slug: string;
  originalUrl: string;
  shortUrl?: string;
  clicks: number;
  createdAt: Date;
  isActive: boolean;
}

interface RecentLinksProps {
  links?: LinkItem[];
  loading?: boolean;
}

export function RecentLinks({ links: propLinks, loading: propLoading = false }: RecentLinksProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Fetch recent links from API if no links prop provided
  const {
    data: fetchedLinksData,
    isLoading: isFetching,
    error,
  } = useQuery({
    queryKey: ['recent-links', { page: 1, limit: 4, sortBy: 'createdAt', sortOrder: 'desc' }],
    queryFn: () => getLinks({ page: 1, limit: 4, sortBy: 'createdAt', sortOrder: 'desc' }),
    enabled: !propLinks, // Only fetch if no links prop provided
    staleTime: 30000, // 30 seconds
  });

  // Transform fetched links to LinkItem format
  const transformedLinks: LinkItem[] = fetchedLinksData?.data
    ? fetchedLinksData.data.map((link: LinkType) => ({
        id: link._id,
        slug: link.slug,
        originalUrl: link.originalUrl,
        shortUrl: link.shortUrl,
        clicks: link.clicks,
        createdAt: new Date(link.createdAt),
        isActive: link.isActive,
      }))
    : [];

  // Use prop links if provided, otherwise use transformed fetched links
  const links = propLinks || transformedLinks;
  const loading = propLoading || isFetching;

  const deleteMutation = useDeleteLink();

  const handleDelete = (link: LinkItem) => {
    if (confirm(`Are you sure you want to delete the link "${link.slug}"?`)) {
      deleteMutation.mutate(link.id);
    }
  };

  const handleCopy = async ({ slug, id, shortUrl = `${window.location.origin}/${slug}` }: LinkItem) => {
    await navigator.clipboard.writeText(shortUrl);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>Recent Links</CardTitle>
        <Link href="/dashboard/links">
          <Button variant="ghost" size="sm">
            View All
          </Button>
        </Link>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="space-y-4">
            {[...Array(4)].map((_, i) => (
              <div key={i} className="flex items-center gap-4">
                <div className="h-10 w-10 animate-pulse rounded bg-muted" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-3/4 animate-pulse rounded bg-muted" />
                  <div className="h-3 w-1/2 animate-pulse rounded bg-muted" />
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <ExternalLink className="mb-2 h-12 w-12 text-muted-foreground/50" />
            <p className="text-sm font-medium">Failed to load links</p>
            <p className="text-xs text-muted-foreground">
              Please try refreshing the page
            </p>
          </div>
        ) : links.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <ExternalLink className="mb-2 h-12 w-12 text-muted-foreground/50" />
            <p className="text-sm font-medium">No links yet</p>
            <p className="text-xs text-muted-foreground">
              Create your first short link to get started
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {links.map((link, index) => (
              <motion.div
                key={link.id}
                initial={{ opacity: 0, x: -20 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: index * 0.1, duration: 0.3 }}
                className="flex items-start gap-3 rounded-lg border border-border p-3 transition-colors hover:bg-muted/50"
              >
                {/* Icon */}
                <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-primary/10">
                  <ExternalLink className="h-5 w-5 text-primary" />
                </div>

                {/* Content */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-medium truncate">
                          /{link.slug}
                        </p>
                        {!link.isActive && (
                          <Badge variant="secondary" className="text-xs">
                            Inactive
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground truncate mt-0.5">
                        {link.originalUrl}
                      </p>
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Link options">
                          <MoreVertical className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          onClick={() => handleCopy(link)}
                        >
                          <Copy className="mr-2 h-4 w-4" />
                          {copiedId === link.id ? 'Copied!' : 'Copy Link'}
                        </DropdownMenuItem>
                        <DropdownMenuItem asChild>
                          <Link href={`/dashboard/analytics/${link.id}`}>
                            <BarChart className="mr-2 h-4 w-4" />
                            View Analytics
                          </Link>
                        </DropdownMenuItem>
                        <DropdownMenuItem asChild>
                          <Link href={`/dashboard/links?edit=${link.id}`}>
                            <Edit className="mr-2 h-4 w-4" />
                            Edit Link
                          </Link>
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          onClick={() => handleDelete(link)}
                          className="text-red-600 focus:bg-red-100 focus:text-red-700 dark:text-red-400 dark:focus:bg-red-950">
                          <Trash2 className="mr-2 h-4 w-4" />
                          Delete Link
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>

                  {/* Stats */}
                  <div className="flex items-center gap-4 mt-2 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <BarChart className="h-3 w-3" />
                      {link.clicks.toLocaleString()} clicks
                    </span>
                    <span>
                      {formatDistanceToNow(link.createdAt, { addSuffix: true })}
                    </span>
                  </div>
                </div>
              </motion.div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
