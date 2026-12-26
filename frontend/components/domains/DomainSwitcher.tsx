'use client';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

/** A select item needs a value; this one stands for "no custom domain" */
const DEFAULT = 'default';

interface DomainSwitcherProps {
  /** Id of the control, for its label */
  id: string;
  /** Hostnames to choose from */
  domains: string[];
  /** The chosen hostname, or '' for the service's own domain */
  value: string;
  onValueChange: (hostname: string) => void;
  className?: string;
}

/** Chooses between the service's own domain and custom domains */
export function DomainSwitcher({ id, domains, value, onValueChange, className }: DomainSwitcherProps) {
  return (
    <Select
      value={value || DEFAULT}
      onValueChange={(chosen) => onValueChange(chosen === DEFAULT ? '' : chosen)}
    >
      <SelectTrigger id={id} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={DEFAULT}>Default domain</SelectItem>
        {domains.map((hostname) => (
          <SelectItem key={hostname} value={hostname}>
            {hostname}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
