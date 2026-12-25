import mongoose from 'mongoose';
import {
  createShareController,
  getSharesForLinkController,
  revokeShareController,
  updateShareController,
} from '../../../../src/controllers/share.controller';
import {
  getFolderController,
  updateFolderController,
  deleteFolderController,
  getFolderLinksController,
  moveLinksToFolderController,
} from '../../../../src/controllers/folder.controller';
import {
  createWebhookController,
  updateWebhookController,
  getWebhookDeliveriesController,
} from '../../../../src/controllers/webhook.controller';
import Link from '../../../../src/models/link.model';
import Folder from '../../../../src/models/folder.model';
import { WebhookDelivery } from '../../../../src/models/webhook.model';
import { webhookService } from '../../../../src/services/webhook.service';
import { run } from '../helpers';

const owner = new mongoose.Types.ObjectId();
const user = { id: String(owner), email: 'o@example.com', role: 'user' };

const createLink = async (): Promise<string> => {
  await Link.deleteMany({});
  const link = await Link.create({
    slug: 'share-me',
    originalUrl: 'https://example.com',
    shortUrl: 'https://short.test/share-me',
    userId: owner,
  });
  return String(link._id);
};

describe('share controller input validation (bug 8)', () => {
  it.each([[123], [{ $ne: null }], [['a@b.co']], [true]])(
    'rejects sharedWithEmail %j with 400',
    async (sharedWithEmail) => {
      const linkId = await createLink();
      const { error } = await run(createShareController, { user, body: { linkId, sharedWithEmail } });
      expect(error.statusCode).toBe(400);
    }
  );

  it.each([['nope'], [{ $ne: null }], [undefined]])('rejects linkId %j with 400', async (linkId) => {
    await createLink();
    const { error } = await run(createShareController, { user, body: { linkId } });
    expect(error.statusCode).toBe(400);
  });

  it('still creates a share, with or without an email', async () => {
    const linkId = await createLink();
    const named = await run(createShareController, {
      user,
      body: { linkId, sharedWithEmail: 'Friend@Example.com' },
    });
    expect(named.sent.statusCode).toBe(201);
    expect(named.sent.body.data.share.sharedWithEmail).toBe('friend@example.com');
    const anonymous = await run(createShareController, { user, body: { linkId, sharedWithEmail: '' } });
    expect(anonymous.sent.statusCode).toBe(201);
  });

  it.each([
    ['getSharesForLink', getSharesForLinkController, 'linkId'],
    ['revokeShare', revokeShareController, 'id'],
    ['updateShare', updateShareController, 'id'],
  ])('%s rejects a malformed id with 400', async (_name, handler, param) => {
    const { error } = await run(handler, { user, params: { [param]: 'not-an-id' } });
    expect(error.statusCode).toBe(400);
  });
});

describe('folder controller id validation (bug 11)', () => {
  const handlers: Array<[string, typeof getFolderController]> = [
    ['getFolder', getFolderController],
    ['updateFolder', updateFolderController],
    ['deleteFolder', deleteFolderController],
    ['getFolderLinks', getFolderLinksController],
    ['moveLinksToFolder', moveLinksToFolderController],
  ];

  it.each(handlers)('%s rejects a malformed id with 400', async (_name, handler) => {
    const { error } = await run(handler, { user, params: { id: 'not-an-id' }, body: { linkIds: [] } });
    expect(error.statusCode).toBe(400);
  });

  it.each(handlers)('%s answers 404 for an unknown folder', async (_name, handler) => {
    const { error } = await run(handler, {
      user,
      params: { id: String(new mongoose.Types.ObjectId()) },
      body: { linkIds: [] },
    });
    expect(error.statusCode).toBe(404);
  });

  it.each(['null', 'uncategorized'])('moveLinksToFolder still accepts "%s"', async (id) => {
    const linkId = await createLink();
    const folder = await Folder.create({ name: `f-${id}`, userId: owner });
    await Link.updateOne({ _id: linkId }, { folderId: folder._id });
    const { sent } = await run(moveLinksToFolderController, {
      user,
      params: { id },
      body: { linkIds: [linkId] },
    });
    expect(sent.statusCode).toBe(200);
    expect((await Link.findById(linkId))?.folderId).toBeNull();
  });
});

describe('webhook controller input validation (bug 9)', () => {
  const id = String(new mongoose.Types.ObjectId());

  it.each([['link.created'], [{ a: 1 }], [5]])(
    'update rejects events %j with 400',
    async (events) => {
      const update = jest.spyOn(webhookService, 'updateWebhook').mockResolvedValue({} as any);
      const { error } = await run(updateWebhookController, { user, params: { id }, body: { events } });
      expect(error.statusCode).toBe(400);
      expect(update).not.toHaveBeenCalled();
    }
  );

  it('update still accepts valid or omitted events', async () => {
    jest.spyOn(webhookService, 'updateWebhook').mockResolvedValue({} as any);
    for (const body of [{ events: ['link.created'] }, { name: 'n' }]) {
      expect((await run(updateWebhookController, { user, params: { id }, body })).sent.statusCode).toBe(200);
    }
  });

  it('create rejects non-array events with 400', async () => {
    const { error } = await run(createWebhookController, { user, body: { events: 'link.created' } });
    expect(error.statusCode).toBe(400);
  });

  it.each([
    [undefined, 50],
    ['10', 10],
    ['100', 100],
    ['1000000', 100],
    ['abc', 50],
    ['0', 50],
    ['-5', 50],
    [['7', '9'], 7],
  ])('deliveries limit %j becomes %i', async (limit, expected) => {
    jest.spyOn(webhookService, 'getWebhook').mockResolvedValue({} as any);
    const limitSpy = jest.fn().mockResolvedValue([]);
    jest
      .spyOn(WebhookDelivery, 'find')
      .mockReturnValue({ sort: () => ({ limit: limitSpy }) } as any);

    const { sent } = await run(getWebhookDeliveriesController, { user, params: { id }, query: { limit } });

    expect(sent.statusCode).toBe(200);
    expect(limitSpy).toHaveBeenCalledWith(expected);
  });
});
