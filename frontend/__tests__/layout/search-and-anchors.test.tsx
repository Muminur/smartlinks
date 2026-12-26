import { readFileSync } from 'fs';
import { join } from 'path';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GlobalSearch } from '@/components/layout/GlobalSearch';
import { Header as LandingHeader } from '@/components/landing/Header';
import api from '@/lib/axios';
import { useUIStore } from '@/stores/ui-store';
import { ok, signIn, withQueryClient } from '../admin/helpers/render';
import { visit } from '../admin/helpers/navigation';

jest.mock('next/navigation', () =>
  jest.requireActual('../admin/helpers/navigation')
);

const server = jest.fn();

beforeEach(() => {
  visit('/dashboard');
  server.mockReset().mockImplementation(async config => ({
    ...ok({ permissions: ['users:read'] }),
    status: 200,
    statusText: '',
    headers: {},
    config,
  }));
  api.defaults.adapter = server;
  useUIStore.setState({ isCommandPaletteOpen: true });
});

describe('global search', () => {
  const entry = (name: string) => screen.queryByRole('button', { name: new RegExp(`^${name}`) });

  it('lists Support, and nothing of the console to other users', () => {
    signIn('user');
    render(withQueryClient(<GlobalSearch />));
    expect(entry('Support')).toBeInTheDocument();
    expect(entry('Admin')).not.toBeInTheDocument();
    expect(server).not.toHaveBeenCalled();
  });

  it('offers admins the pages their permissions open', async () => {
    signIn('admin');
    const user = userEvent.setup();
    render(withQueryClient(<GlobalSearch />));
    expect(await screen.findByRole('button', { name: /^Admin console/ })).toBeInTheDocument();
    expect(server.mock.calls[0]?.[0].url).toBe('/admin/me');

    await user.type(screen.getByRole('textbox'), 'admin');
    expect(entry('Admin: Users')).toBeInTheDocument();
    expect(entry('Admin: Payments')).not.toBeInTheDocument();
  });

  it('offers no console entry when the server does not confirm the role', async () => {
    signIn('admin');
    server.mockRejectedValue({ status: 403 });
    render(withQueryClient(<GlobalSearch />));
    await screen.findByRole('button', { name: /^Support/ });
    expect(entry('Admin')).not.toBeInTheDocument();
  });
});

describe('landing navigation', () => {
  const source = (file: string) => readFileSync(join(process.cwd(), file), 'utf8');

  it('has a section for every anchor of the header and footer', () => {
    const sections = source('app/page.tsx') + source('components/landing/Pricing.tsx');
    const anchors = (
      source('components/landing/Header.tsx') + source('components/landing/Footer.tsx')
    ).matchAll(/'\/#([\w-]+)'/g);
    const ids = [...new Set([...anchors].map(match => match[1]))];

    expect(ids).toContain('how-it-works');
    ids.forEach(id => expect(sections).toContain(`id="${id}"`));
  });

  it('opens and closes the mobile menu', async () => {
    const user = userEvent.setup();
    render(<LandingHeader />);
    const button = screen.getByRole('button', { name: 'Toggle mobile menu' });
    expect(button).toHaveAttribute('aria-expanded', 'false');

    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    // The desktop link and the one in the menu
    const links = screen.getAllByRole('link', { name: 'How it works' });
    expect(links).toHaveLength(2);

    await user.click(links[1]!);
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });
});
