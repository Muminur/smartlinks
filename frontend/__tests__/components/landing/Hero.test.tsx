import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import api from '@/lib/axios';
import { PLANS } from '@/lib/constants';
import { Hero } from '@/components/landing/Hero';
import { stubBrowserApis } from './browser';

const SHORT_URL = 'http://localhost:5000/abc123';

/** What the server returns for a link made without an account: there is no `qrCode` */
const guestLink = {
  slug: 'abc123',
  originalUrl: 'https://example.com/a/long/path',
  shortUrl: SHORT_URL,
};

const mockEncoded = jest.fn();

// The real component, with a note of what it was asked to encode
jest.mock('qrcode.react', () => {
  const actual = jest.requireActual('qrcode.react');
  const { createElement, forwardRef } = jest.requireActual('react');
  return {
    ...actual,
    QRCodeCanvas: forwardRef(function QRCodeCanvas(
      props: { value: string },
      ref: React.Ref<HTMLCanvasElement>
    ) {
      mockEncoded(props.value);
      return createElement(actual.QRCodeCanvas, { ...props, ref });
    }),
  };
});

const fillRect = jest.fn();

beforeAll(stubBrowserApis);

beforeEach(() => {
  mockEncoded.mockClear();
  fillRect.mockClear();
  // jsdom has no canvas: a context that records what is drawn stands in for it
  jest
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue({ scale: jest.fn(), fillRect } as unknown as CanvasRenderingContext2D);
  jest
    .spyOn(api, 'post')
    .mockResolvedValue({ data: { success: true, data: { link: guestLink, duplicate: false } } });
});

afterEach(() => jest.restoreAllMocks());

async function shorten() {
  const user = userEvent.setup();
  render(<Hero />);
  await user.type(screen.getByPlaceholderText(/paste your long url/i), 'example.com/a/long/path');
  await user.click(screen.getByRole('button', { name: /shorten url/i }));
  await screen.findByRole('link', { name: SHORT_URL });
  return user;
}

describe('home page QR code', () => {
  it('draws the code in the browser from the short URL', async () => {
    const user = await shorten();
    expect(screen.queryByRole('img', { name: /qr code/i })).not.toBeInTheDocument();

    const toggle = screen.getByRole('button', { name: 'Show QR Code' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);

    expect(screen.getByRole('img', { name: `QR code for ${SHORT_URL}` })).toBeInTheDocument();
    expect(mockEncoded).toHaveBeenLastCalledWith(SHORT_URL);
    expect(fillRect).toHaveBeenCalled();

    const hide = screen.getByRole('button', { name: 'Hide QR Code' });
    expect(hide).toHaveAttribute('aria-expanded', 'true');
    await user.click(hide);
    expect(screen.queryByRole('img', { name: /qr code/i })).not.toBeInTheDocument();
  });

  it('downloads the code as a PNG named after the link', async () => {
    const saved: Array<{ href: string; download: string }> = [];
    jest.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,QR');
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      saved.push({ href: this.href, download: this.download });
    });

    const user = await shorten();
    await user.click(screen.getByRole('button', { name: 'Show QR Code' }));
    await user.click(screen.getByRole('button', { name: 'Download PNG' }));

    expect(saved).toEqual([{ href: 'data:image/png;base64,QR', download: 'qr-abc123.png' }]);
  });
});

describe('home page shortener', () => {
  it('cannot be slid sideways on a phone: decoration wider than the screen is clipped, not scrollable', () => {
    render(<Hero />);

    // overflow-hidden still makes a scroll container: focusing the address field on a
    // 390px screen slid the whole section 55px to the left. overflow-clip makes none.
    const section = screen.getByPlaceholderText(/paste your long url/i).closest('section');
    expect(section).toHaveClass('overflow-clip');
    expect(section).not.toHaveClass('overflow-hidden');
  });

  it('labels its fields and announces errors', async () => {
    jest.spyOn(api, 'post').mockRejectedValue({ message: 'That slug is taken' });
    const user = userEvent.setup();
    render(<Hero />);

    await user.type(screen.getByRole('textbox', { name: 'Long URL' }), 'example.com');
    await user.click(screen.getByText('Advanced Options'));
    await user.type(screen.getByRole('textbox', { name: 'Custom slug (optional)' }), 'mine');
    await user.click(screen.getByRole('button', { name: /shorten url/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('That slug is taken');
    expect(api.post).toHaveBeenCalledWith('/links/public/shorten', {
      originalUrl: 'https://example.com',
      customSlug: 'mine',
    });
  });

  it('says what the Free plan includes instead of usage figures', () => {
    render(<Hero />);

    const facts = screen.getByRole('list', { name: 'The Free plan includes' });
    expect(facts).toHaveTextContent(`${PLANS.FREE.features.maxLinks}Active links`);
    expect(facts).toHaveTextContent('1,000Tracked clicks per month');
    expect(facts).toHaveTextContent('30 daysAnalytics history');
    expect(document.body).not.toHaveTextContent(/happy users|links created|clicks tracked\b/i);
    expect(document.body).not.toHaveTextContent(/enterprise security/i);
  });
});
