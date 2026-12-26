/**
 * Handing a verified domain to another account: the owner offers and may cancel,
 * the account the offer was made to accepts or declines. Both are told that the
 * links on the domain move with it.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import api from '@/lib/axios';
import { PLANS_PATH } from '@/lib/plan-refusal';
import { apiDomain, incoming, ok, openPage, refusal, serve, stubBrowser } from './domains-page';

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() };
  return { useRouter: () => router };
});

const OFFERED =
  'Transfer offered. If an account is registered with this email address, it can accept the domain within 7 days.';

const offer = { toEmail: 'bob@example.com', offeredAt: '2026-12-20T00:00:00.000Z', expiresAt: '2026-12-27T12:00:00.000Z' };

beforeAll(stubBrowser);

beforeEach(() => {
  jest.restoreAllMocks();
  jest.spyOn(toast, 'error');
  jest.spyOn(toast, 'success');
});

async function openMenu(user: ReturnType<typeof openPage>, name = 'go.example.com') {
  await user.click(await screen.findByRole('button', { name: `Actions for ${name}` }));
}

describe('offering a domain', () => {
  it('explains what moves and that the address is not confirmed, then sends the offer', async () => {
    serve();
    const post = jest
      .spyOn(api, 'post')
      .mockResolvedValue(ok({ domain: apiDomain({ pendingTransfer: offer }) }, OFFERED));
    const user = openPage();

    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: /transfer to another account/i }));

    const dialog = await screen.findByRole('dialog', { name: /transfer go\.example\.com/i });
    expect(dialog).toHaveTextContent(/all the links you created on it move to that account/i);
    expect(dialog).toHaveTextContent(/if this address has an account, it sees the offer/i);
    expect(dialog).toHaveTextContent(/7 days/);

    await user.type(within(dialog).getByLabelText(/email address of the receiving account/i), 'bob@example.com');
    await user.click(within(dialog).getByRole('button', { name: 'Offer domain' }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/domains/d1/transfer-offer', { email: 'bob@example.com' })
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(OFFERED, expect.anything()));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows why the server refused the offer, in the dialog', async () => {
    serve();
    jest
      .spyOn(api, 'post')
      .mockRejectedValue(refusal(400, 'TRANSFER_TO_SELF', 'This domain already belongs to your account'));
    const user = openPage();

    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: /transfer to another account/i }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/email address/i), 'me@example.com');
    await user.click(within(dialog).getByRole('button', { name: 'Offer domain' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'This domain already belongs to your account'
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('is not possible for a domain that is not verified', async () => {
    serve({ domains: [apiDomain({ isVerified: false, isActive: false })] });
    const user = openPage();

    await openMenu(user);

    expect(await screen.findByRole('menuitem', { name: /verify domain/i })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /transfer/i })).not.toBeInTheDocument();
  });

  it('shows an open offer with its recipient and end, and lets the owner cancel it', async () => {
    serve({ domains: [apiDomain({ pendingTransfer: offer })] });
    const remove = jest.spyOn(api, 'delete').mockResolvedValue(ok({ domain: apiDomain() }));
    const user = openPage();

    const row = (await screen.findByText('go.example.com')).closest('tr')!;
    expect(row).toHaveTextContent('Offered to bob@example.com until Dec 27, 2026');

    await user.click(
      within(row).getByRole('button', { name: 'Cancel the transfer offer for go.example.com' })
    );

    await waitFor(() => expect(remove).toHaveBeenCalledWith('/domains/d1/transfer-offer'));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Transfer offer cancelled'));

    // A second offer cannot be made while one is open
    await openMenu(user);
    expect(screen.queryByRole('menuitem', { name: /transfer to another account/i })).not.toBeInTheDocument();
  });
});

describe('offers made to the account', () => {
  const section = () => screen.findByRole('region', { name: 'Domains offered to you' });

  it('lists who offers which domain, until when, and the links that come with it', async () => {
    serve({ transfers: { emailVerified: true, transfers: [incoming()] } });
    openPage();

    const offers = await section();
    expect(offers).toHaveTextContent('links.other.example');
    expect(offers).toHaveTextContent('Alice Owner (alice@example.com)');
    expect(offers).toHaveTextContent('Dec 27, 2026');
    expect(offers).toHaveTextContent('12 links on this domain (8 active) move to your account with it');
  });

  it('asks before accepting, naming the links, and then takes the domain over', async () => {
    serve({ transfers: { emailVerified: true, transfers: [incoming()] } });
    const post = jest
      .spyOn(api, 'post')
      .mockResolvedValue(ok({ domain: apiDomain({ _id: 'd9', domain: 'links.other.example' }), movedLinks: 12 }));
    const user = openPage();

    await user.click(within(await section()).getByRole('button', { name: 'Accept links.other.example' }));

    const confirm = await screen.findByRole('alertdialog', { name: 'Accept links.other.example?' });
    expect(confirm).toHaveTextContent(/12 links \(8 active\)/);
    expect(confirm).toHaveTextContent(/count towards the links of your plan/i);
    expect(post).not.toHaveBeenCalled();

    await user.click(within(confirm).getByRole('button', { name: 'Accept domain' }));

    await waitFor(() => expect(post).toHaveBeenCalledWith('/domains/transfers/d9/accept'));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('links.other.example is now yours, with 12 links.')
    );
  });

  it.each([
    [
      409,
      'LINK_LIMIT_REACHED',
      'The domain has 8 active links, but your plan allows 50. You need 3 more free slots: remove or deactivate links, or upgrade your plan.',
    ],
    [403, 'DOMAIN_LIMIT_REACHED', 'Your plan allows 1 custom domain and all of them are in use. Remove a domain or upgrade your plan.'],
    [403, 'CUSTOM_DOMAINS_NOT_IN_PLAN', 'Your plan does not include custom domains. Please upgrade your plan.'],
  ])('keeps the offer when the plan has no room (%s %s) and points to the plans', async (status, code, message) => {
    serve({ transfers: { emailVerified: true, transfers: [incoming()] } });
    jest.spyOn(api, 'post').mockRejectedValue(refusal(status, code, message));
    const user = openPage();

    await user.click(within(await section()).getByRole('button', { name: 'Accept links.other.example' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Accept domain' })
    );

    const notice = await within(await section()).findByRole('alert');
    expect(notice).toHaveTextContent(`${message} The offer stays open.`);
    expect(within(notice).getByRole('link', { name: 'See plans' })).toHaveAttribute('href', PLANS_PATH);
    expect(within(await section()).getByRole('button', { name: 'Accept links.other.example' })).toBeInTheDocument();
  });

  it('asks before declining, and then declines', async () => {
    serve({ transfers: { emailVerified: true, transfers: [incoming()] } });
    const post = jest.spyOn(api, 'post').mockResolvedValue({ data: { success: true } } as never);
    const user = openPage();

    await user.click(within(await section()).getByRole('button', { name: 'Decline links.other.example' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Decline links.other.example?' });
    expect(confirm).toHaveTextContent(/stays with Alice Owner \(alice@example\.com\)/);
    await user.click(within(confirm).getByRole('button', { name: 'Decline offer' }));

    await waitFor(() => expect(post).toHaveBeenCalledWith('/domains/transfers/d9/decline'));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Transfer offer declined'));
  });

  it('tells an account with an unverified email address to verify it first', async () => {
    serve({ transfers: { emailVerified: false, transfers: [] } });
    openPage();

    const note = await screen.findByText(/offers made to your email address appear here once you have verified it/i);
    expect(within(note.closest('section')!).getByRole('link', { name: /verify your email/i })).toHaveAttribute(
      'href',
      '/dashboard/settings'
    );
  });

  it('shows nothing when no domain is offered', async () => {
    serve();
    openPage();

    await screen.findByText('go.example.com');
    expect(screen.queryByRole('region', { name: 'Domains offered to you' })).not.toBeInTheDocument();
    expect(screen.queryByText(/contact support/i)).not.toBeInTheDocument();
  });
});
