'use client';

import { cn } from '@/lib/utils';
import { cva, type VariantProps } from 'class-variance-authority';

const spinnerVariants = cva(
  'animate-spin rounded-full border-2 border-current border-t-transparent',
  {
    variants: {
      size: {
        sm: 'h-4 w-4',
        default: 'h-8 w-8',
        lg: 'h-12 w-12',
        xl: 'h-16 w-16',
      },
      variant: {
        default: 'text-primary',
        muted: 'text-muted-foreground',
        white: 'text-white',
      },
    },
    defaultVariants: {
      size: 'default',
      variant: 'default',
    },
  }
);

export interface LoadingSpinnerProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof spinnerVariants> {
  label?: string;
}

export function LoadingSpinner({
  className,
  size,
  variant,
  label,
  ...props
}: LoadingSpinnerProps) {
  return (
    <div
      className={cn('flex flex-col items-center justify-center gap-2', className)}
      role="status"
      aria-label={label || 'Loading'}
      {...props}
    >
      <div className={cn(spinnerVariants({ size, variant }))} />
      {label && (
        <p className="text-sm text-muted-foreground">{label}</p>
      )}
    </div>
  );
}

// Full page loading spinner
export function FullPageSpinner({ label = 'Loading...' }: { label?: string }) {
  return (
    <div className="fixed inset-0 flex items-center justify-center bg-background/80 backdrop-blur-sm z-50">
      <LoadingSpinner size="xl" label={label} />
    </div>
  );
}

// Inline loading spinner for buttons
export function InlineSpinner({ className }: { className?: string }) {
  return (
    <div
      className={cn(spinnerVariants({ size: 'sm', variant: 'white' }), className)}
      role="status"
      aria-label="Loading"
    />
  );
}

// Pulsing dots loader
export function PulsingDots({ className }: { className?: string }) {
  return (
    <div className={cn('flex items-center gap-1', className)}>
      <div className="h-2 w-2 rounded-full bg-primary animate-pulse [animation-delay:0ms]" />
      <div className="h-2 w-2 rounded-full bg-primary animate-pulse [animation-delay:150ms]" />
      <div className="h-2 w-2 rounded-full bg-primary animate-pulse [animation-delay:300ms]" />
    </div>
  );
}

// Progress bar loader
export function ProgressBar({
  progress,
  className
}: {
  progress?: number;
  className?: string;
}) {
  return (
    <div className={cn('w-full h-1 bg-muted rounded-full overflow-hidden', className)}>
      <div
        className="h-full bg-primary transition-all duration-300 ease-out"
        style={{
          width: progress !== undefined ? `${progress}%` : '100%',
          animation: progress === undefined ? 'progress 1.5s ease-in-out infinite' : undefined
        }}
      />
    </div>
  );
}
