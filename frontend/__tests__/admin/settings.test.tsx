/**
 * The settings of the admin console: the four the server acts on, each with a
 * control that fits it, and the rows an earlier version stored, which the
 * server ignores.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { ConfigSection } from '@/components/admin/ConfigSection';
import { api } from '@/lib/axios';
import { useSiteSettingsStore } from '@/stores/site-settings-store';
import type { SettingEntry } from '@/types/admin';
import { visit } from './helpers/navigation';
import { ok, renderPage, signIn } from './helpers/render';

jest.mock('next/navigation', () => jest.requireActual('./helpers/navigation'));
jest.mock('@/lib/axios', () => {
  const api = { get: jest.fn(), put: jest.fn(), delete: jest.fn() };
  return { __esModule: true, api, default: api };
});

const mocks = api as unknown as Record<'get' | 'put' | 'delete', jest.Mock>;

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

/** The settings as the server lists them when nothing has been changed */
const DEFAULTS: SettingEntry[] = [
  {
    key: 'announcement',
    value: '',
    type: 'string',
    category: 'general',
    description:
      'A message for everyone who opens the site, in plain text of up to 500 characters. Leave it empty to show none.',
    applied: true,
    defaultValue: '',
    isDefault: true,
  },
  {
    key: 'max_webhooks_per_user',
    value: 10,
    type: 'number',
    category: 'limits',
    description:
      'How many webhooks one account may have, from 0 to 100. Webhooks that exist already are kept when the number is lowered.',
    applied: true,
    defaultValue: 10,
    isDefault: true,
  },
  {
    key: 'registration_enabled',
    value: true,
    type: 'boolean',
    category: 'security',
    description:
      'While off, nobody can create an account, by email or through Google or GitHub. Existing accounts sign in as before.',
    applied: true,
    defaultValue: true,
    isDefault: true,
  },
  {
    key: 'maintenance_mode',
    value: false,
    type: 'boolean',
    category: 'system',
    description:
      'While on, the API answers 503 to everything except signing in, the admin console, health checks and payment notifications. Short links keep redirecting.',
    applied: true,
    defaultValue: false,
    isDefault: true,
  },
];

/** A row from before the server had settings of its own */
const LEGACY: SettingEntry = {
  _id: '9',
  key: 'max_links',
  value: 5,
  type: 'number',
  category: 'limits',
  description: 'Links per user',
  applied: false,
  updatedAt: '2026-01-01T00:00:00.000Z',
};

/** The settings with some of them stored: `changed` by key */
const settings = (changed: Record<string, Partial<SettingEntry>> = {}, extra: SettingEntry[] = []) => [
  ...DEFAULTS.map((entry) =>
    entry.key in changed
      ? { ...entry, _id: `id-${entry.key}`, isDefault: false, updatedAt: '2026-12-20T10:00:00.000Z', ...changed[entry.key] }
      : entry
  ),
  ...extra,
];

function open(configs: SettingEntry[] = settings()) {
  mocks.get.mockResolvedValue(ok({ configs }));
  renderPage(<ConfigSection />);
}

const setting = async (name: string) => within(await screen.findByRole('group', { name }));
const saved = (entry: Partial<SettingEntry>) => ok({ config: entry });

beforeEach(() => {
  Object.values(mocks).forEach((mock) => mock.mockReset());
  useSiteSettingsStore.setState({ refreshRequests: 0 });
  signIn('admin');
  visit('/admin/settings');
});

describe('the settings the server applies', () => {
  it('are shown with what they do, their value and their default', async () => {
    open(settings({ announcement: { value: 'Back at 3 pm.' } }));

    const maintenance = await setting('Maintenance mode');
    expect(maintenance.getByRole('switch', { name: 'Maintenance mode' })).not.toBeChecked();
    expect(maintenance.getByText(/the API answers 503 to everything except signing in/)).toBeInTheDocument();
    expect(maintenance.getByText('Default: off')).toBeInTheDocument();

    const registration = await setting('Registration');
    expect(registration.getByRole('switch', { name: 'Registration' })).toBeChecked();
    expect(registration.getByText('Default: on')).toBeInTheDocument();

    const announcement = await setting('Announcement');
    expect(announcement.getByRole('textbox', { name: 'Announcement' })).toHaveValue('Back at 3 pm.');
    expect(announcement.getByText('Default: none')).toBeInTheDocument();

    const webhooks = await setting('Webhooks per account');
    expect(webhooks.getByRole('spinbutton', { name: 'Webhooks per account' })).toHaveValue(10);
    expect(webhooks.getByText('Default: 10')).toBeInTheDocument();

    expect(mocks.get.mock.lastCall?.[0]).toBe('/admin/config');
  });

  it('are said to take effect at once, and no longer to have no effect', async () => {
    open();

    await setting('Maintenance mode');
    expect(screen.getByText(/takes effect at once/)).toHaveTextContent('within 10 seconds');
    expect(screen.queryByText(/does not use them yet|has no effect/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add setting' })).not.toBeInTheDocument();
  });
});

describe('maintenance mode', () => {
  it('is switched on only after a confirmation that says what it does', async () => {
    mocks.put.mockResolvedValue(saved({ ...DEFAULTS[3], value: true, isDefault: false }));
    open();

    await userEvent.click((await setting('Maintenance mode')).getByRole('switch'));

    const dialog = within(screen.getByRole('alertdialog', { name: 'Switch maintenance mode on?' }));
    expect(mocks.put).not.toHaveBeenCalled();
    expect(dialog.getByText(/sees a maintenance page/)).toBeInTheDocument();
    expect(dialog.getByText(/Short links keep redirecting/)).toBeInTheDocument();
    expect(dialog.getByText(/admin console keeps working/)).toBeInTheDocument();

    await userEvent.click(dialog.getByRole('button', { name: 'Switch maintenance mode on' }));

    expect(mocks.put).toHaveBeenCalledWith('/admin/config/maintenance_mode', { value: true });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    // The console's own maintenance notice follows without a reload
    expect(useSiteSettingsStore.getState().refreshRequests).toBe(1);
  });

  it('stays off when the confirmation is cancelled', async () => {
    open();

    await userEvent.click((await setting('Maintenance mode')).getByRole('switch'));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(mocks.put).not.toHaveBeenCalled();
    expect((await setting('Maintenance mode')).getByRole('switch')).not.toBeChecked();
  });

  it('is switched off without a question', async () => {
    mocks.put.mockResolvedValue(saved({ ...DEFAULTS[3], value: false, isDefault: false }));
    open(settings({ maintenance_mode: { value: true } }));

    const maintenance = await setting('Maintenance mode');
    expect(maintenance.getByRole('switch')).toBeChecked();
    await userEvent.click(maintenance.getByRole('switch'));

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(mocks.put).toHaveBeenCalledWith('/admin/config/maintenance_mode', { value: false });
  });
});

describe('changing a setting', () => {
  it('closes registration with its switch', async () => {
    mocks.put.mockResolvedValue(saved({ ...DEFAULTS[2], value: false, isDefault: false }));
    open();

    await userEvent.click((await setting('Registration')).getByRole('switch'));

    expect(mocks.put).toHaveBeenCalledWith('/admin/config/registration_enabled', { value: false });
  });

  it('saves the announcement when asked to, and holds it to 500 characters', async () => {
    mocks.put.mockResolvedValue(saved({ ...DEFAULTS[0], value: 'Back at 3 pm.', isDefault: false }));
    open();

    const announcement = await setting('Announcement');
    const text = announcement.getByRole('textbox', { name: 'Announcement' });
    const save = announcement.getByRole('button', { name: 'Save announcement' });
    expect(text).toHaveAttribute('maxlength', '500');
    expect(save).toBeDisabled();

    await userEvent.type(text, 'Back at 3 pm.');
    expect(announcement.getByText('13/500 characters')).toBeInTheDocument();
    expect(mocks.put).not.toHaveBeenCalled();
    await userEvent.click(save);

    expect(mocks.put).toHaveBeenCalledWith('/admin/config/announcement', { value: 'Back at 3 pm.' });
  });

  it('accepts a whole number of webhooks from 0 to 100 only', async () => {
    mocks.put.mockResolvedValue(saved({ ...DEFAULTS[1], value: 25, isDefault: false }));
    open();

    const webhooks = await setting('Webhooks per account');
    const number = webhooks.getByRole('spinbutton', { name: 'Webhooks per account' });
    const save = webhooks.getByRole('button', { name: 'Save webhooks per account' });
    expect(save).toBeDisabled();

    for (const invalid of ['101', '-1', '2.5', '']) {
      await userEvent.clear(number);
      if (invalid) await userEvent.type(number, invalid);
      expect(save).toBeDisabled();
    }
    expect(webhooks.getByText('Enter a whole number from 0 to 100.')).toBeInTheDocument();

    await userEvent.clear(number);
    await userEvent.type(number, '25');
    await userEvent.click(save);

    expect(mocks.put).toHaveBeenCalledWith('/admin/config/max_webhooks_per_user', { value: 25 });
  });

  it.each([
    ['INVALID_SETTING_VALUE', 'announcement cannot be longer than 500 characters'],
    ['UNKNOWN_SETTING', 'The server has no setting "announcement". The settings are: maintenance_mode.'],
  ])('shows the reason when the server refuses it (%s)', async (code, message) => {
    mocks.put.mockRejectedValue({ status: 400, code, message });
    open();

    const announcement = await setting('Announcement');
    await userEvent.type(announcement.getByRole('textbox'), 'x');
    await userEvent.click(announcement.getByRole('button', { name: 'Save announcement' }));

    expect(await announcement.findByRole('alert')).toHaveTextContent(message);
    // What was typed is still there to correct
    expect(announcement.getByRole('textbox')).toHaveValue('x');
  });

  it('explains a missing permission', async () => {
    mocks.put.mockRejectedValue({
      status: 403,
      message: 'Access denied. Required permission: config:update',
    });
    open();

    const registration = await setting('Registration');
    await userEvent.click(registration.getByRole('switch'));

    expect(await registration.findByRole('alert')).toHaveTextContent('config:update');
    expect(registration.getByRole('switch')).toBeChecked();
  });
});

describe('going back to the default', () => {
  it('is offered for a stored value only, and removes it after a confirmation', async () => {
    mocks.delete.mockResolvedValue(saved(DEFAULTS[0]!));
    open(settings({ announcement: { value: 'Back at 3 pm.' } }));

    await setting('Announcement');
    expect(screen.getAllByRole('button', { name: /^Reset .* to its default$/ })).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: 'Reset Announcement to its default' }));
    const dialog = within(screen.getByRole('alertdialog', { name: 'Reset Announcement to its default?' }));
    expect(dialog.getByText(/default applies: none/)).toBeInTheDocument();
    expect(mocks.delete).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole('button', { name: 'Reset to default' }));

    expect(mocks.delete).toHaveBeenCalledWith('/admin/config/announcement');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(useSiteSettingsStore.getState().refreshRequests).toBe(1);
  });

  it('says what the default of a switch means before it is applied', async () => {
    open(settings({ registration_enabled: { value: false } }));

    await userEvent.click(await screen.findByRole('button', { name: 'Reset Registration to its default' }));

    expect(screen.getByRole('alertdialog')).toHaveTextContent('default applies: on');
  });

  it('is offered when the stored value cannot be used', async () => {
    open(
      settings({
        max_webhooks_per_user: { value: 10, isDefault: true, storedValueIgnored: true },
      })
    );

    const webhooks = await setting('Webhooks per account');
    expect(webhooks.getByText(/stored value .* cannot be used/)).toBeInTheDocument();
    expect(
      webhooks.getByRole('button', { name: 'Reset Webhooks per account to its default' })
    ).toBeInTheDocument();
  });

  it('copes with a setting that had nothing stored after all', async () => {
    mocks.delete.mockRejectedValue({
      status: 404,
      code: 'CONFIG_NOT_FOUND',
      message: 'Nothing is stored for this setting',
    });
    open(settings({ announcement: { value: 'Back at 3 pm.' } }));

    await userEvent.click(await screen.findByRole('button', { name: 'Reset Announcement to its default' }));
    await userEvent.click(screen.getByRole('button', { name: 'Reset to default' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This setting is at its default already.'
    );
  });
});

describe('rows from an earlier version', () => {
  it('are listed apart, with a note that the server ignores them', async () => {
    open(settings({}, [LEGACY, { ...LEGACY, _id: '8', key: 'smtp_password', value: 'hunter2', type: 'string' }]));

    const legacy = within(await screen.findByRole('region', { name: 'Stored values the server ignores' }));
    expect(legacy.getByText(/The server reads none of them/)).toBeInTheDocument();
    expect(legacy.getByText('max_links')).toBeInTheDocument();
    expect(legacy.getByText('5')).toBeInTheDocument();
    expect(legacy.queryByText('hunter2')).not.toBeInTheDocument();
    // They are not settings: no control changes them
    expect(legacy.queryByRole('switch')).not.toBeInTheDocument();
    expect(legacy.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('can be deleted', async () => {
    mocks.delete.mockResolvedValue(ok({ config: null }));
    open(settings({}, [LEGACY]));

    await userEvent.click(await screen.findByRole('button', { name: 'Delete max_links' }));
    const dialog = within(screen.getByRole('alertdialog', { name: 'Delete this stored value?' }));
    expect(dialog.getByText(/changes nothing about how the service behaves/)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole('button', { name: 'Delete stored value' }));

    expect(mocks.delete).toHaveBeenCalledWith('/admin/config/max_links');
  });

  it('are not mentioned when there are none', async () => {
    open();

    await setting('Maintenance mode');
    expect(screen.queryByRole('region', { name: 'Stored values the server ignores' })).not.toBeInTheDocument();
  });
});
