/**
 * While the operator has closed registration, nothing invites a visitor to
 * create an account, and the registration page says so instead of showing a
 * form that the server would refuse.
 */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import RegisterPage from '@/app/(auth)/register/page';
import LoginPage from '@/app/(auth)/login/page';
import ForgotPasswordPage from '@/app/(auth)/forgot-password/page';
import OAuthCallbackPage from '@/app/auth/callback/page';
import { Header } from '@/components/landing/Header';
import { Hero } from '@/components/landing/Hero';
import { Pricing } from '@/components/landing/Pricing';
import { FinalCTA } from '@/components/landing/FinalCTA';
import api from '@/lib/axios';
import { authApi } from '@/lib/api/auth';
import { useAuthStore } from '@/stores/auth-store';
import { stubBrowserApis } from '../components/landing/browser';
import { forgetSiteSettings, siteSettings } from './site-settings';

let mockParams = new URLSearchParams();
jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() };
  return {
    useRouter: () => router,
    useSearchParams: () => mockParams,
    usePathname: () => '/',
  };
});

const signUpLinks = () =>
  screen.queryAllByRole('link').filter((link) => link.getAttribute('href') === '/register');

beforeAll(() => {
  stubBrowserApis();
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => {
  forgetSiteSettings();
  mockParams = new URLSearchParams();
  useAuthStore.getState().logout();
});

afterEach(() => jest.restoreAllMocks());

describe('registration page', () => {
  it('says that registration is closed instead of showing the form', () => {
    siteSettings({ registrationEnabled: false });
    render(<RegisterPage />);

    expect(screen.getByRole('heading', { name: 'Registration is closed' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /create account/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /google|github/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
  });

  it('shows the form while registration is open or not yet known', () => {
    render(<RegisterPage />);
    expect(screen.getByRole('button', { name: /create account/i })).toBeInTheDocument();

    siteSettings({ registrationEnabled: true });
    expect(screen.getByRole('button', { name: /create account/i })).toBeInTheDocument();
  });

  it('shows the server message when it refuses a registration after all', async () => {
    jest.spyOn(authApi, 'register').mockRejectedValue({
      status: 403,
      code: 'REGISTRATION_CLOSED',
      message: 'Registration is closed at the moment.',
    });
    const user = userEvent.setup();
    render(<RegisterPage />);

    await user.type(screen.getByLabelText(/full name/i), 'Ada Lovelace');
    await user.type(screen.getByLabelText(/email/i), 'ada@example.com');
    await user.type(screen.getByLabelText(/^password/i), 'Str0ng!Passw0rd');
    await user.type(screen.getByLabelText(/confirm password/i), 'Str0ng!Passw0rd');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: /create account/i }));

    expect(await screen.findByRole('heading', { name: 'Registration is closed' })).toBeInTheDocument();
    expect(screen.getByText('Registration is closed at the moment.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /create account/i })).not.toBeInTheDocument();
  });
});

describe('invitations to register', () => {
  it.each([
    ['sign-in page', <LoginPage key="login" />],
    ['password reset page', <ForgotPasswordPage key="forgot" />],
    ['home page header', <Header key="header" />],
    ['home page plans', <Pricing key="pricing" />],
    ['home page closing section', <FinalCTA key="cta" />],
  ])('are not made on the %s', (_name, page) => {
    render(page);
    expect(signUpLinks().length).toBeGreaterThan(0);

    siteSettings({ registrationEnabled: false });

    expect(signUpLinks()).toHaveLength(0);
  });

  it('are replaced by a plain statement where a page is mostly about signing up', () => {
    siteSettings({ registrationEnabled: false });
    render(
      <>
        <LoginPage />
        <FinalCTA />
      </>
    );

    expect(screen.getAllByText(/registration is closed at the moment/i)).toHaveLength(2);
  });

  it('are not made after a visitor shortened a link', async () => {
    jest.spyOn(api, 'post').mockResolvedValue({
      data: {
        success: true,
        data: {
          link: { slug: 'abc123', originalUrl: 'https://example.com', shortUrl: 'http://localhost:5000/abc123' },
          duplicate: false,
        },
      },
    });
    siteSettings({ registrationEnabled: false });
    const user = userEvent.setup();
    render(<Hero />);

    await user.type(screen.getByPlaceholderText(/paste your long url/i), 'example.com');
    await user.click(screen.getByRole('button', { name: /shorten url/i }));
    await screen.findByRole('link', { name: 'http://localhost:5000/abc123' });

    expect(signUpLinks()).toHaveLength(0);
  });
});

describe('signing in with a provider', () => {
  const open = (query: string) => {
    mockParams = new URLSearchParams(query);
    window.history.pushState({}, '', `/auth/callback?${query}`);
    render(<OAuthCallbackPage />);
  };

  it('explains that no account could be created because registration is closed', async () => {
    open('error=registration_closed');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/registration is closed/i);
    expect(alert).toHaveTextContent(/if you already have an account/i);
    expect(screen.getByRole('link', { name: 'Back to sign in' })).toHaveAttribute('href', '/login');
  });

  it.each(['oauth_failed', 'something_new'])('falls back to a general message for %s', async (error) => {
    open(`error=${error}`);

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Sign-in with that provider failed. Please try again.'
      )
    );
  });
});
