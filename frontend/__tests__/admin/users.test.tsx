import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import AdminUsersPage from '@/app/admin/users/page';
import AdminUserPage from '@/app/admin/users/[id]/page';
import { api } from '@/lib/axios';
import { navigate, router, visit } from './helpers/navigation';
import {
  OWN_ID,
  makeUserDetail,
  makeUserRow,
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

const bob = makeUserRow();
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
        makeUserRow({ _id: OWN_ID, email: 'me@example.com', role: 'admin' }),
        makeUserRow({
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
    const eve = makeUserRow({ _id: 'e'.repeat(24), email: 'eve@example.com' });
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

describe('Plans in the users list', () => {
  const planOf = async (email: string) => {
    const row = (await screen.findByText(email)).closest('tr')!;
    return within(row).getByTestId('plan');
  };

  it('shows the plan in force, and names a paid plan that has ended', async () => {
    const paid = { type: 'pro', autoRenew: false, endDate: '2026-11-01T00:00:00.000Z' } as const;
    get.mockResolvedValue(
      page([
        makeUserRow({ effectivePlan: { type: 'pro', isExpired: false }, plan: paid }),
        makeUserRow({
          _id: 'c'.repeat(24),
          email: 'eve@example.com',
          name: 'Eve',
          plan: paid,
          effectivePlan: { type: 'free', isExpired: true },
        }),
        makeUserRow({ _id: 'd'.repeat(24), email: 'dan@example.com', name: 'Dan' }),
      ])
    );
    renderPage(<AdminUsersPage />);

    expect((await planOf('bob@example.com')).textContent).toBe('Pro');
    const ended = await planOf('eve@example.com');
    expect(ended).toHaveTextContent('Free');
    expect(ended).toHaveTextContent('Pro plan ended');
    expect((await planOf('dan@example.com')).textContent).toBe('Free');
  });

  it('lists an account whose paid plan has ended under the Free plan it was asked for', async () => {
    get.mockResolvedValue(
      page([
        makeUserRow({
          plan: { type: 'business', autoRenew: true, endDate: '2026-10-01T00:00:00.000Z' },
          effectivePlan: { type: 'free', isExpired: true },
        }),
      ])
    );
    renderPage(<AdminUsersPage />);
    await screen.findByText('bob@example.com');

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Plan' }), 'free');

    await waitFor(() => expect(lastQuery()).toEqual({ page: 1, limit: 20, planType: 'free' }));
    const cell = await planOf('bob@example.com');
    expect(cell).toHaveTextContent('Free');
    expect(cell).toHaveTextContent('Business plan ended');
  });
});

describe('Deleting a user', () => {
  it('needs the email address and leaves the page of the deleted user', async () => {
    visit(`/admin/users/${bob._id}`, { id: bob._id });
    get.mockResolvedValue(ok(makeUserDetail({ user: bob })));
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

describe('User details', () => {
  /** The value next to a label of a details list */
  const valueOf = (label: string) =>
    screen.getByText(label, { selector: 'dt' }).nextElementSibling;

  const open = async (detail = makeUserDetail()) => {
    visit(`/admin/users/${detail.user._id}`, { id: detail.user._id });
    get.mockResolvedValue(ok(detail));
    renderPage(<AdminUserPage />);
    await screen.findByRole('heading', { name: detail.user.name });
  };

  it('shows the plan in force and what the account uses of it', async () => {
    await open();

    expect(valueOf('Plan')).toHaveTextContent('Pro');
    expect(valueOf('Renews automatically')).toHaveTextContent('Yes');
    expect(valueOf('Active links')).toHaveTextContent('8 of 5,000');
    expect(valueOf('Custom domains')).toHaveTextContent('1 of 3');
    expect(valueOf('Tracked clicks since Dec 1, 2026')).toHaveTextContent('420 of 100,000');
    expect(valueOf('All links, inactive ones included')).toHaveTextContent('12');
    expect(valueOf('All clicks on those links')).toHaveTextContent('3,456');
    expect(screen.queryByText(/ended/i)).not.toBeInTheDocument();
  });

  it('writes out a limit that the plan does not have', async () => {
    const detail = makeUserDetail();
    await open({
      ...detail,
      plan: { ...detail.plan, type: 'enterprise', storedType: 'enterprise' },
      usage: {
        ...detail.usage,
        links: { used: 8, limit: -1, percentage: 0 },
        clicks: { used: 420, limit: -1, percentage: 0 },
        domains: { used: 1, limit: -1, percentage: 0 },
      },
    });

    expect(valueOf('Active links')).toHaveTextContent('8, no limit');
    expect(valueOf('Custom domains')).toHaveTextContent('1, no limit');
    expect(screen.queryByText(/-1/)).not.toBeInTheDocument();
  });

  it('shows a paid plan that has ended as ended, with the Free plan in force', async () => {
    const detail = makeUserDetail();
    await open({
      ...detail,
      plan: {
        type: 'free',
        storedType: 'pro',
        isExpired: true,
        startDate: '2026-10-01T00:00:00.000Z',
        endDate: '2026-11-01T00:00:00.000Z',
        autoRenew: false,
      },
      usage: {
        ...detail.usage,
        links: { used: 8, limit: 50, percentage: 16 },
        clicks: { used: 420, limit: 1000, percentage: 42 },
        domains: { used: 1, limit: 0, percentage: 100 },
        periodStart: '2026-12-01T00:00:00.000Z',
        periodEnd: '2026-11-01T00:00:00.000Z',
        nextBillingDate: null,
        daysRemaining: 0,
      },
    });

    expect(valueOf('Plan')).toHaveTextContent('Free');
    expect(valueOf('Ended plan')).toHaveTextContent('Pro, paid until Nov 1, 2026');
    expect(valueOf('Active links')).toHaveTextContent('8 of 50');
    expect(valueOf('Custom domains')).toHaveTextContent('1 of 0');
    // The dates of the plan that is over are not presented as those of the Free plan
    expect(screen.queryByText('Plan ends')).not.toBeInTheDocument();
    expect(screen.queryByText('Renews automatically')).not.toBeInTheDocument();
  });

  it('says when a running plan ends', async () => {
    const detail = makeUserDetail();
    await open({ ...detail, plan: { ...detail.plan, autoRenew: false } });

    expect(valueOf('Plan ends')).toHaveTextContent('Jan 1, 2027');
    expect(valueOf('Renews automatically')).toHaveTextContent('No');
  });

  it('has no end date for an account on the Free plan', async () => {
    const detail = makeUserDetail();
    await open({
      ...detail,
      plan: {
        type: 'free',
        storedType: 'free',
        isExpired: false,
        startDate: '2026-12-01T00:00:00.000Z',
        endDate: null,
        autoRenew: false,
      },
    });

    expect(valueOf('Plan')).toHaveTextContent('Free');
    expect(screen.queryByText('Plan ends')).not.toBeInTheDocument();
    expect(screen.queryByText('Ended plan')).not.toBeInTheDocument();
  });
});
