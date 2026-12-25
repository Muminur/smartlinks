import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { Header } from '@/components/landing/Header';

// Mock stores
const mockSetTheme = jest.fn();
let mockAuthState: {
  isAuthenticated: boolean;
  user: { id: string; email: string; name: string } | null;
} = {
  isAuthenticated: false,
  user: null,
};

jest.mock('@/stores/auth-store', () => ({
  useAuthStore: jest.fn(() => mockAuthState),
}));

jest.mock('@/stores/ui-store', () => ({
  useUIStore: jest.fn(() => ({
    theme: 'light',
    setTheme: mockSetTheme,
  })),
}));

// Mock next/link
jest.mock('next/link', () => {
  return function Link({ children, href, ...props }: React.ComponentProps<'a'>) {
    return (
      <a href={href} {...props}>
        {children}
      </a>
    );
  };
});

// Mock framer-motion
jest.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.ComponentProps<'div'>) => <div {...props}>{children}</div>,
  },
  AnimatePresence: ({ children }: React.PropsWithChildren) => <>{children}</>,
}));

// Mock heroicons
jest.mock('@heroicons/react/24/outline', () => ({
  SunIcon: (props: React.ComponentProps<'span'>) => <span data-testid="sun-icon" {...props} />,
  MoonIcon: (props: React.ComponentProps<'span'>) => <span data-testid="moon-icon" {...props} />,
  Bars3Icon: (props: React.ComponentProps<'span'>) => <span data-testid="bars-icon" {...props} />,
  XMarkIcon: (props: React.ComponentProps<'span'>) => <span data-testid="x-icon" {...props} />,
}));

describe('Header', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAuthState = {
      isAuthenticated: false,
      user: null,
    };
  });

  describe('Authenticated State', () => {
    beforeEach(() => {
      mockAuthState = {
        isAuthenticated: true,
        user: {
          id: 'user-123',
          email: 'test@example.com',
          name: 'Test User',
        },
      };
    });

    it('renders Dashboard link when authenticated', () => {
      render(<Header />);

      const dashboardLink = screen.getByRole('link', { name: /dashboard/i });
      expect(dashboardLink).toBeInTheDocument();
      expect(dashboardLink).toHaveAttribute('href', '/dashboard');
    });

    it('does NOT render Log in link when authenticated', () => {
      render(<Header />);

      const loginLink = screen.queryByRole('link', { name: /log in/i });
      expect(loginLink).not.toBeInTheDocument();
    });

    it('does NOT render Get Started Free button when authenticated', () => {
      render(<Header />);

      const registerButton = screen.queryByRole('link', { name: /get started free/i });
      expect(registerButton).not.toBeInTheDocument();
    });

    it('shows Dashboard link in mobile menu when authenticated', () => {
      render(<Header />);

      // Open mobile menu
      const mobileMenuButton = screen.getByRole('button', { name: /toggle mobile menu/i });
      fireEvent.click(mobileMenuButton);

      // Should show Dashboard link
      const dashboardLinks = screen.getAllByRole('link', { name: /dashboard/i });
      expect(dashboardLinks.length).toBeGreaterThan(0);

      // Should NOT show Log in or Get Started Free
      const loginLink = screen.queryByRole('link', { name: /log in/i });
      const registerButton = screen.queryByRole('link', { name: /get started free/i });
      expect(loginLink).not.toBeInTheDocument();
      expect(registerButton).not.toBeInTheDocument();
    });
  });

  describe('Unauthenticated State', () => {
    beforeEach(() => {
      mockAuthState = {
        isAuthenticated: false,
        user: null,
      };
    });

    it('renders Log in link when not authenticated', () => {
      render(<Header />);

      const loginLink = screen.getByRole('link', { name: /log in/i });
      expect(loginLink).toBeInTheDocument();
      expect(loginLink).toHaveAttribute('href', '/login');
    });

    it('renders Get Started Free button when not authenticated', () => {
      render(<Header />);

      const registerButton = screen.getByRole('link', { name: /get started free/i });
      expect(registerButton).toBeInTheDocument();
      expect(registerButton).toHaveAttribute('href', '/register');
    });

    it('does NOT render Dashboard link when not authenticated', () => {
      render(<Header />);

      const dashboardLink = screen.queryByRole('link', { name: /dashboard/i });
      expect(dashboardLink).not.toBeInTheDocument();
    });

    it('shows Log in and Get Started Free in mobile menu when not authenticated', () => {
      render(<Header />);

      // Open mobile menu
      const mobileMenuButton = screen.getByRole('button', { name: /toggle mobile menu/i });
      fireEvent.click(mobileMenuButton);

      // Should show Log in and Get Started Free
      const loginLinks = screen.getAllByRole('link', { name: /log in/i });
      const registerButtons = screen.getAllByRole('link', { name: /get started free/i });
      expect(loginLinks.length).toBeGreaterThan(0);
      expect(registerButtons.length).toBeGreaterThan(0);

      // Should NOT show Dashboard
      const dashboardLink = screen.queryByRole('link', { name: /dashboard/i });
      expect(dashboardLink).not.toBeInTheDocument();
    });
  });

  describe('Common Elements', () => {
    it('always renders the logo', () => {
      render(<Header />);

      // The wordmark is split across elements; match the link's accessible name
      const logo = screen.getByRole('link', { name: /short\s*links/i });
      expect(logo).toHaveAttribute('href', '/');
    });

    it('always renders navigation links', () => {
      render(<Header />);

      expect(screen.getByRole('link', { name: /features/i })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /pricing/i })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /testimonials/i })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /faq/i })).toBeInTheDocument();
    });

    it('always renders theme toggle button', () => {
      render(<Header />);

      const themeButton = screen.getAllByRole('button', { name: /toggle theme/i });
      expect(themeButton.length).toBeGreaterThan(0);
    });

    it('calls setTheme when theme toggle is clicked', () => {
      render(<Header />);

      const themeButtons = screen.getAllByRole('button', { name: /toggle theme/i });
      fireEvent.click(themeButtons[0]!);

      expect(mockSetTheme).toHaveBeenCalledWith('dark');
    });
  });

  describe('Mobile Menu', () => {
    it('opens mobile menu when menu button is clicked', () => {
      render(<Header />);

      const menuButton = screen.getByRole('button', { name: /toggle mobile menu/i });
      fireEvent.click(menuButton);

      // Mobile menu should be open - check for nav links
      const featureLinks = screen.getAllByRole('link', { name: /features/i });
      expect(featureLinks.length).toBeGreaterThan(1); // One in desktop nav, one in mobile
    });

    it('closes mobile menu when menu button is clicked again', () => {
      render(<Header />);

      const menuButton = screen.getByRole('button', { name: /toggle mobile menu/i });

      // Open menu
      fireEvent.click(menuButton);

      // Close menu
      fireEvent.click(menuButton);

      // Mobile menu should be closed - only desktop nav links visible
      const featureLinks = screen.getAllByRole('link', { name: /features/i });
      expect(featureLinks.length).toBe(1);
    });

    it('shows X icon when mobile menu is open', () => {
      render(<Header />);

      const menuButton = screen.getByRole('button', { name: /toggle mobile menu/i });
      fireEvent.click(menuButton);

      expect(screen.getByTestId('x-icon')).toBeInTheDocument();
    });

    it('shows Bars icon when mobile menu is closed', () => {
      render(<Header />);

      expect(screen.getByTestId('bars-icon')).toBeInTheDocument();
    });
  });

  describe('Auth State Transitions', () => {
    it('updates UI when auth state changes from unauthenticated to authenticated', () => {
      const { rerender } = render(<Header />);

      // Initially unauthenticated
      expect(screen.getByRole('link', { name: /log in/i })).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /dashboard/i })).not.toBeInTheDocument();

      // Simulate login
      mockAuthState = {
        isAuthenticated: true,
        user: { id: 'user-123', email: 'test@example.com', name: 'Test User' },
      };

      rerender(<Header />);

      // Should now show Dashboard
      expect(screen.getByRole('link', { name: /dashboard/i })).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /log in/i })).not.toBeInTheDocument();
    });

    it('updates UI when auth state changes from authenticated to unauthenticated', () => {
      mockAuthState = {
        isAuthenticated: true,
        user: { id: 'user-123', email: 'test@example.com', name: 'Test User' },
      };

      const { rerender } = render(<Header />);

      // Initially authenticated
      expect(screen.getByRole('link', { name: /dashboard/i })).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /log in/i })).not.toBeInTheDocument();

      // Simulate logout
      mockAuthState = {
        isAuthenticated: false,
        user: null,
      };

      rerender(<Header />);

      // Should now show Log in and Get Started Free
      expect(screen.getByRole('link', { name: /log in/i })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /get started free/i })).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /dashboard/i })).not.toBeInTheDocument();
    });
  });
});
