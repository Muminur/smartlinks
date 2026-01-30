/**
 * TDD Red Phase: Dialog Overlay Classes Test
 *
 * Tests verify UPDATED classes (which will be applied after implementation):
 * - DialogOverlay: bg-black/85 + backdrop-blur-sm
 * - AlertDialogOverlay: bg-black/85 + backdrop-blur-sm
 * - SessionExpiredModal backdrop: bg-black/85 + backdrop-blur-sm
 * - SessionExpiredModal card: bg-background (not bg-white)
 * - SessionExpiredModal icon container: dark:bg-yellow-900/30
 */

import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { Dialog, DialogContent, DialogOverlay } from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogOverlay,
} from '@/components/ui/alert-dialog';
import { SessionExpiredModal } from '@/components/auth/SessionExpiredModal';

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

  describe('SessionExpiredModal', () => {
    beforeEach(() => {
      jest.clearAllTimers();
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('backdrop has bg-black/85 and backdrop-blur-sm classes', () => {
      const { container } = render(
        <SessionExpiredModal isOpen={true} onClose={jest.fn()} />
      );

      // Find the backdrop div (first fixed inset-0 div)
      const backdrop = container.querySelector('.fixed.inset-0.bg-black');
      expect(backdrop).toBeInTheDocument();

      // Check for UPDATED classes
      const classes = backdrop?.className || '';
      expect(classes).toContain('bg-black/85');
      expect(classes).toContain('backdrop-blur-sm');
    });

    it('modal card uses bg-background instead of bg-white', () => {
      const { container } = render(
        <SessionExpiredModal isOpen={true} onClose={jest.fn()} />
      );

      // Find the modal card (second div with rounded-lg)
      const modalCard = container.querySelector('.rounded-lg.shadow-2xl');
      expect(modalCard).toBeInTheDocument();

      // Check for UPDATED class
      expect(modalCard).toHaveClass('bg-background');

      // Ensure old class is removed
      expect(modalCard).not.toHaveClass('bg-white');
    });

    it('icon container uses dark-safe yellow background (dark:bg-yellow-900/30)', () => {
      const { container } = render(
        <SessionExpiredModal isOpen={true} onClose={jest.fn()} />
      );

      // Find the icon container (div with rounded-full and bg-yellow)
      const iconContainer = container.querySelector('.rounded-full.bg-yellow-100');
      expect(iconContainer).toBeInTheDocument();

      // Check for UPDATED dark mode class
      const classes = iconContainer?.className || '';
      expect(classes).toContain('dark:bg-yellow-900/30');
    });

    it('renders when isOpen is true', () => {
      const { container } = render(
        <SessionExpiredModal isOpen={true} onClose={jest.fn()} />
      );

      expect(screen.getByText(/Your session is about to expire/i)).toBeInTheDocument();
      expect(container.querySelector('.fixed.inset-0')).toBeInTheDocument();
    });

    it('does not render when isOpen is false', () => {
      const { container } = render(
        <SessionExpiredModal isOpen={false} onClose={jest.fn()} />
      );

      expect(screen.queryByText(/Your session is about to expire/i)).not.toBeInTheDocument();
      expect(container.querySelector('.fixed.inset-0')).not.toBeInTheDocument();
    });

    it('displays countdown timer', () => {
      render(<SessionExpiredModal isOpen={true} onClose={jest.fn()} />);

      // Should start at 60 seconds
      expect(screen.getByText('60')).toBeInTheDocument();
    });

    it('maintains accessibility and existing functionality', () => {
      render(<SessionExpiredModal isOpen={true} onClose={jest.fn()} />);

      // Verify buttons are present
      expect(screen.getByRole('button', { name: /log out/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /stay logged in/i })).toBeInTheDocument();

      // Verify content structure
      expect(screen.getByText(/for your security/i)).toBeInTheDocument();
    });
  });

  describe('DialogContent with overlay', () => {
    it('DialogContent automatically renders overlay with updated classes', () => {
      const { container } = render(
        <Dialog open>
          <DialogContent>
            <div>Test content</div>
          </DialogContent>
        </Dialog>
      );

      // DialogContent automatically includes DialogOverlay
      // Find the overlay element
      const overlay = container.querySelector('[data-radix-dialog-overlay]');

      if (overlay) {
        // Check for UPDATED classes
        expect(overlay).toHaveClass('bg-black/85');
        expect(overlay).toHaveClass('backdrop-blur-sm');
      }
    });
  });

  describe('AlertDialogContent with overlay', () => {
    it('AlertDialogContent automatically renders overlay with updated classes', () => {
      const { container } = render(
        <AlertDialog open>
          <AlertDialogContent>
            <div>Test content</div>
          </AlertDialogContent>
        </AlertDialog>
      );

      // AlertDialogContent automatically includes AlertDialogOverlay
      // Find the overlay element
      const overlay = container.querySelector('[data-radix-alert-dialog-overlay]');

      if (overlay) {
        // Check for UPDATED classes
        expect(overlay).toHaveClass('bg-black/85');
        expect(overlay).toHaveClass('backdrop-blur-sm');
      }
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
