import { screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import SupportPage from '@/app/dashboard/support/page';
import SupportTicketPage from '@/app/dashboard/support/[id]/page';
import { api } from '@/lib/axios';
import type { SupportTicket } from '@/types/tickets';
import { router, visit } from '../admin/helpers/navigation';
import { ok, renderPage, signIn } from '../admin/helpers/render';

jest.mock('next/navigation', () =>
  jest.requireActual('../admin/helpers/navigation')
);
jest.mock('@/lib/axios', () => {
  const api = { get: jest.fn(), post: jest.fn() };
  return { __esModule: true, api, default: api };
});

const get = api.get as jest.Mock;
const post = api.post as jest.Mock;

const id = 'f'.repeat(24);
const ticket: SupportTicket = {
  id,
  subject: 'Cannot pay',
  description: 'First line\nSecond line',
  status: 'open',
  priority: 'medium',
  category: 'billing',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  resolvedAt: null,
  responses: [],
};
const list = (tickets: SupportTicket[], total = tickets.length, page = 1) =>
  ok({
    tickets,
    pagination: { page, limit: 10, total, pages: Math.ceil(total / 10) },
  });

beforeEach(() => {
  [get, post].forEach(mock => mock.mockReset());
  signIn('user');
});

describe('Ticket list', () => {
  beforeEach(() => visit('/dashboard/support'));

  it('loads one page and keeps page and status in the URL', async () => {
    get.mockResolvedValue(list([ticket], 25));
    renderPage(<SupportPage />);
    expect(
      await screen.findByRole('link', { name: 'Cannot pay' })
    ).toHaveAttribute('href', `/dashboard/support/${id}`);
    expect(get.mock.lastCall?.[0]).toBe('/tickets');
    expect(get.mock.lastCall?.[1].params).toEqual({ page: 1, limit: 10 });

    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() =>
      expect(get.mock.lastCall?.[1].params).toEqual({ page: 2, limit: 10 })
    );
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'closed');
    await waitFor(() =>
      expect(get.mock.lastCall?.[1].params).toEqual({
        page: 1,
        limit: 10,
        status: 'closed',
      })
    );
    expect(window.location.search).toBe('?status=closed');
  });

  it('shows errors with a retry, then the empty state', async () => {
    get.mockRejectedValueOnce({ message: 'Not now', status: 400 });
    renderPage(<SupportPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Not now');
    get.mockResolvedValue(list([]));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No tickets yet')).toBeInTheDocument();
  });
});

describe('New ticket', () => {
  const openForm = async () => {
    visit('/dashboard/support');
    get.mockResolvedValue(list([]));
    renderPage(<SupportPage />);
    await userEvent.click(screen.getByRole('button', { name: 'New ticket' }));
    return screen.getByRole('button', { name: 'Send ticket' });
  };
  const fill = async () => {
    await userEvent.type(screen.getByLabelText('Subject'), ' Cannot pay ');
    await userEvent.type(
      screen.getByLabelText('Description'),
      'My card is refused'
    );
  };

  it('checks the lengths before sending', async () => {
    const send = await openForm();
    await userEvent.type(screen.getByLabelText('Subject'), 'ab');
    expect(screen.getByText('2/200 characters')).toBeInTheDocument();
    await userEvent.click(send);
    expect(screen.getByText('Enter at least 3 characters.')).toBeVisible();
    expect(screen.getByLabelText('Description')).toBeInvalid();
    expect(post).not.toHaveBeenCalled();
  });

  it('sends the ticket once and opens it', async () => {
    let answer: (response: unknown) => void = () => {};
    post.mockReturnValue(new Promise(resolve => (answer = resolve)));
    const send = await openForm();
    await fill();
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'billing');
    await userEvent.dblClick(send);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/tickets', {
      subject: 'Cannot pay',
      description: 'My card is refused',
      category: 'billing',
      priority: 'medium',
    });
    answer(ok({ ticket }));
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(`/dashboard/support/${id}`)
    );
    expect(send).toBeDisabled();
  });

  it.each([
    [{ status: 409 }, '10 open tickets'],
    [{ status: 429, retryAfterSeconds: 600 }, 'in 10 minutes'],
  ])('explains %j and keeps the text', async (error, text) => {
    post.mockRejectedValue({ message: 'Refused', ...error });
    const send = await openForm();
    await fill();
    await userEvent.click(send);
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(screen.getByLabelText('Description')).toHaveValue(
      'My card is refused'
    );
    expect(post).toHaveBeenCalledTimes(1);
  });
});

describe('Ticket conversation', () => {
  const openTicket = (fields: Partial<SupportTicket> = {}) => {
    visit(`/dashboard/support/${id}`, { id });
    get.mockResolvedValue(ok({ ticket: { ...ticket, ...fields } }));
    return renderPage(<SupportTicketPage />);
  };

  it('renders messages as text with their line breaks', async () => {
    const hostile = '<b>Hi</b>\njavascript:alert(1) https://example.com';
    const { container } = openTicket({
      responses: [
        {
          message: hostile,
          isAdmin: true,
          authorName: 'Support Ann',
          createdAt: '2026-01-02T00:00:00.000Z',
        },
      ],
    });
    expect(await screen.findByText('Support Ann')).toBeInTheDocument();
    const message = [...container.querySelectorAll('li p')].find(
      element => element.textContent === hostile
    );
    expect(message).toHaveClass('whitespace-pre-wrap');
    expect(message?.children).toHaveLength(0);
  });

  it('adds a reply and shows it', async () => {
    openTicket({ status: 'resolved' });
    const box = await screen.findByRole('textbox', { name: 'Your reply' });
    expect(screen.getByText(/opens this ticket again/)).toBeInTheDocument();
    const send = screen.getByRole('button', { name: 'Send reply' });
    await userEvent.type(box, '  ');
    expect(send).toBeDisabled();
    await userEvent.type(box, 'Still broken');

    const updated = {
      ...ticket,
      responses: [
        {
          message: 'Still broken',
          isAdmin: false,
          authorName: 'Me',
          createdAt: '2026-01-03T00:00:00.000Z',
        },
      ],
    };
    get.mockResolvedValue(ok({ ticket: updated }));
    post.mockResolvedValue(ok({ ticket: updated }));
    await userEvent.dblClick(send);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(`/tickets/${id}/responses`, {
      message: 'Still broken',
    });
    expect(await screen.findByText('Still broken')).toBeInTheDocument();
    expect(box).toHaveValue('');
  });

  it('does not take replies on a closed ticket', async () => {
    openTicket({ status: 'closed' });
    expect(await screen.findByText(/This ticket is closed/)).toBeVisible();
    expect(screen.getByRole('textbox')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send reply' })).toBeDisabled();
  });

  it('keeps the text when the ticket was closed in the meantime', async () => {
    openTicket();
    const box = await screen.findByRole('textbox', { name: 'Your reply' });
    await userEvent.type(box, 'One more thing');
    get.mockResolvedValue(ok({ ticket: { ...ticket, status: 'closed' } }));
    post.mockRejectedValue({ message: 'This ticket is closed', status: 409 });
    await userEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    expect(await screen.findByText(/you cannot reply to it/)).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'This ticket is closed'
    );
    expect(box).toHaveValue('One more thing');
  });

  it('says when a ticket does not exist', async () => {
    visit('/dashboard/support/x', { id: 'x' });
    get.mockRejectedValue({ message: 'Ticket not found', status: 404 });
    renderPage(<SupportTicketPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Not found');
    expect(get).toHaveBeenCalledTimes(1);
  });
});
