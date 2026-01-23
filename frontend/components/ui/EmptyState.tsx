'use client';

import { LucideIcon, Inbox, Link2, BarChart3 } from 'lucide-react';
import { Button } from './Button';
import { cn } from '@/lib/utils';

interface EmptyStateProps {
  icon?: LucideIcon;
  title: string;
  description: string;
  action?: {
    label: string;
    onClick: () => void;
  };
  className?: string;
}

export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
  className
}: EmptyStateProps) {
  return (
    <div className={cn(
      'flex flex-col items-center justify-center py-12 px-4 text-center',
      className
    )}>
      <div className="w-16 h-16 rounded-full bg-accent flex items-center justify-center mb-4 transition-all duration-300 hover:scale-110">
        <Icon className="w-8 h-8 text-primary" />
      </div>
      <h3 className="text-lg font-semibold text-foreground mb-2">
        {title}
      </h3>
      <p className="text-muted-foreground max-w-sm mb-6">
        {description}
      </p>
      {action && (
        <Button onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </div>
  );
}

// Preset empty states
export function EmptyLinks({ onCreateLink }: { onCreateLink: () => void }) {
  return (
    <EmptyState
      icon={Link2}
      title="No links yet"
      description="Create your first shortened link to start tracking clicks and analytics."
      action={{ label: 'Create Link', onClick: onCreateLink }}
    />
  );
}

export function EmptyAnalytics() {
  return (
    <EmptyState
      icon={BarChart3}
      title="No analytics data"
      description="Analytics will appear here once your links start receiving clicks."
    />
  );
}
