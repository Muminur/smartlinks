'use client';

import React from 'react';
import { Settings, Trash2, Power, Shield, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Separator } from '@/components/ui/separator';
import { useUpdateDomain, useDeleteDomain } from '@/hooks/useDomains';
import type { Domain } from '@/lib/api/domains';

interface DomainSettingsPanelProps {
  domain: Domain;
  onDeleted?: () => void;
  className?: string;
}

export function DomainSettingsPanel({ domain, onDeleted, className }: DomainSettingsPanelProps) {
  const updateMutation = useUpdateDomain();
  const deleteMutation = useDeleteDomain();

  const [isActive, setIsActive] = React.useState(domain.status === 'active');
  const [sslEnabled, setSslEnabled] = React.useState(domain.sslStatus === 'active');
  const [deleteDialogOpen, setDeleteDialogOpen] = React.useState(false);

  // Sync local state with domain prop changes
  React.useEffect(() => {
    setIsActive(domain.status === 'active');
    setSslEnabled(domain.sslStatus === 'active');
  }, [domain.status, domain.sslStatus]);

  const handleToggleActive = async (checked: boolean) => {
    setIsActive(checked);
    updateMutation.mutate(
      {
        id: domain._id,
        data: { isActive: checked }
      },
      {
        onError: () => {
          // Revert on error
          setIsActive(!checked);
        },
      }
    );
  };

  const handleToggleSSL = async (checked: boolean) => {
    setSslEnabled(checked);
    updateMutation.mutate(
      {
        id: domain._id,
        data: { sslEnabled: checked }
      },
      {
        onError: () => {
          // Revert on error
          setSslEnabled(!checked);
        },
      }
    );
  };

  const handleDelete = async () => {
    deleteMutation.mutate(domain._id, {
      onSuccess: () => {
        setDeleteDialogOpen(false);
        onDeleted?.();
      },
    });
  };

  return (
    <Card className={className}>
      <CardHeader>
        <div className="flex items-center gap-2">
          <div className="rounded-lg bg-orange-100 p-2 dark:bg-orange-950">
            <Settings className="h-5 w-5 text-orange-600 dark:text-orange-400" />
          </div>
          <div>
            <CardTitle>Domain Settings</CardTitle>
            <CardDescription>Manage your domain configuration</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {/* Domain Status Toggle */}
        <div className="flex items-center justify-between">
          <div className="space-y-0.5">
            <Label htmlFor="active-toggle" className="text-base font-medium flex items-center gap-2">
              <Power className="h-4 w-4" />
              Domain Status
            </Label>
            <p className="text-sm text-muted-foreground">
              {isActive ? 'Domain is active and accepting traffic' : 'Domain is inactive'}
            </p>
          </div>
          <Switch
            id="active-toggle"
            checked={isActive}
            onCheckedChange={handleToggleActive}
            disabled={updateMutation.isPending || domain.status === 'pending'}
          />
        </div>

        <Separator />

        {/* SSL Auto-Renewal Toggle */}
        <div className="flex items-center justify-between">
          <div className="space-y-0.5">
            <Label htmlFor="ssl-toggle" className="text-base font-medium flex items-center gap-2">
              <Shield className="h-4 w-4" />
              SSL Auto-Renewal
            </Label>
            <p className="text-sm text-muted-foreground">
              Automatically renew SSL certificates before expiration
            </p>
          </div>
          <Switch
            id="ssl-toggle"
            checked={sslEnabled}
            onCheckedChange={handleToggleSSL}
            disabled={updateMutation.isPending || domain.status === 'pending'}
          />
        </div>

        <Separator />

        {/* Danger Zone */}
        <div className="space-y-4">
          <div className="flex items-start gap-2">
            <AlertTriangle className="h-5 w-5 text-red-600 dark:text-red-400 mt-0.5" />
            <div>
              <h4 className="text-base font-medium text-red-600 dark:text-red-400">Danger Zone</h4>
              <p className="text-sm text-muted-foreground">
                Irreversible actions that will affect your domain and associated links
              </p>
            </div>
          </div>

          {/* Delete Domain */}
          <div className="rounded-lg border border-red-500/20 bg-red-500/5 p-4">
            <div className="flex items-start justify-between gap-4">
              <div className="flex-1">
                <h5 className="font-medium text-gray-900 dark:text-gray-100">Delete Domain</h5>
                <p className="mt-1 text-sm text-muted-foreground">
                  Permanently delete this domain. All associated short links will stop working. This action cannot be undone.
                </p>
              </div>
              <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
                <AlertDialogTrigger asChild>
                  <Button
                    variant="outline"
                    className="shrink-0 border-red-500/50 bg-red-500/10 text-red-600 hover:bg-red-500/20 hover:text-red-700 dark:text-red-400"
                    disabled={deleteMutation.isPending}
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Delete
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Are you absolutely sure?</AlertDialogTitle>
                    <AlertDialogDescription>
                      This will permanently delete the domain <strong>{domain.domain}</strong> and all its
                      associated data. All short links using this domain will stop working immediately.
                      <br />
                      <br />
                      This action cannot be undone.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={handleDelete}
                      className="bg-red-600 hover:bg-red-700 text-white"
                      disabled={deleteMutation.isPending}
                    >
                      {deleteMutation.isPending ? 'Deleting...' : 'Delete Domain'}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          </div>

          {/* Warning if domain is default */}
          {domain.isDefault && (
            <div className="flex items-start gap-2 rounded-lg bg-yellow-500/10 p-3 border border-yellow-500/20">
              <AlertTriangle className="h-4 w-4 text-yellow-600 dark:text-yellow-400 mt-0.5 shrink-0" />
              <p className="text-sm text-yellow-700 dark:text-yellow-300">
                This is your default domain. Deleting it will affect how new links are created. Consider setting a different domain as default first.
              </p>
            </div>
          )}
        </div>

        {/* Loading State */}
        {updateMutation.isPending && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            <span>Updating settings...</span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
