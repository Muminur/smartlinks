import Link from '../../../../src/models/link.model';
import User from '../../../../src/models/user.model';
import * as controllers from '../../../../src/controllers/link.controller';
import { getFolderLinksController } from '../../../../src/controllers/folder.controller';
import Folder from '../../../../src/models/folder.model';
import { linkService } from '../../../../src/services/link.service';
import { seedProUser } from '../../../helpers/db.helper';
import { run } from '../helpers';

const EMAIL = 'hardening-serialise@example.com';
let user: { id: string; email: string; role: string };

beforeEach(async () => {
  await Link.deleteMany({});
  await User.deleteMany({ email: EMAIL });
  user = { id: String((await seedProUser({ email: EMAIL }))._id), email: EMAIL, role: 'user' };
  jest.spyOn(linkService, 'extractMetadata').mockResolvedValue({});
});

const shorten = (body: Record<string, unknown>) =>
  run(controllers.shortenUrlController, { user, body: { originalUrl: 'https://example.com', ...body } });

/** What the client receives: res.json serialises with JSON.stringify. */
const received = (sent: { body: unknown }) => {
  const json = JSON.stringify(sent.body);
  expect(json).not.toMatch(/\$2[aby]\$/);
  expect(json).not.toContain('"password"');
  return JSON.parse(json).data;
};

describe('a link never serialises its password hash (item G)', () => {
  it.each([
    ['CorrectHorse1', true],
    [undefined, false],
  ])('every link endpoint (password: %s)', async (password, expected) => {
    const created = received((await shorten({ password })).sent).link;
    expect(created.isPasswordProtected).toBe(expected);
    const params = { id: created._id };

    const one = received((await run(controllers.getLinkByIdController, { user, params })).sent);
    const updated = received(
      (await run(controllers.updateLinkController, { user, params, body: { title: 't' } })).sent
    );
    const toggled = received((await run(controllers.toggleLinkStatusController, { user, params })).sent);
    await run(controllers.toggleLinkStatusController, { user, params });
    const list = received((await run(controllers.getLinksController, { user })).sent);
    const again = received((await shorten({})).sent); // duplicate URL returns the existing link

    for (const link of [one.link, updated.link, toggled.link, list.data[0], again.link]) {
      expect(link.isPasswordProtected).toBe(expected);
    }
    const cursor = await linkService.getUserLinksCursor(user.id);
    expect(received({ body: { data: cursor.data } })[0].isPasswordProtected).toBe(expected);

    const folder = await Folder.create({ name: `f-${created._id}`, userId: user.id });
    await Link.updateMany({}, { folderId: folder._id });
    const inFolder = await run(getFolderLinksController, { user, params: { id: String(folder._id) } });
    expect(received(inFolder.sent).links[0].isPasswordProtected).toBe(expected);
  });

  it('updating a protected link keeps its password working', async () => {
    const { link } = received((await shorten({ password: 'CorrectHorse1' })).sent);
    await linkService.updateLink(link._id, user.id, { title: 'new' });
    const stored = await Link.findById(link._id).select('+password');
    expect(await stored?.comparePassword('CorrectHorse1')).toBe(true);
  });

  it('toJSON and toObject strip the hash even when it was selected', async () => {
    await shorten({ password: 'CorrectHorse1' });
    const selected = await Link.findOne({}).select('+password');
    const plain = await Link.findOne({});
    for (const output of [selected?.toJSON(), selected?.toObject()] as any[]) {
      expect(output.password).toBeUndefined();
      expect(output.isPasswordProtected).toBe(true);
    }
    // Unknown is not reported as "not protected"
    expect((plain?.toJSON() as any).isPasswordProtected).toBeUndefined();
  });

  it('getLinkBySlug does not return the hash', async () => {
    const { link } = received((await shorten({ password: 'CorrectHorse1' })).sent);
    expect(received({ body: { data: await linkService.getLinkBySlug(link.slug) } }).isPasswordProtected).toBe(true);
  });
});
