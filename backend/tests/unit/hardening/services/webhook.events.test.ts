import mongoose from 'mongoose';
import * as controllers from '../../../../src/controllers/webhook.controller';
import { linkService } from '../../../../src/services/link.service';
import { webhookService } from '../../../../src/services/webhook.service';
import { Webhook, WebhookDelivery } from '../../../../src/models/webhook.model';
import Link from '../../../../src/models/link.model';
import User from '../../../../src/models/user.model';
import { logger } from '../../../../src/utils/logger';
import { seedProUser } from '../../../helpers/db.helper';
import { run } from '../helpers';

const EMAIL = 'hardening-webhooks@example.com';
const PASSWORD = 'CorrectHorse1';
let userId: string;

beforeEach(async () => {
  await Promise.all([
    Link.deleteMany({}),
    Webhook.deleteMany({}),
    WebhookDelivery.deleteMany({}),
    User.deleteMany({ email: EMAIL }),
  ]);
  userId = String((await seedProUser({ email: EMAIL }))._id);
  jest.spyOn(linkService, 'extractMetadata').mockResolvedValue({});
});

describe('the signing secret is shown once (item M)', () => {
  it('create returns it; list, get, update and deliveries never do', async () => {
    const user = { id: userId, email: EMAIL, role: 'user' };
    const stub = await Webhook.create({
      userId,
      name: 'hook',
      url: 'https://example.com/hook',
      events: ['link.created'],
      headers: { 'X-Custom': 'yes' },
    });
    jest.spyOn(webhookService, 'createWebhook').mockResolvedValue(stub); // avoids a DNS lookup
    await WebhookDelivery.create({ webhookId: stub._id, event: 'link.created', payload: {}, success: true });
    const params = { id: String(stub._id) };

    const created = await run(controllers.createWebhookController, {
      user,
      body: { name: 'hook', url: 'https://example.com/hook', events: ['link.created'] },
    });
    expect(created.sent.statusCode).toBe(201);
    expect(JSON.parse(JSON.stringify(created.sent.body)).data.webhook.secret).toBe(stub.secret);

    for (const [handler, extra] of [
      [controllers.getWebhooksController, {}],
      [controllers.getWebhookController, { params }],
      [controllers.updateWebhookController, { params, body: { name: 'renamed' } }],
      [controllers.getWebhookDeliveriesController, { params }],
    ] as const) {
      const { sent } = await run(handler, { user, ...extra });
      const json = JSON.stringify(sent.body);
      expect(sent.statusCode).toBe(200);
      expect(json).not.toContain(stub.secret);
      expect(json).not.toContain('"secret"');
    }

    const { sent } = await run(controllers.getWebhookController, { user, params });
    expect(JSON.parse(JSON.stringify(sent.body)).data.webhook).toMatchObject({
      name: 'renamed',
      headers: { 'X-Custom': 'yes' },
    });
  });
});

describe('link lifecycle events (item N)', () => {
  let trigger: jest.SpyInstance;

  beforeEach(() => {
    trigger = jest.spyOn(webhookService, 'triggerWebhooks').mockResolvedValue(undefined);
  });

  const create = async (originalUrl = 'https://example.com/a') =>
    (await linkService.shortenUrl(userId, { originalUrl, password: PASSWORD, title: 'T' })).link;

  /** Exactly one event since the last check, for the owner, with a harmless payload. */
  const expectEvent = (event: string, linkId: unknown) => {
    expect(trigger).toHaveBeenCalledTimes(1);
    const [owner, name, payload] = trigger.mock.calls[0];
    expect([owner, name]).toEqual([userId, event]);
    expect(payload.link).toMatchObject({ id: String(linkId), originalUrl: 'https://example.com/a' });
    expect(JSON.stringify(payload)).not.toMatch(/\$2[aby]\$|password|moderation/i);
    trigger.mockClear();
    return payload;
  };

  it('created, updated and deleted each fire once', async () => {
    const link = await create();
    expectEvent('link.created', link._id);

    await linkService.updateLink(String(link._id), userId, { title: 'New' });
    expect(expectEvent('link.updated', link._id).link.title).toBe('New');

    await linkService.deleteLink(String(link._id), userId);
    expect(expectEvent('link.deleted', link._id)).toMatchObject({ permanent: false });

    await linkService.deleteLink(String(link._id), userId, true);
    expect(expectEvent('link.deleted', link._id)).toMatchObject({ permanent: true });
  });

  it.each([false, true])('bulk delete fires once per deleted link (hard: %s)', async (hard) => {
    const ids = [
      String((await create('https://example.com/a'))._id),
      String((await create('https://example.com/b'))._id),
    ];
    trigger.mockClear();
    await linkService.bulkDeleteLinks(ids, userId, hard);
    expect(trigger.mock.calls.map(([, event, payload]) => [event, payload.link.id, payload.permanent])).toEqual(
      expect.arrayContaining(ids.map((id) => ['link.deleted', id, hard]))
    );
    expect(trigger).toHaveBeenCalledTimes(2);
  });

  it('nothing fires for anonymous links, duplicates, toggles, no-op deletes or failures', async () => {
    await linkService.shortenUrl(null, { originalUrl: 'https://example.com/anonymous' });
    expect(trigger).not.toHaveBeenCalled();

    const link = await create();
    trigger.mockClear();
    await create(); // same URL: returns the existing link
    await linkService.toggleLinkStatus(String(link._id), userId);
    await linkService.deleteLink(String(link._id), userId); // already inactive
    await expect(
      linkService.updateLink(String(link._id), String(new mongoose.Types.ObjectId()), { title: 'x' })
    ).rejects.toMatchObject({ statusCode: 403 });
    jest.spyOn(Link.prototype, 'save').mockRejectedValue(new Error('write failed'));
    await expect(linkService.updateLink(String(link._id), userId, { title: 'x' })).rejects.toThrow();
    expect(trigger).not.toHaveBeenCalled();
  });

  it.each([
    ['rejects', () => Promise.reject(new Error('webhooks are down'))],
    [
      'throws',
      () => {
        throw new Error('webhooks are down');
      },
    ],
  ])('a trigger that %s does not affect the request and is logged once', async (_name, fail) => {
    trigger.mockImplementation(fail);
    (logger.error as jest.Mock).mockClear();
    await expect(create()).resolves.toMatchObject({ title: 'T' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('does not wait for the delivery', async () => {
    trigger.mockReturnValue(new Promise(() => undefined));
    await expect(create()).resolves.toMatchObject({ title: 'T' });
  });
});
