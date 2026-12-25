/**
 * TDD Red Phase: Dialog Overlay Classes Test
 *
 * Tests verify UPDATED classes (which will be applied after implementation):
 * - DialogOverlay: bg-black/85 + backdrop-blur-sm
 * - AlertDialogOverlay: bg-black/85 + backdrop-blur-sm
 */

import React from 'react';
import { render } from '@testing-library/react';
import '@testing-library/jest-dom';
import { Dialog, DialogContent, DialogOverlay } from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogOverlay,
} from '@/components/ui/alert-dialog';

// Mock next/navigation
jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: jest.fn(),
    refresh: jest.fn(),
  }),
  usePathname: () => '/dashboard',
}));

// Mock auth store
jest.mock('@/stores/auth-store', () => ({
  useAuthStore: () => ({
    logout: jest.fn(),
  }),
}));

describe('Dialog Overlay Classes (TDD Red Phase)', () => {
  describe('DialogOverlay', () => {
    it('renders with bg-black/85 and backdrop-blur-sm classes', () => {
      const { container } = render(
        <Dialog open>
          <DialogOverlay data-testid="dialog-overlay" />
        </Dialog>
      );

      const overlay = container.querySelector('[data-testid="dialog-overlay"]');
      expect(overlay).toBeInTheDocument();

      // Check for UPDATED classes
      expect(overlay).toHaveClass('bg-black/85');
      expect(overlay).toHaveClass('backdrop-blur-sm');
    });

    it('maintains Radix UI required classes', () => {
      const { container } = render(
        <Dialog open>
          <DialogOverlay data-testid="dialog-overlay" />
        </Dialog>
      );

      const overlay = container.querySelector('[data-testid="dialog-overlay"]');

      // Ensure Radix classes are still present
      expect(overlay).toHaveClass('fixed');
      expect(overlay).toHaveClass('inset-0');
      expect(overlay).toHaveClass('z-50');
    });
  });

  describe('AlertDialogOverlay', () => {
    it('renders with bg-black/85 and backdrop-blur-sm classes', () => {
      const { container } = render(
        <AlertDialog open>
          <AlertDialogOverlay data-testid="alert-dialog-overlay" />
        </AlertDialog>
      );

      const overlay = container.querySelector('[data-testid="alert-dialog-overlay"]');
      expect(overlay).toBeInTheDocument();

      // Check for UPDATED classes
      expect(overlay).toHaveClass('bg-black/85');
      expect(overlay).toHaveClass('backdrop-blur-sm');
    });

    it('maintains Radix UI required classes', () => {
      const { container } = render(
        <AlertDialog open>
          <AlertDialogOverlay data-testid="alert-dialog-overlay" />
        </AlertDialog>
      );

      const overlay = container.querySelector('[data-testid="alert-dialog-overlay"]');

      // Ensure Radix classes are still present
      expect(overlay).toHaveClass('fixed');
      expect(overlay).toHaveClass('inset-0');
      expect(overlay).toHaveClass('z-50');
    });
  });


  describe('DialogContent with overlay', () => {
    it('DialogContent automatically renders overlay with updated classes', () => {
      render(
        <Dialog open>
          <DialogContent>
            <div>Test content</div>
          </DialogContent>
        </Dialog>
      );

      // DialogContent automatically includes DialogOverlay. Both are portalled
      // to document.body; the overlay is the full-screen fixed layer.
      const overlay = document.body.querySelector('.fixed.inset-0.z-50');
      expect(overlay).toBeInTheDocument();
      expect(overlay).toHaveClass('bg-black/85');
      expect(overlay).toHaveClass('backdrop-blur-sm');
    });
  });

  describe('AlertDialogContent with overlay', () => {
    it('AlertDialogContent automatically renders overlay with updated classes', () => {
      render(
        <AlertDialog open>
          <AlertDialogContent>
            <div>Test content</div>
          </AlertDialogContent>
        </AlertDialog>
      );

      // AlertDialogContent automatically includes AlertDialogOverlay. Both are portalled
      // to document.body; the overlay is the full-screen fixed layer.
      const overlay = document.body.querySelector('.fixed.inset-0.z-50');
      expect(overlay).toBeInTheDocument();
      expect(overlay).toHaveClass('bg-black/85');
      expect(overlay).toHaveClass('backdrop-blur-sm');
    });
  });

  describe('Class specificity and override protection', () => {
    it('DialogOverlay accepts custom className but maintains updated base classes', () => {
      const { container } = render(
        <Dialog open>
          <DialogOverlay
            data-testid="custom-overlay"
            className="custom-class"
          />
        </Dialog>
      );

      const overlay = container.querySelector('[data-testid="custom-overlay"]');

      // Should have both base classes and custom class
      expect(overlay).toHaveClass('bg-black/85');
      expect(overlay).toHaveClass('backdrop-blur-sm');
      expect(overlay).toHaveClass('custom-class');
    });

    it('AlertDialogOverlay accepts custom className but maintains updated base classes', () => {
      const { container } = render(
        <AlertDialog open>
          <AlertDialogOverlay
            data-testid="custom-overlay"
            className="custom-class"
          />
        </AlertDialog>
      );

      const overlay = container.querySelector('[data-testid="custom-overlay"]');

      // Should have both base classes and custom class
      expect(overlay).toHaveClass('bg-black/85');
      expect(overlay).toHaveClass('backdrop-blur-sm');
      expect(overlay).toHaveClass('custom-class');
    });
  });
});
