/**
 * The certificate of a custom domain: the list says what the last check found,
 * and the check reports the certificate that answers, with the reasons why a
 * browser would not accept it for the domain.
 */
import { screen, waitFor, within } from '@testing-library/react';
import api from '@/lib/axios';
import { apiDomain, ok, openPage, refusal, serve, stubBrowser } from './domains-page';

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() };
  return { useRouter: () => router };
});

const ALL_HOLD = { withinDates: true, matchesHostname: true, trusted: true };

/** The answer for a certificate that is valid for the domain; `overrides` make it another one */
const found = (overrides: Record<string, unknown> = {}) => ({
  valid: true,
  checks: ALL_HOLD,
  issuer: "R11 (Let's Encrypt)",
  subject: 'go.example.com',
  names: ['go.example.com', 'www.go.example.com'],
  validFrom: '2026-12-01T12:00:00.000Z',
  expiresAt: '2027-03-01T12:00:00.000Z',
  expired: false,
  selfSigned: false,
  message: 'The certificate is valid for go.example.com until 2027-03-01.',
  ...overrides,
});

const NOT_LISTED =
  'The certificate does not list go.example.com (it is for short.example, www.short.example). Browsers show a warning until the server that answers for go.example.com uses a certificate that includes this name.';
const EXPIRED = 'The certificate expired on 2026-03-01 and has to be renewed.';
const SELF_SIGNED =
  'The certificate is self-signed, so browsers do not trust it. It has to come from a public certificate authority.';
const UNREACHABLE = 'Could not establish a secure connection to the domain';

beforeAll(stubBrowser);
beforeEach(() => jest.restoreAllMocks());

/** Runs the check from the row's menu and returns the dialog with its result */
async function check(ssl: { valid: boolean } & Record<string, unknown>) {
  const get = serve();
  const post = jest
    .spyOn(api, 'post')
    .mockResolvedValue(ok({ domain: 'go.example.com', sslEnabled: ssl.valid, ssl }));
  const user = openPage();

  await user.click(await screen.findByRole('button', { name: 'Actions for go.example.com' }));
  await user.click(screen.getByRole('menuitem', { name: /check certificate/i }));

  const dialog = await screen.findByRole('dialog', { name: 'Certificate of go.example.com' });
  await waitFor(() => expect(post).toHaveBeenCalledWith('/domains/d1/ssl/validate'));
  return { dialog, get };
}

/** The three facts of a check, as the dialog lists them */
const facts = (dialog: HTMLElement) =>
  within(within(dialog).getByRole('list', { name: 'What was checked' }))
    .getAllByRole('listitem')
    .map((item) => item.textContent);

describe('certificate column', () => {
  it.each([
    ['never checked', {}, 'Not confirmed', ''],
    [
      'valid at the last check',
      { sslEnabled: true, sslCertificate: { expiresAt: '2099-03-01T12:00:00.000Z' } },
      'Valid at last check',
      'until Mar 1, 2099',
    ],
    ['switched on without a date on record', { sslEnabled: true }, 'Valid at last check', ''],
    [
      'valid at a check before the certificate on record ran out',
      { sslEnabled: true, sslCertificate: { expiresAt: '2020-03-01T12:00:00.000Z' } },
      'Check again',
      'was valid until Mar 1, 2020',
    ],
    [
      'found expired',
      { sslEnabled: false, sslCertificate: { expiresAt: '2020-03-01T12:00:00.000Z' } },
      'Expired Mar 1, 2020',
      '',
    ],
    [
      'a certificate for other names answered',
      { sslEnabled: false, sslCertificate: { issuer: null, expiresAt: null } },
      'Not confirmed',
      '',
    ],
    [
      'nothing answered at the last check',
      { sslEnabled: false, sslCertificate: { expiresAt: '2099-03-01T12:00:00.000Z' } },
      'Not confirmed',
      '',
    ],
  ])('states the stored result as that of the last check: %s', async (_case, stored, label, detail) => {
    serve({ domains: [apiDomain(stored)] });
    openPage();

    const row = (await screen.findByText('go.example.com')).closest('tr')!;
    const cell = within(row).getByTestId('certificate-state');
    // Nothing but the label and, where there is one, the date that belongs to it
    expect(cell.textContent).toBe(`${label}${detail}`);
    expect(within(cell).getByText(label)).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Certificate' })).toBeInTheDocument();
  });

  it('counts the domains whose certificate was valid at the last check', async () => {
    serve({
      domains: [
        apiDomain({ sslEnabled: true, sslCertificate: { expiresAt: '2099-03-01T12:00:00.000Z' } }),
        apiDomain({ _id: 'd2', domain: 'two.example.com', sslEnabled: true, sslCertificate: { expiresAt: '2020-03-01T12:00:00.000Z' } }),
        apiDomain({ _id: 'd3', domain: 'three.example.com' }),
      ],
    });
    openPage();

    const label = await screen.findByText('Certificate valid at last check');
    expect(label.closest('[data-testid="certificate-count"]')).toHaveTextContent(/1$/);
  });
});

describe('certificate check', () => {
  it('confirms a certificate that is valid for the domain, with the three facts', async () => {
    const { dialog, get } = await check(found());

    const result = await within(dialog).findByRole('status');
    expect(result).toHaveTextContent('The certificate is valid for go.example.com until Mar 1, 2027.');
    expect(facts(dialog)).toEqual([
      'Within its dates: yes',
      'Lists go.example.com: yes',
      'From a trusted authority: yes',
    ]);
    expect(dialog).toHaveTextContent("R11 (Let's Encrypt)");
    expect(dialog).toHaveTextContent('go.example.com, www.go.example.com');
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    // The names come with the check: no second request
    expect(get.mock.calls.map(([url]) => url)).not.toContain('/domains/d1/ssl/info');
  });

  it('no longer says that trust is not tested', async () => {
    const { dialog } = await check(found());

    await within(dialog).findByRole('status');
    expect(dialog).not.toHaveTextContent(/does not test whether browsers trust/i);
  });

  it.each([
    [
      'for other names',
      { checks: { ...ALL_HOLD, matchesHostname: false }, names: ['short.example', 'www.short.example'], message: NOT_LISTED },
      ['Within its dates: yes', 'Lists go.example.com: no', 'From a trusted authority: yes'],
    ],
    [
      'expired',
      { checks: { ...ALL_HOLD, withinDates: false }, expired: true, expiresAt: '2026-03-01T12:00:00.000Z', message: EXPIRED },
      ['Within its dates: no', 'Lists go.example.com: yes', 'From a trusted authority: yes'],
    ],
    [
      'self-signed and expired',
      {
        checks: { withinDates: false, matchesHostname: true, trusted: false },
        expired: true,
        selfSigned: true,
        message: `${EXPIRED} ${SELF_SIGNED}`,
      },
      ['Within its dates: no', 'Lists go.example.com: yes', 'From a trusted authority: no'],
    ],
  ])('shows the server’s reasons for a certificate that is %s', async (_case, overrides, expected) => {
    const ssl = found({ valid: false, ...overrides });
    const { dialog } = await check(ssl);

    const warning = await within(dialog).findByRole('alert');
    expect(warning).toHaveTextContent(ssl.message as string);
    expect(facts(dialog)).toEqual(expected);
    expect(within(dialog).queryByRole('status')).not.toBeInTheDocument();
  });

  it('says what the domain list shows after the check', async () => {
    const valid = await check(found());
    expect(await within(valid.dialog).findByText(/Domains page/)).toHaveTextContent(
      'The Domains page shows this certificate as valid at the last check.'
    );
  });

  it('says that a failed check clears what the domain list showed', async () => {
    const { dialog } = await check(
      found({ valid: false, checks: { ...ALL_HOLD, matchesHostname: false }, message: NOT_LISTED })
    );

    expect(await within(dialog).findByText(/Domains page/)).toHaveTextContent(
      'The Domains page shows no valid certificate for this domain until a check finds one.'
    );
  });

  it('reports that nothing answered over HTTPS, without facts it does not have', async () => {
    const { dialog } = await check({ valid: false, error: UNREACHABLE, message: UNREACHABLE });

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(UNREACHABLE);
    expect(within(dialog).queryByRole('list', { name: 'What was checked' })).not.toBeInTheDocument();
  });

  it('shows why the check itself was refused', async () => {
    serve();
    jest
      .spyOn(api, 'post')
      .mockRejectedValue(refusal(429, 'DOMAIN_CHECK_LIMIT_EXCEEDED', 'Too many domain checks. Please wait before trying again.'));
    const user = openPage();

    await user.click(await screen.findByRole('button', { name: 'Actions for go.example.com' }));
    await user.click(screen.getByRole('menuitem', { name: /check certificate/i }));

    expect(await within(await screen.findByRole('dialog')).findByRole('alert')).toHaveTextContent(
      'Too many domain checks. Please wait before trying again.'
    );
  });

  it('says that certificates are not issued automatically', async () => {
    const { dialog } = await check(found());

    expect(dialog).toHaveTextContent(/not issued automatically/i);
    expect(within(dialog).getByRole('link', { name: /domain guide/i })).toHaveAttribute(
      'href',
      '/dashboard/domains/docs'
    );
  });
});
