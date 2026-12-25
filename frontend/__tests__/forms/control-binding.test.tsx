/**
 * Drives the non-native controls the way a person does (click or Space, then
 * submit) and checks what reaches the API.
 */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import RegisterPage from '@/app/(auth)/register/page';
import LoginPage from '@/app/(auth)/login/page';
import { EditLinkModal } from '@/components/links/EditLinkModal';
import DateRangePicker from '@/components/analytics/DateRangePicker';
import { DomainSettingsPanel } from '@/components/domains/DomainSettingsPanel';
import { authApi } from '@/lib/api/auth';
import * as linksApi from '@/lib/api/links';
import type { Domain } from '@/lib/api/domains';
import type { Link } from '@/types';

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() };
  const params = new URLSearchParams();
  return { useRouter: () => router, useSearchParams: () => params };
});

jest.mock('@/lib/api/links', () => ({
  ...jest.requireActual('@/lib/api/links'),
  updateLink: jest.fn(),
}));

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeAll(() => {
  // Radix measures its controls; jsdom has no ResizeObserver
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(() => jest.restoreAllMocks());

describe('register: terms checkbox', () => {
  const TERMS_ERROR = 'You must agree to the terms and conditions';

  async function fill() {
    const user = userEvent.setup();
    const api = jest
      .spyOn(authApi, 'register')
      .mockResolvedValue({ success: true });
    render(<RegisterPage />);
    await user.type(await screen.findByPlaceholderText('John Doe'), 'Sam Lee');
    await user.type(screen.getByPlaceholderText('you@example.com'), 'sam@example.com');
    await user.type(screen.getByPlaceholderText('Create a strong password'), 'Str0ng!Passw0rd');
    await user.type(screen.getByPlaceholderText('Re-enter your password'), 'Str0ng!Passw0rd');
    return {
      user,
      api,
      checkbox: screen.getByRole('checkbox', { name: /i agree to the/i }),
      submit: () => user.click(screen.getByRole('button', { name: 'Create account' })),
    };
  }

  const PAYLOAD = {
    name: 'Sam Lee',
    email: 'sam@example.com',
    password: 'Str0ng!Passw0rd',
  };

  it('announces the error and sends nothing while unticked', async () => {
    const { api, checkbox, submit } = await fill();
    await submit();

    const error = await screen.findByText(TERMS_ERROR);
    expect(error).toHaveAttribute('role', 'alert');
    expect(checkbox).toHaveAttribute('aria-invalid', 'true');
    expect(checkbox).toHaveAccessibleDescription(TERMS_ERROR);
    expect(api).not.toHaveBeenCalled();
  });

  it('registers once the box is clicked, clearing an earlier error', async () => {
    const { user, api, checkbox, submit } = await fill();
    await submit();
    await screen.findByText(TERMS_ERROR);

    await user.click(checkbox);
    expect(checkbox).toBeChecked();
    await waitFor(() => expect(screen.queryByText(TERMS_ERROR)).not.toBeInTheDocument());

    await submit();
    await waitFor(() => expect(api).toHaveBeenCalledWith(PAYLOAD));
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('can be ticked with Space', async () => {
    const { user, api, checkbox, submit } = await fill();
    checkbox.focus();
    await user.keyboard(' ');
    expect(checkbox).toBeChecked();

    await submit();
    await waitFor(() => expect(api).toHaveBeenCalledWith(PAYLOAD));
  });

  it('can be ticked through its label, and unticked again', async () => {
    const { user, api, checkbox, submit } = await fill();
    const label = screen.getByText(/i agree to the/i);
    await user.click(label);
    expect(checkbox).toBeChecked();
    await user.click(label);
    expect(checkbox).not.toBeChecked();

    await submit();
    expect(await screen.findByText(TERMS_ERROR)).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });
});

describe('auth inputs', () => {
  it('are named by their labels and report their errors', async () => {
    const user = userEvent.setup();
    jest.spyOn(authApi, 'login');
    render(<LoginPage />);
    const email = await screen.findByLabelText('Email address');
    const password = screen.getByLabelText('Password');
    expect(email).not.toHaveAttribute('aria-invalid');

    await user.click(screen.getByRole('button', { name: /^sign in$/i }));
    await waitFor(() => expect(password).toHaveAttribute('aria-invalid', 'true'));
    expect(password).toHaveAccessibleDescription('Password is required');
    expect(email).toHaveAttribute('aria-invalid', 'true');
    expect(email).toHaveAccessibleDescription(/email/i);

    const toggle = screen.getByRole('button', { name: 'Show password' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    toggle.focus();
    await user.keyboard(' ');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(password).toHaveAttribute('type', 'text');
  });
});

describe('login', () => {
  it('has no "Remember me" option and sends only the credentials', async () => {
    const user = userEvent.setup();
    const api = jest.spyOn(authApi, 'login').mockResolvedValue({ success: false });
    render(<LoginPage />);

    await user.type(await screen.findByPlaceholderText('you@example.com'), 'sam@example.com');
    await user.type(screen.getByPlaceholderText('Enter your password'), 'secret-password');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByText(/remember me/i)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() =>
      expect(api).toHaveBeenCalledWith({
        email: 'sam@example.com',
        password: 'secret-password',
      })
    );
  });
});

describe('edit link: active checkbox', () => {
  const link = (isActive: boolean) =>
    ({
      _id: 'l1',
      slug: 'abc',
      originalUrl: 'https://example.com/page',
      title: 'Title',
      isActive,
      tags: [],
      clicks: 0,
    }) as unknown as Link;

  function open(isActive: boolean) {
    const user = userEvent.setup();
    const update = jest
      .mocked(linksApi.updateLink)
      .mockReset()
      .mockResolvedValue(link(isActive));
    renderWithQuery(
      <EditLinkModal open onOpenChange={() => {}} link={link(isActive)} />
    );
    return {
      user,
      update,
      checkbox: screen.getByRole('checkbox', { name: 'Link is active' }),
      save: () => user.click(screen.getByRole('button', { name: /save changes/i })),
    };
  }

  const sent = (isActive: boolean) =>
    expect.objectContaining({ isActive, title: 'Title' });

  it.each([true, false])('shows and keeps the saved value (%s)', async isActive => {
    const { update, checkbox, save } = open(isActive);
    expect(checkbox).toHaveAttribute('aria-checked', String(isActive));
    await save();
    await waitFor(() => expect(update).toHaveBeenCalledWith('l1', sent(isActive)));
  });

  it('deactivates a link when unticked', async () => {
    const { user, update, checkbox, save } = open(true);
    await user.click(checkbox);
    expect(checkbox).not.toBeChecked();
    await save();
    await waitFor(() => expect(update).toHaveBeenCalledWith('l1', sent(false)));
  });

  it('reactivates a link with its label and with Space', async () => {
    const { user, update, checkbox, save } = open(false);
    await user.click(screen.getByText('Link is active'));
    expect(checkbox).toBeChecked();
    checkbox.focus();
    await user.keyboard(' ');
    expect(checkbox).not.toBeChecked();
    await user.keyboard(' ');
    await save();
    await waitFor(() => expect(update).toHaveBeenCalledWith('l1', sent(true)));
  });
});

describe('edit link: limits', () => {
  const limited = {
    _id: 'l1',
    slug: 'abc',
    originalUrl: 'https://example.com/page',
    title: 'Title',
    isActive: true,
    tags: [],
    clicks: 0,
    maxClicks: 50,
    expiresAt: '2031-05-04T10:00:00.000Z',
  } as unknown as Link;

  async function save(
    link: Link,
    change: (user: ReturnType<typeof userEvent.setup>) => Promise<void>
  ) {
    const user = userEvent.setup();
    const update = jest.mocked(linksApi.updateLink).mockReset().mockResolvedValue(link);
    renderWithQuery(<EditLinkModal open onOpenChange={() => {}} link={link} />);
    await change(user);
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    return update.mock.calls[0]![1];
  }
  const maxClicks = () => screen.getByLabelText('Maximum Clicks');
  const expiry = () => screen.getByLabelText('Expiration Date');

  it('leaves untouched limits out of the request', async () => {
    const sent = await save(limited, async () => {});
    expect(sent).not.toHaveProperty('maxClicks');
    expect(sent).not.toHaveProperty('expiresAt');
  });

  it('sends null for emptied limits', async () => {
    const sent = await save(limited, async user => {
      await user.clear(maxClicks());
      await user.clear(expiry());
    });
    expect(sent).toMatchObject({ maxClicks: null, expiresAt: null });
  });

  it('sends new values', async () => {
    const sent = await save(limited, async user => {
      await user.clear(maxClicks());
      await user.type(maxClicks(), '75');
      await user.clear(expiry());
      await user.type(expiry(), '2032-01-02T03:04');
    });
    expect(sent).toMatchObject({
      maxClicks: 75,
      expiresAt: new Date('2032-01-02T03:04').toISOString(),
    });
  });

  it('sends nothing for limits that were never set, even after typing and erasing', async () => {
    const unlimited = { ...limited, maxClicks: undefined, expiresAt: undefined } as Link;
    const sent = await save(unlimited, async user => {
      await user.type(maxClicks(), '5');
      await user.clear(maxClicks());
    });
    expect(sent).not.toHaveProperty('maxClicks');
    expect(sent).not.toHaveProperty('expiresAt');
  });
});

describe('date range picker', () => {
  it('opens on the range in use, not the one it was first given', async () => {
    const user = userEvent.setup();
    const onChange = jest.fn();
    const range = (day: number) => ({
      start: new Date(2026, 0, day),
      end: new Date(2026, 0, day + 3),
      preset: 'custom' as const,
    });
    const { rerender } = render(<DateRangePicker value={range(1)} onChange={onChange} />);
    rerender(<DateRangePicker value={range(10)} onChange={onChange} />);

    await user.click(screen.getByRole('button', { name: /jan 10, 2026/i }));
    await user.click(screen.getByRole('button', { name: 'Apply' }));

    expect(onChange).toHaveBeenCalledWith(range(10));
  });
});

describe('domain settings switches', () => {
  it('shows SSL renewal as on when it is on but the certificate has expired', () => {
    renderWithQuery(
      <DomainSettingsPanel
        domain={
          {
            _id: 'd1',
            domain: 'go.example.com',
            status: 'verified',
            sslStatus: 'expired',
            sslEnabled: true,
          } as Domain
        }
      />
    );
    expect(screen.getByRole('switch', { name: /ssl auto-renewal/i })).toBeChecked();
  });
});
