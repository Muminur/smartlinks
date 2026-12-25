import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import AdminUsersPage from '@/app/admin/users/page';
import AdminUserPage from '@/app/admin/users/[id]/page';
import { api } from '@/lib/axios';
import { navigate, router, visit } from './helpers/navigation';
import {
  OWN_ID,
  makeUser,
  ok,
  page,
  renderPage,
  signIn,
} from './helpers/render';

jest.mock('next/navigation', () => jest.requireActual('./helpers/navigation'));
jest.mock('@/lib/axios', () => {
  const api = { get: jest.fn(), post: jest.fn(), delete: jest.fn() };
  return { __esModule: true, api, default: api };
});

const get = api.get as jest.Mock;
const post = api.post as jest.Mock;
const del = api.delete as jest.Mock;

const bob = makeUser();
const lastQuery = () => get.mock.lastCall?.[1].params;

beforeEach(() => {
  [get, post, del].forEach(mock => mock.mockReset());
  get.mockResolvedValue(page([bob], 45));
  signIn('admin');
  visit('/admin/users');
});

describe('Users list', () => {
  it('asks the server for one page and keeps the page in the URL', async () => {
    renderPage(<AdminUsersPage />);
    await screen.findByText('bob@example.com');
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.lastCall?.[0]).toBe('/admin/users');
    expect(lastQuery()).toEqual({ page: 1, limit: 20 });

    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(lastQuery()).toEqual({ page: 2, limit: 20 }));
    expect(window.location.search).toBe('?page=2');
  });

  it('searches once typing stops, from the first page', async () => {
    visit('/admin/users?page=2&role=user');
    renderPage(<AdminUsersPage />);
    await screen.findByText('bob@example.com');
    expect(lastQuery()).toEqual({ page: 2, limit: 20, role: 'user' });

    await userEvent.type(
      screen.getByRole('searchbox', { name: 'Search' }),
      'alice'
    );
    await waitFor(() =>
      expect(lastQuery()).toEqual({
        page: 1,
        limit: 20,
        role: 'user',
        search: 'alice',
      })
    );
    expect(get).toHaveBeenCalledTimes(2);
    expect(window.location.search).toBe('?role=user&search=alice');
  });

  it('restores filters from the URL and ignores values the API would reject', async () => {
    visit(
      '/admin/users?isBanned=true&planType=pro&role=root&page=-4&limit=5000'
    );
    renderPage(<AdminUsersPage />);
    await screen.findByText('bob@example.com');
    expect(lastQuery()).toEqual({
      page: 1,
      limit: 20,
      isBanned: 'true',
      planType: 'pro',
    });
    expect(screen.getByLabelText('Status')).toHaveValue('true');
    expect(screen.getByLabelText('Role')).toHaveValue('');
  });

  it('follows the back button', async () => {
    visit('/admin/users?search=alice');
    renderPage(<AdminUsersPage />);
    await screen.findByText('bob@example.com');
    act(() => navigate('/admin/users'));
    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveValue('');
  });

  it('offers no ban or delete for admins, the current one included', async () => {
    get.mockResolvedValue(
      page([
        makeUser({ _id: OWN_ID, email: 'me@example.com', role: 'admin' }),
        makeUser({
          _id: 'd'.repeat(24),
          email: 'other-admin@example.com',
          role: 'admin',
        }),
      ])
    );
    renderPage(<AdminUsersPage />);
    await screen.findByText('me@example.com');
    expect(
      screen.queryByRole('button', { name: /^(Ban|Delete) / })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('checkbox', { name: /^Select .*@/ })
    ).not.toBeInTheDocument();
  });

  it('shows an empty state and an error state with retry', async () => {
    get.mockRejectedValueOnce({ message: 'Search is broken', status: 400 });
    renderPage(<AdminUsersPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Search is broken'
    );

    get.mockResolvedValue(page([]));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No users found')).toBeInTheDocument();
  });

  it('names the missing permission instead of showing a generic error', async () => {
    get.mockRejectedValue({
      message: 'Access denied. Required permission: users:read',
      status: 403,
    });
    renderPage(<AdminUsersPage />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('You do not have permission');
    expect(alert).toHaveTextContent('users:read');
    expect(get).toHaveBeenCalledTimes(1);
  });
});

describe('Banning', () => {
  const openBan = async () => {
    renderPage(<AdminUsersPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Ban bob@example.com' })
    );
    return within(screen.getByRole('alertdialog', { name: 'Ban this user?' }));
  };

  it('needs a confirmation and a reason', async () => {
    post.mockResolvedValue(ok({ user: bob }));
    const dialog = await openBan();
    expect(
      dialog.getByText(/short links stop redirecting/)
    ).toBeInTheDocument();
    const confirm = dialog.getByRole('button', { name: 'Ban user' });
    expect(confirm).toBeDisabled();
    await userEvent.type(
      dialog.getByRole('textbox', { name: 'Reason' }),
      '   '
    );
    expect(confirm).toBeDisabled();
    expect(post).not.toHaveBeenCalled();

    await userEvent.type(
      dialog.getByRole('textbox', { name: 'Reason' }),
      'Spam'
    );
    await userEvent.click(confirm);
    expect(post).toHaveBeenCalledWith(`/admin/users/${bob._id}/ban`, {
      reason: 'Spam',
    });
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    );
    // The list is loaded again
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });

  it('shows the missing permission in the dialog and does not repeat the request', async () => {
    post.mockRejectedValue({
      message: 'Access denied. Required permission: users:ban',
      status: 403,
    });
    const dialog = await openBan();
    await userEvent.type(
      dialog.getByRole('textbox', { name: 'Reason' }),
      'Spam'
    );
    await userEvent.click(dialog.getByRole('button', { name: 'Ban user' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('users:ban');
    expect(dialog.getByRole('button', { name: 'Ban user' })).toBeDisabled();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('never repeats a failed ban by itself', async () => {
    post.mockRejectedValue({ message: 'Database is down', status: 500 });
    const dialog = await openBan();
    await userEvent.type(
      dialog.getByRole('textbox', { name: 'Reason' }),
      'Spam'
    );
    await userEvent.click(dialog.getByRole('button', { name: 'Ban user' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(
      'Database is down'
    );
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('bans the selected users and lists the ones that failed', async () => {
    const eve = makeUser({ _id: 'e'.repeat(24), email: 'eve@example.com' });
    get.mockResolvedValue(page([bob, eve]));
    post.mockResolvedValue(
      ok({
        successCount: 1,
        failedCount: 1,
        errors: [{ userId: eve._id, message: 'User is already banned' }],
      })
    );
    renderPage(<AdminUsersPage />);
    await userEvent.click(
      await screen.findByRole('checkbox', { name: /^Select all users/ })
    );
    await userEvent.click(screen.getByRole('button', { name: 'Ban selected' }));
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Reason' }),
      'Spam'
    );
    await userEvent.click(screen.getByRole('button', { name: 'Ban users' }));

    expect(post).toHaveBeenCalledWith('/admin/users/bulk-ban', {
      userIds: [bob._id, eve._id],
      reason: 'Spam',
    });
    expect(
      await screen.findByText('Some users were not banned')
    ).toBeInTheDocument();
    expect(
      screen.getByText('eve@example.com: User is already banned')
    ).toBeInTheDocument();
  });
});

describe('Deleting a user', () => {
  it('needs the email address and leaves the page of the deleted user', async () => {
    visit(`/admin/users/${bob._id}`, { id: bob._id });
    get.mockResolvedValue(ok({ user: bob, stats: { links: 3, clicks: 9 } }));
    del.mockResolvedValue(ok());
    renderPage(<AdminUserPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Delete bob@example.com' })
    );

    const dialog = within(screen.getByRole('alertdialog'));
    const confirm = dialog.getByRole('button', { name: 'Delete user' });
    const input = dialog.getByRole('textbox', {
      name: /Type bob@example.com to confirm/,
    });
    await userEvent.type(input, 'bob@example.co');
    expect(confirm).toBeDisabled();
    await userEvent.type(input, '{Enter}');
    expect(del).not.toHaveBeenCalled();

    await userEvent.type(input, 'm');
    await userEvent.click(confirm);
    expect(del).toHaveBeenCalledWith(`/admin/users/${bob._id}`);
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith('/admin/users')
    );
    // The deleted account is not loaded again
    expect(get).toHaveBeenCalledTimes(1);
  });
});
