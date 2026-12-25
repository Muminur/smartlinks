/**
 * Navigation Test: Verify internal navigation uses Next.js router.push instead of window.location.href
 *
 * This test ensures that the links page uses proper client-side routing for internal routes
 * to avoid full page reloads and maintain SPA behavior.
 */

import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import LinksPage from '@/app/dashboard/links/page';
import type { Link, PaginatedResponse } from '@/types';

// Mock Next.js navigation
const mockPush = jest.fn();
const mockUseRouter = jest.fn();
const mockUsePathname = jest.fn();
const mockUseSearchParams = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => mockUseRouter(),
  usePathname: () => mockUsePathname(),
  useSearchParams: () => mockUseSearchParams(),
}));

// Mock auth store
const mockUseAuthStore = jest.fn();
jest.mock('@/stores/auth-store', () => ({
  useAuthStore: () => mockUseAuthStore(),
}));

// Mock link store
const mockUseLinkStore = jest.fn();
jest.mock('@/stores/link-store', () => ({
  useLinkStore: () => mockUseLinkStore(),
}));

// Mock API calls
const mockGetLinks = jest.fn();
const mockGetTags = jest.fn();
const mockBulkDeleteLinks = jest.fn();
const mockExportLinks = jest.fn();
const mockBulkAddTags = jest.fn();
const mockToggleLinkStatus = jest.fn();

jest.mock('@/lib/api/links', () => ({
  getLinks: (...args: unknown[]) => mockGetLinks(...args),
  getAllTags: (...args: unknown[]) => mockGetTags(...args),
  bulkDeleteLinks: (...args: unknown[]) => mockBulkDeleteLinks(...args),
  exportLinks: (...args: unknown[]) => mockExportLinks(...args),
  bulkAddTags: (...args: unknown[]) => mockBulkAddTags(...args),
  toggleLinkStatus: (...args: unknown[]) => mockToggleLinkStatus(...args),
}));

// Mock toast notifications
jest.mock('sonner', () => ({
  toast: {
    success: jest.fn(),
    error: jest.fn(),
  },
}));

// Mock accessibility
jest.mock('@/lib/accessibility', () => ({
  announceToScreenReader: jest.fn(),
}));

// Mock dynamic imports (modals/dialogs)
jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => {
    const Component = () => <div>Mocked Dynamic Component</div>;
    return Component;
  },
}));

// Sample link data
const mockLink: Link = {
  _id: 'link-123',
  slug: 'test-link',
  originalUrl: 'https://example.com',
  shortUrl: 'http://localhost:5000/test-link',
  title: 'Test Link',
  description: 'A test link',
  clicks: 42,
  uniqueClicks: 30,
  userId: 'user-123',
  isActive: true,
  isPasswordProtected: false,
  tags: ['test'],
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
};

const mockPaginatedResponse: PaginatedResponse<Link> = {
  data: [mockLink],
  total: 1,
  page: 1,
  limit: 20,
  totalPages: 1,
};

describe('Links Page - Navigation Behavior', () => {
  let queryClient: QueryClient;
  let originalWindowLocation: Location;

  beforeAll(() => {
    // Save original window.location
    originalWindowLocation = window.location;
  });

  beforeEach(() => {
    // Reset all mocks
    jest.clearAllMocks();

    // Create a fresh QueryClient for each test
    queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
        },
      },
    });

    // Setup Next.js navigation mocks
    mockUseRouter.mockReturnValue({
      push: mockPush,
      replace: jest.fn(),
      back: jest.fn(),
      forward: jest.fn(),
      refresh: jest.fn(),
      prefetch: jest.fn(),
    });
    mockUsePathname.mockReturnValue('/dashboard/links');
    mockUseSearchParams.mockReturnValue(new URLSearchParams());

    // Setup auth store mock
    mockUseAuthStore.mockReturnValue({
      user: { _id: 'user-123', email: 'test@example.com', name: 'Test User' },
      token: 'mock-token',
      isAuthenticated: true,
      setUser: jest.fn(),
      setToken: jest.fn(),
      logout: jest.fn(),
    });

    // Setup link store mock
    mockUseLinkStore.mockReturnValue({
      filters: {
        search: '',
        status: 'all',
        tags: [],
        sortBy: 'createdAt',
        sortOrder: 'desc',
      },
      page: 1,
      limit: 20,
      setFilters: jest.fn(),
      setPage: jest.fn(),
      setLimit: jest.fn(),
      resetFilters: jest.fn(),
    });

    // Setup API mocks
    mockGetLinks.mockResolvedValue(mockPaginatedResponse);
    mockGetTags.mockResolvedValue(['test', 'production']);
    mockBulkDeleteLinks.mockResolvedValue(undefined);
    mockExportLinks.mockResolvedValue(new Blob());
    mockBulkAddTags.mockResolvedValue(undefined);
    mockToggleLinkStatus.mockResolvedValue(mockLink);

    // Replace window.location so that an href assignment would be observable
    const mutableWindow = window as unknown as { location?: Location };
    delete mutableWindow.location;
    mutableWindow.location = {
      ...originalWindowLocation,
      href: 'http://localhost:3000/dashboard/links',
      reload: jest.fn(),
    };
  });

  afterAll(() => {
    // Restore original window.location
    (window as unknown as { location: Location }).location = originalWindowLocation;
  });

  /** Renders the real page and picks "Analytics" from the link's row menu */
  async function viewAnalyticsFromRowMenu() {
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={queryClient}>
        <LinksPage />
      </QueryClientProvider>
    );

    await user.click(await screen.findByRole('button', { name: /open menu/i }));
    await user.click(await screen.findByRole('menuitem', { name: /analytics/i }));
  }

  it('should NOT use window.location.href for internal navigation to analytics', async () => {
    const initialHref = window.location.href;

    await viewAnalyticsFromRowMenu();

    expect(mockPush).toHaveBeenCalledWith('/dashboard/analytics/link-123');
    expect(window.location.href).toBe(initialHref);
  });

  it('should use router.push for internal navigation (ideal behavior)', async () => {
    await viewAnalyticsFromRowMenu();

    expect(mockPush).toHaveBeenCalledWith(`/dashboard/analytics/${mockLink._id}`);
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('should maintain SPA behavior with client-side routing', async () => {
    const locationBefore = window.location;

    await viewAnalyticsFromRowMenu();

    // Same document: location was neither replaced nor reassigned
    expect(window.location).toBe(locationBefore);
    expect(window.location.href).toBe('http://localhost:3000/dashboard/links');
  });

  it('should NOT trigger full page reload on navigation', async () => {
    await viewAnalyticsFromRowMenu();

    expect(window.location.reload).not.toHaveBeenCalled();
  });

  it('should open Import/Export from the ?import=1 deep link and clear the parameter', async () => {
    const replace = jest.fn();
    mockUseRouter.mockReturnValue({ push: mockPush, replace });
    mockUseSearchParams.mockReturnValue(new URLSearchParams('import=1'));

    render(
      <QueryClientProvider client={queryClient}>
        <LinksPage />
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith('/dashboard/links', { scroll: false });
    });
  });
});
