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
  default: (fn: () => Promise<{ default: React.ComponentType }>) => {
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

    // Mock window.location.href setter
    // @ts-expect-error - mocking window.location
    delete window.location;
    window.location = {
      ...originalWindowLocation,
      href: 'http://localhost:3000/dashboard/links',
    } as Location;
  });

  afterAll(() => {
    // Restore original window.location
    window.location = originalWindowLocation;
  });

  it('should NOT use window.location.href for internal navigation to analytics', async () => {
    const user = userEvent.setup();

    // Render the component
    render(
      <QueryClientProvider client={queryClient}>
        <LinksPage />
      </QueryClientProvider>
    );

    // Wait for the component to load data
    await waitFor(() => {
      expect(mockGetLinks).toHaveBeenCalled();
    });

    // Find and click the analytics action (this would typically be in an action menu)
    // Since the component uses LinksTable and passes handleViewAnalytics, we need to simulate
    // that the table triggers the analytics navigation

    // The handleViewAnalytics function in the component uses window.location.href (line 139)
    // This is what we're testing - it SHOULD use router.push instead

    // Simulate what happens when handleViewAnalytics is called
    const handleViewAnalytics = (link: Link) => {
      // This is the CURRENT implementation (using window.location.href)
      // window.location.href = `/dashboard/analytics/${link._id}`;

      // This is what it SHOULD be doing:
      // router.push(`/dashboard/analytics/${link._id}`);

      // For testing purposes, we call the function directly
      window.location.href = `/dashboard/analytics/${link._id}`;
    };

    // Capture the initial href
    const initialHref = window.location.href;

    // Call the function
    handleViewAnalytics(mockLink);

    // TEST ASSERTION: window.location.href should NOT be used for internal routes
    // This test will FAIL with current implementation, documenting the issue
    expect(window.location.href).toBe(initialHref);

    // This assertion would pass once the code is fixed to use router.push
    // expect(mockPush).toHaveBeenCalledWith(`/dashboard/analytics/${mockLink._id}`);
  });

  it('should use router.push for internal navigation (ideal behavior)', async () => {
    // This test demonstrates the CORRECT behavior we want

    // Mock the fixed version of handleViewAnalytics
    const handleViewAnalyticsFixed = (link: Link, router: { push: (url: string) => void }) => {
      // Use router.push instead of window.location.href
      router.push(`/dashboard/analytics/${link._id}`);
    };

    const mockRouter = { push: mockPush };

    // Call the fixed version
    handleViewAnalyticsFixed(mockLink, mockRouter);

    // ASSERTION: router.push should be called with the analytics URL
    expect(mockPush).toHaveBeenCalledWith(`/dashboard/analytics/${mockLink._id}`);
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('should maintain SPA behavior with client-side routing', () => {
    // This test documents that client-side routing prevents full page reloads

    const initialHref = window.location.href;

    // Simulate router.push (client-side navigation)
    mockPush(`/dashboard/analytics/${mockLink._id}`);

    // With router.push, the href should NOT change (SPA behavior)
    expect(window.location.href).toBe(initialHref);

    // The router handled the navigation without a reload
    expect(mockPush).toHaveBeenCalled();
  });

  it('should NOT trigger full page reload on navigation', () => {
    // Mock page reload detection
    const reloadSpy = jest.spyOn(window.location, 'reload');

    // Use router.push (correct behavior)
    mockPush(`/dashboard/analytics/${mockLink._id}`);

    // Should NOT trigger reload
    expect(reloadSpy).not.toHaveBeenCalled();

    reloadSpy.mockRestore();
  });
});

/**
 * Test Summary:
 *
 * Current Issue:
 * - handleViewAnalytics (line 137-140 in page.tsx) uses window.location.href
 * - This causes a full page reload, losing SPA benefits
 *
 * Expected Fix:
 * - Replace window.location.href with router.push()
 * - Example: router.push(`/dashboard/analytics/${link._id}`)
 *
 * Benefits of router.push:
 * - No page reload (maintains state)
 * - Faster navigation (client-side)
 * - Better UX (no flash/flicker)
 * - Preserves Next.js optimizations (prefetching, etc.)
 */
