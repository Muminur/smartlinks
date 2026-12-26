import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import BillingPage from '@/app/dashboard/billing/page';
import api, { navigation } from '@/lib/axios';
import type { Payment, Subscription } from '@/lib/api/billing';
import {
  checkout,
  makeEndedSubscription,
  makePayment,
  makeSubscription,
  ok,
  renderWithClient,
} from './fixtures';

const mockReplace = jest.fn();
const mockRouter = { replace: mockReplace, push: jest.fn() };
let mockParams = new URLSearchParams();
jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => mockParams,
}));

let payments: Payment[];
let subscription: Subscription;
let post: jest.SpyInstance;
let assign: jest.SpyInstance;

beforeEach(() => {
  mockParams = new URLSearchParams();
  mockReplace.mockClear();
  payments = [];
  subscription = makeSubscription('free');
  assign = jest.spyOn(navigation, 'assign').mockImplementation(() => {});
  post = jest.spyOn(api, 'post');
  jest.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url === '/subscriptions/current') return ok({ subscription });
    if (url === '/payments/history') {
      return ok({ payments, pagination: { page: 1, limit: 20, total: payments.length, pages: 1 } });
    }
    if (url === '/payments/invoice/pay1') {
      return ok({
        invoice: {
          invoiceNumber: 'INV-1',
          invoiceDate: '2026-12-20T12:00:00.000Z',
          dueDate: '2026-12-20T12:00:00.000Z',
          customer: { name: '<img src=x onerror=alert(1)>', email: 'a@b.co' },
          items: [{ description: 'Pro - Monthly', quantity: 1, unitPrice: 9, total: 9 }],
          subtotal: 9,
          tax: 0,
          total: 9,
          currency: 'EUR',
          status: 'paid',
          transactionId: 'TXN_1',
        },
      });
    }
    throw new Error(`Unexpected GET ${url}`);
  });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('returning from the checkout', () => {
  it('verifies the payment, refreshes the data and cleans the URL', async () => {
    mockParams = new URLSearchParams('payment=success&transactionId=TXN_1');
    post.mockResolvedValue(ok({ payment: makePayment() }));
    const { invalidate } = renderWithClient(<BillingPage />);

    expect(screen.getByText('Confirming your payment…')).toBeInTheDocument();
    expect(await screen.findByText('Payment confirmed')).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/payments/verify', { transactionId: 'TXN_1' });
    expect(mockReplace).toHaveBeenCalledWith('/dashboard/billing', { scroll: false });
    for (const key of ['subscription', 'usage', 'history']) {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['billing', key] });
    }
  });

  it('does not call a failed payment a success', async () => {
    mockParams = new URLSearchParams('payment=success&transactionId=TXN_1');
    post.mockResolvedValue(ok({ payment: makePayment({ status: 'failed' }) }));
    renderWithClient(<BillingPage />);
    expect(await screen.findByText('Payment not completed')).toBeInTheDocument();
    expect(screen.queryByText('Payment confirmed')).not.toBeInTheDocument();
  });

  it('polls a pending payment a few times, then says it is still processing', async () => {
    jest.useFakeTimers();
    mockParams = new URLSearchParams('payment=success&transactionId=TXN_1');
    post.mockResolvedValue(ok({ payment: makePayment({ status: 'pending' }) }));
    renderWithClient(<BillingPage />);

    await act(() => jest.advanceTimersByTimeAsync(1000));
    expect(post).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Confirming your payment…')).toBeInTheDocument();

    await act(() => jest.advanceTimersByTimeAsync(120_000));
    expect(post).toHaveBeenCalledTimes(5);
    expect(screen.getByText('Your payment is still being processed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument();
  });

  it('offers another check when the verification fails', async () => {
    mockParams = new URLSearchParams('payment=success&transactionId=TXN_1');
    post.mockRejectedValueOnce({ status: 502, message: 'Gateway down' });
    renderWithClient(<BillingPage />);
    expect(await screen.findByText(/Gateway down.*do not pay again/)).toBeInTheDocument();

    post.mockResolvedValue(ok({ payment: makePayment() }));
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('Payment confirmed')).toBeInTheDocument();
  });

  it('reports a cancelled checkout without asking the server', async () => {
    mockParams = new URLSearchParams('payment=cancelled');
    renderWithClient(<BillingPage />);
    expect(await screen.findByText('Checkout cancelled')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith('/dashboard/billing', { scroll: false });
  });
});

describe('current plan', () => {
  it('says that a paid plan has ended and which plan applies now', async () => {
    subscription = makeEndedSubscription();
    renderWithClient(<BillingPage />);

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Your Pro plan ended on December 10, 2026. You are on the Free plan now.'
    );
    expect(screen.queryByText('Inactive')).not.toBeInTheDocument();
  });
});

describe('payment history', () => {
  it('retries a failed payment at the hosted checkout', async () => {
    payments = [makePayment({ status: 'failed' })];
    post.mockResolvedValue(ok(checkout));
    renderWithClient(<BillingPage />);

    expect(await screen.findByText('€9.00')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /invoice/i })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(assign).toHaveBeenCalledWith(checkout.checkoutUrl));
    expect(post).toHaveBeenCalledWith('/payments/pay1/retry', {});
  });

  it('says that payments are unavailable when the gateway is not configured', async () => {
    payments = [makePayment({ status: 'failed' })];
    post.mockRejectedValue({ status: 503, message: 'x' });
    renderWithClient(<BillingPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(
      await screen.findByText('Payments are not available on this server')
    ).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('shows a printable invoice and treats its content as text', async () => {
    payments = [makePayment()];
    const print = jest.fn();
    window.print = print;
    renderWithClient(<BillingPage />);

    await userEvent.click(await screen.findByRole('button', { name: 'View invoice INV-1' }));
    expect(await screen.findByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Print or save as PDF' }));
    expect(print).toHaveBeenCalledTimes(1);
  });
});
