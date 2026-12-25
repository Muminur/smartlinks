import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { Button } from '@/components/ui/Button';

describe('Button asChild', () => {
  it('renders the child element with the button styles', () => {
    const onClick = jest.fn((e: React.MouseEvent) => e.preventDefault());
    render(
      <Button asChild onClick={onClick}>
        <a href="/x">Go</a>
      </Button>
    );

    const link = screen.getByRole('link', { name: 'Go' });
    expect(link).toHaveClass('inline-flex');
    expect(link).not.toHaveAttribute('aria-disabled');
    fireEvent.click(link);
    expect(onClick).toHaveBeenCalled();
  });

  it('adds the spinner inside the child while loading', () => {
    render(
      <Button asChild isLoading>
        <a href="/x">Go</a>
      </Button>
    );

    const link = screen.getByRole('link', { name: 'Go' });
    expect(link.querySelector('svg.animate-spin')).not.toBeNull();
    expect(link).toHaveAttribute('aria-disabled', 'true');
    expect(link).toHaveClass('pointer-events-none');
  });

  it('still disables a plain button while loading', () => {
    render(<Button isLoading>Save</Button>);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });
});
