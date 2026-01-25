'use client';

import React from 'react';
import { Globe, Check, ChevronsUpDown } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
} from '@/components/ui/command';
import { useDomains } from '@/hooks/useDomains';
import { cn } from '@/lib/utils';
import { Skeleton } from '@/components/ui/skeleton';

interface DomainSwitcherProps {
  value?: string;
  onValueChange: (domainId: string) => void;
  className?: string;
  placeholder?: string;
}

const STORAGE_KEY = 'preferred-domain-id';

export function DomainSwitcher({
  value,
  onValueChange,
  className,
  placeholder = 'Select domain...',
}: DomainSwitcherProps) {
  const [open, setOpen] = React.useState(false);
  const [selectedValue, setSelectedValue] = React.useState(value || '');

  // Load preferred domain from localStorage on mount
  React.useEffect(() => {
    if (!value) {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) {
        setSelectedValue(stored);
        onValueChange(stored);
      }
    }
  }, [value, onValueChange]);

  // Fetch only verified domains
  const { data, isLoading } = useDomains({
    status: 'verified',
    limit: 100,
  });

  const verifiedDomains = data?.data || [];

  // Find selected domain
  const selectedDomain = verifiedDomains.find((d) => d._id === selectedValue);

  const handleSelect = (domainId: string) => {
    setSelectedValue(domainId);
    onValueChange(domainId);
    setOpen(false);
    // Persist selection
    localStorage.setItem(STORAGE_KEY, domainId);
  };

  if (isLoading) {
    return (
      <div className={className}>
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }

  if (verifiedDomains.length === 0) {
    return (
      <div className={cn('rounded-lg border border-dashed border-gray-300 bg-gray-50 p-4 dark:border-gray-700 dark:bg-gray-900', className)}>
        <div className="flex items-center gap-3">
          <Globe className="h-5 w-5 text-muted-foreground" />
          <div className="flex-1">
            <p className="text-sm font-medium text-gray-900 dark:text-gray-100">
              No verified domains
            </p>
            <p className="text-xs text-muted-foreground">
              Add and verify a custom domain to use it for your links
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className={cn('w-full justify-between', className)}
        >
          {selectedDomain ? (
            <span className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-muted-foreground" />
              <span className="truncate">{selectedDomain.domain}</span>
            </span>
          ) : (
            <span className="text-muted-foreground">{placeholder}</span>
          )}
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-full min-w-[var(--radix-popover-trigger-width)] p-0" align="start">
        <Command>
          <CommandInput placeholder="Search domains..." />
          <CommandEmpty>No domain found.</CommandEmpty>
          <CommandGroup>
            {verifiedDomains.map((domain) => (
              <CommandItem
                key={domain._id}
                value={domain.domain}
                onSelect={() => handleSelect(domain._id)}
                className="cursor-pointer"
              >
                <Check
                  className={cn(
                    'mr-2 h-4 w-4',
                    selectedValue === domain._id ? 'opacity-100' : 'opacity-0'
                  )}
                />
                <Globe className="mr-2 h-4 w-4 text-muted-foreground" />
                <span className="flex-1 truncate">{domain.domain}</span>
                {domain.isDefault && (
                  <span className="ml-2 text-xs text-muted-foreground">(Default)</span>
                )}
              </CommandItem>
            ))}
          </CommandGroup>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Hook to manage domain switcher state with localStorage persistence
 */
export function usePreferredDomain() {
  const [domainId, setDomainId] = React.useState<string>('');

  React.useEffect(() => {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) {
      setDomainId(stored);
    }
  }, []);

  const updateDomain = React.useCallback((id: string) => {
    setDomainId(id);
    localStorage.setItem(STORAGE_KEY, id);
  }, []);

  const clearDomain = React.useCallback(() => {
    setDomainId('');
    localStorage.removeItem(STORAGE_KEY);
  }, []);

  return {
    domainId,
    setDomainId: updateDomain,
    clearDomainId: clearDomain,
  };
}
