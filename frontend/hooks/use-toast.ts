import type { ReactNode } from 'react';
import { toast as sonner } from 'sonner';

interface ToastOptions {
  title?: ReactNode;
  description?: ReactNode;
  variant?: 'default' | 'destructive';
}

/** `toast({ title, ... })` call style, shown by the same toaster as sonner's */
export function toast({ title, description, variant }: ToastOptions) {
  const show = variant === 'destructive' ? sonner.error : sonner;
  show(title ?? description, { description: title ? description : undefined });
}
