/**
 * The operator's announcement: plain text above the public pages and the
 * dashboard, which a visitor can close until the text changes.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AnnouncementBanner } from '@/components/sitewide/AnnouncementBanner';
import DashboardLayout from '@/app/dashboard/layout';
import AuthLayout from '@/app/(auth)/layout';
import Home from '@/app/page';
import api from '@/lib/axios';
import { DISMISSED_ANNOUNCEMENT_KEY, useSiteSettingsStore } from '@/stores/site-settings-store';
import { ok, signIn, withQueryClient } from '../admin/helpers/render';
import { visit } from '../admin/helpers/navigation';
import { stubBrowserApis } from '../components/landing/browser';
import { forgetSiteSettings, siteSettings } from './site-settings';

jest.mock('next/navigation', () => jest.requireActual('../admin/helpers/navigation'));
// The frame of the dashboard that is not under test
jest.mock('@/components/layout/GlobalSearch', () => ({ GlobalSearch: () => null }));
jest.mock('@/components/layout/QuickActions', () => ({ QuickActions: () => null }));
jest.mock('@/components/layout/NotificationCenter', () => ({ NotificationCenter: () => null }));
jest.mock('@/hooks/useKeyboardShortcuts', () => ({
  useKeyboardShortcuts: () => {},
  getShortcutDisplay: () => '',
}));
jest.mock('@/hooks/useCurrentUser', () => ({ useCurrentUserSync: () => {} }));

const TEXT = 'Maintenance on Sunday from 02:00 to 03:00 UTC.';
const banner = () => screen.queryByRole('region', { name: 'Announcement' });

beforeAll(stubBrowserApis);
beforeEach(forgetSiteSettings);

describe('announcement banner', () => {
  it('shows the announcement', () => {
    render(<AnnouncementBanner />);
    expect(banner()).not.toBeInTheDocument();

    siteSettings({ announcement: TEXT });

    expect(banner()).toHaveTextContent(TEXT);
  });

  it('shows nothing when there is none', () => {
    render(<AnnouncementBanner />);
    siteSettings({ announcement: '' });

    expect(banner()).not.toBeInTheDocument();
  });

  it('treats the text as text', () => {
    const { container } = render(<AnnouncementBanner />);
    siteSettings({ announcement: '<img src=x onerror=alert(1)> <b>bold</b>' });

    expect(banner()).toHaveTextContent('<img src=x onerror=alert(1)> <b>bold</b>');
    expect(container.querySelector('img, b')).toBeNull();
  });

  it('can be closed, stays closed on the next visit, and returns with a new text', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<AnnouncementBanner />);
    siteSettings({ announcement: TEXT });

    await user.click(screen.getByRole('button', { name: 'Dismiss announcement' }));

    expect(banner()).not.toBeInTheDocument();
    expect(localStorage.getItem(DISMISSED_ANNOUNCEMENT_KEY)).toBe(TEXT);

    // A later visit: the store starts from what the browser kept
    unmount();
    useSiteSettingsStore.setState({ settings: null, dismissedAnnouncement: TEXT });
    render(<AnnouncementBanner />);
    siteSettings({ announcement: TEXT });
    expect(banner()).not.toBeInTheDocument();

    siteSettings({ announcement: 'Back to normal.' });
    expect(banner()).toHaveTextContent('Back to normal.');
  });
});

describe('where the announcement appears', () => {
  it('on the home page', () => {
    siteSettings({ announcement: TEXT });
    render(<Home />);

    expect(banner()).toHaveTextContent(TEXT);
  });

  it('on the sign-in and registration pages', () => {
    siteSettings({ announcement: TEXT });
    render(
      <AuthLayout>
        <p>form</p>
      </AuthLayout>
    );

    expect(banner()).toHaveTextContent(TEXT);
  });

  it('in the dashboard', () => {
    signIn('user');
    visit('/dashboard/links');
    api.defaults.adapter = async (config) => ({ ...ok({}), status: 200, statusText: '', headers: {}, config });
    siteSettings({ announcement: TEXT });
    render(
      withQueryClient(
        <DashboardLayout>
          <p>page</p>
        </DashboardLayout>
      )
    );

    expect(banner()).toHaveTextContent(TEXT);
  });
});
