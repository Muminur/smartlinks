import { render, screen } from '@testing-library/react';
import { Sidebar } from '@/components/layout/Sidebar';
import { signIn } from '../admin/helpers/render';
import { visit } from '../admin/helpers/navigation';

jest.mock('next/navigation', () =>
  jest.requireActual('../admin/helpers/navigation')
);

beforeEach(() => visit('/dashboard'));

describe('Dashboard navigation', () => {
  it('leads admins to the console', () => {
    signIn('admin');
    render(<Sidebar />);
    expect(screen.getByRole('link', { name: 'Admin console' })).toHaveAttribute(
      'href',
      '/admin'
    );
  });

  it.each(['user', undefined] as const)(
    'mentions nothing about admins for the role %s',
    role => {
      signIn(role);
      const { container } = render(<Sidebar />);
      expect(screen.getByRole('link', { name: 'Support' })).toHaveAttribute(
        'href',
        '/dashboard/support'
      );
      expect(container.innerHTML).not.toMatch(/admin/i);
    }
  );
});
