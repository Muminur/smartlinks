import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { toast } from 'sonner';
import { Providers } from '@/providers';
import { toast as objectToast } from '@/hooks/use-toast';

// The provider tree reads the site-wide settings when it mounts
jest.mock('@/lib/api/settings', () => ({
  getPublicSettings: jest
    .fn()
    .mockResolvedValue({ maintenanceMode: false, registrationEnabled: true, announcement: '' }),
}));

describe('toasts', () => {
  beforeAll(() => {
    window.matchMedia = jest.fn().mockReturnValue({
      matches: false,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      addListener: jest.fn(),
      removeListener: jest.fn(),
    });
  });

  it('shows both call styles inside an aria-live region of the provider tree', async () => {
    const { container } = render(<Providers>page</Providers>);

    act(() => {
      toast.success('Link created');
      objectToast({ title: 'Export failed', variant: 'destructive' });
    });

    const first = await screen.findByText('Link created');
    expect(await screen.findByText('Export failed')).toBeInTheDocument();
    expect(first.closest('[aria-live="polite"]')).not.toBeNull();
    expect(container.querySelectorAll('[aria-live]')).toHaveLength(1);
  });
});
