import mongoose from 'mongoose';
import * as webhooks from '../../../../src/controllers/webhook.controller';
import * as folders from '../../../../src/controllers/folder.controller';
import * as domains from '../../../../src/controllers/domain.controller';
import * as links from '../../../../src/controllers/link.controller';
import * as shares from '../../../../src/controllers/share.controller';
import { linkService } from '../../../../src/services/link.service';
import Folder from '../../../../src/models/folder.model';
import Link from '../../../../src/models/link.model';
import { errorHandler } from '../../../../src/middleware/errorMiddleware';
import { createReq, createRes, run } from '../helpers';

const owner = new mongoose.Types.ObjectId();
const user = { id: String(owner), email: 'o@example.com', role: 'user' };
const expect400 = async (promise: ReturnType<typeof run>) =>
  expect((await promise).error?.statusCode).toBe(400);

let folderId: string;
beforeEach(async () => {
  await Folder.deleteMany({});
  await Link.deleteMany({});
  folderId = String((await Folder.create({ name: 'f', userId: owner }))._id);
});

describe('malformed input is a 400 (item F)', () => {
  it.each([
    ['get', webhooks.getWebhookController],
    ['update', webhooks.updateWebhookController],
    ['delete', webhooks.deleteWebhookController],
    ['test', webhooks.testWebhookController],
    ['deliveries', webhooks.getWebhookDeliveriesController],
  ])('webhook %s: id', (_name, handler) =>
    expect400(run(handler, { user, params: { id: 'nope' } }))
  );

  it.each([['nope'], [{ $ne: null }], [['a']], [5]])('folder parentId %j', async (parentId) => {
    await expect400(run(folders.createFolderController, { user, body: { name: 'n', parentId } }));
    await expect400(
      run(folders.updateFolderController, { user, params: { id: folderId }, body: { parentId } })
    );
  });

  it('folder parentId null still means the root', async () => {
    const body = { name: 'n', parentId: null };
    expect((await run(folders.createFolderController, { user, body })).sent.statusCode).toBe(201);
  });

  it.each([[{ $gt: '' }], [{ $foo: 1 }], [5]])('folder name %j', async (name) => {
    await expect400(run(folders.createFolderController, { user, body: { name } }));
    await expect400(
      run(folders.updateFolderController, { user, params: { id: folderId }, body: { name } })
    );
  });

  it.each([['nope'], [['a', 'b']]])('folder moveLinksTo %j', async (moveLinksTo) => {
    await expect400(
      run(folders.deleteFolderController, { user, params: { id: folderId }, query: { moveLinksTo } })
    );
    expect(await Folder.countDocuments({ _id: folderId })).toBe(1);
  });

  it.each([[undefined], ['nope'], [{ $ne: null }], [['nope']], [[{ $ne: null }]]])(
    'folder linkIds %j',
    (linkIds) =>
      expect400(
        run(folders.moveLinksToFolderController, { user, params: { id: folderId }, body: { linkIds } })
      )
  );

  it.each([
    [{ page: 'abc' }],
    [{ page: '0' }],
    [{ limit: 'abc' }],
    [{ limit: '-1' }],
    [{ sort: ['a', 'b'] }],
    [{ sort: '$where' }],
    [{ sort: 'a.' }],
  ])('folder links %j', (query) =>
    expect400(run(folders.getFolderLinksController, { user, params: { id: folderId }, query }))
  );

  it('folder links: valid paging still works and is capped', async () => {
    const { sent } = await run(folders.getFolderLinksController, {
      user,
      params: { id: folderId },
      query: { page: '1', limit: '5000', sort: '-clicks title' },
    });
    expect(sent.statusCode).toBe(200);
    expect(sent.body.data.pagination.limit).toBe(100);
  });

  it.each([
    [{ order: ['asc', 'desc'] }],
    [{ sortBy: ['a', 'b'] }],
    [{ sortBy: '$where' }],
  ])('link and domain lists %j', async (query) => {
    await expect400(run(links.getLinksController, { user, query }));
    await expect400(run(domains.getDomainsController, { user, query }));
  });

  it('lists still accept valid sorting', async () => {
    const query = { sortBy: 'clicks', order: 'ASC' };
    expect((await run(links.getLinksController, { user, query })).sent.statusCode).toBe(200);
    expect((await run(domains.getDomainsController, { user, query })).sent.statusCode).toBe(200);
  });

  it('domain name that is not a string, and an out-of-range number of days', async () => {
    await expect400(run(domains.addDomainController, { user, body: { domain: { a: 1 } } }));
    await expect400(
      run(domains.getExpiringDomainsController, { user, query: { days: '99999999999999' } })
    );
  });

  it('a request without a body (undefined in Express 5)', async () => {
    const request = { user, params: { id: folderId }, body: undefined };
    for (const handler of [
      shares.createShareController,
      webhooks.createWebhookController,
      folders.createFolderController,
      folders.moveLinksToFolderController,
      domains.addDomainController,
      domains.transferDomainController,
      links.shortenUrlPublicController,
      links.bulkDeleteController,
      links.getUrlPreviewController,
    ]) {
      // Mongoose validation errors only get their status from the global error handler
      const { error } = await run(handler, request);
      const { res, sent } = createRes();
      errorHandler(error, createReq({ originalUrl: '/api', url: '/api' } as any), res, () => undefined);
      expect(sent.statusCode).toBe(400);
    }
  });

  it('search text is matched literally, not run as a regular expression', async () => {
    const base = { originalUrl: 'https://example.com', shortUrl: 'https://short.test/x', userId: owner };
    await Link.create({ ...base, slug: 'paren', title: 'a (b' });
    await Link.create({ ...base, slug: 'other', title: 'plain' });
    const titles = async (search: string) =>
      (await linkService.getUserLinks(user.id, { search })).data.map((link) => link.title);
    expect(await titles('(b')).toEqual(['a (b']);
    expect(await titles('.*')).toEqual([]);
    expect((await linkService.getUserLinksCursor(user.id, { search: '(b' })).data).toHaveLength(1);
  });
});
