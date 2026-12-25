import {
  accessShareController,
  getSharedWithMeController,
} from '../../../../src/controllers/share.controller';
import { authService } from '../../../../src/services/auth.service';
import Link from '../../../../src/models/link.model';
import LinkShare from '../../../../src/models/linkShare.model';
import User from '../../../../src/models/user.model';
import { seedUser } from '../../../helpers/db.helper';
import { run } from '../helpers';

const DESTINATION = 'https://secret.example.com/destination';
const PREFIX = 'share-access-';
let owner: string;
let friend: string;
let stranger: string;

const seed = async (name: string) =>
  String((await seedUser({ email: `${PREFIX}${name}@example.com`, emailVerified: true }))._id);

const createShare = async (
  share: Record<string, unknown> = {},
  link: Record<string, unknown> = {}
): Promise<string> => {
  const { _id } = await Link.create({
    slug: 'shared-link',
    originalUrl: DESTINATION,
    shortUrl: 'https://short.test/shared-link',
    title: 'Shared',
    userId: owner,
    ...link,
  });
  const token = LinkShare.generateShareToken();
  await LinkShare.create({ linkId: _id, ownerId: owner, shareToken: token, isPublic: true, ...share });
  return token;
};

/** The bearer token is the user id; only token verification is stubbed. */
const access = (token: string, as?: string) =>
  run(accessShareController, {
    params: { token },
    headers: as ? { authorization: `Bearer ${as}` } : {},
  });

const accessCount = async (token: string) =>
  (await LinkShare.findOne({ shareToken: token }))?.accessCount;

beforeEach(async () => {
  await Promise.all([
    Link.deleteMany({}),
    LinkShare.deleteMany({}),
    User.deleteMany({ email: new RegExp(`^${PREFIX}`) }),
  ]);
  owner = await seed('owner');
  friend = await seed('friend');
  stranger = await seed('stranger');
  jest.spyOn(authService, 'verifyAccessToken').mockImplementation((token) => ({ id: token }) as any);
});

describe('accessing a share (item E)', () => {
  it('a public share is open to anyone holding the token', async () => {
    const token = await createShare();
    const { sent } = await access(token);
    expect(sent.statusCode).toBe(200);
    expect(sent.body.data.link.originalUrl).toBe(DESTINATION);
    expect(sent.body.data.link.clicks).toBeUndefined();
    expect(await accessCount(token)).toBe(1);
  });

  it('an addressed share admits only the addressee and the owner', async () => {
    const byEmail = { isPublic: false, sharedWithEmail: `${PREFIX}friend@example.com` };
    const token = await createShare(byEmail);

    expect((await access(token)).error.statusCode).toBe(401);
    expect((await access(token, stranger)).error.statusCode).toBe(403);
    expect(await accessCount(token)).toBe(0);
    expect((await access(token, friend)).sent.body.data.link.originalUrl).toBe(DESTINATION);
    expect((await access(token, owner)).sent.statusCode).toBe(200);
  });

  it('an addressed share admits the addressee by user id', async () => {
    const token = await createShare({ isPublic: false, sharedWithUserId: friend });
    expect((await access(token, friend)).sent.statusCode).toBe(200);
    expect((await access(token, stranger)).error.statusCode).toBe(403);
  });

  it('a share that is neither public nor addressed admits only the owner', async () => {
    const token = await createShare({ isPublic: false });
    expect((await access(token)).error.statusCode).toBe(401);
    expect((await access(token, stranger)).error.statusCode).toBe(403);
    expect((await access(token, owner)).sent.statusCode).toBe(200);
  });

  it.each([
    ['flagged', { moderation: { isFlagged: true } }],
    ['inactive', { isActive: false }],
    ['expired', { expiresAt: new Date(Date.now() - 60000) }],
    ['over its click limit', { maxClicks: 1, clicks: 1 }],
  ])('refuses a link that is %s', async (_name, link) => {
    const token = await createShare({}, link);
    const { sent, error } = await access(token);
    expect(error.statusCode).toBe(410);
    expect(sent.responses).toBe(0);
    expect(await accessCount(token)).toBe(0);
  });

  it('hides the destination of a password-protected link', async () => {
    const { sent } = await access(await createShare({}, { password: 'CorrectHorse1' }));
    expect(sent.statusCode).toBe(200);
    expect(sent.body.data.link.requiresPassword).toBe(true);
    expect(sent.body.data.link.shortUrl).toBe('https://short.test/shared-link');
    expect(JSON.stringify(sent.body)).not.toMatch(/secret\.example\.com|\$2[aby]\$/);
  });

  it('refuses expired and revoked shares', async () => {
    const expired = await createShare({ expiresAt: new Date(Date.now() - 60000) });
    expect((await access(expired)).error.statusCode).toBe(401);
    await LinkShare.updateMany({}, { expiresAt: null, isRevoked: true });
    expect((await access(expired)).error.statusCode).toBe(404);
  });
});

describe('listing shares received (item E)', () => {
  const list = () =>
    run(getSharedWithMeController, {
      user: { id: friend, email: `${PREFIX}friend@example.com`, role: 'user' },
    });

  it('shows the destination of an accessible link, and clicks only with analytics permission', async () => {
    await createShare({ sharedWithUserId: friend }, { clicks: 7 });
    let [share] = (await list()).sent.body.data.shares;
    expect(share.linkId.originalUrl).toBe(DESTINATION);
    expect(share.linkId.clicks).toBeUndefined();

    await LinkShare.updateMany({}, { permission: 'analytics' });
    [share] = (await list()).sent.body.data.shares;
    expect(share.linkId.clicks).toBe(7);
  });

  it.each([
    ['protected', { password: 'CorrectHorse1' }],
    ['flagged', { moderation: { isFlagged: true, flagNote: 'internal note' } }],
    ['inactive', { isActive: false }],
  ])('hides the destination of a %s link', async (_name, link) => {
    await createShare({ sharedWithUserId: friend }, link);
    const { sent } = await list();
    expect(sent.body.data.shares).toHaveLength(1);
    expect(JSON.stringify(sent.body)).not.toMatch(/secret\.example\.com|\$2[aby]\$|internal note/);
  });

  it('survives a share whose link was deleted', async () => {
    await createShare({ sharedWithUserId: friend });
    await Link.deleteMany({});
    expect((await list()).sent.body.data.shares[0].linkId).toBeNull();
  });
});

describe('who learns what through a share (item S)', () => {
  it('names the owner without the email address', async () => {
    const token = await createShare({ sharedWithUserId: friend });
    const name = (await User.findById(owner))?.name;

    const open = await access(token);
    const mine = await run(getSharedWithMeController, {
      user: { id: friend, email: `${PREFIX}friend@example.com`, role: 'user' },
    });
    expect(open.sent.body.data.sharedBy).toEqual({ name });
    expect(mine.sent.body.data.shares[0].ownerId).toEqual({ name });
    for (const { sent } of [open, mine]) {
      expect(JSON.stringify(sent.body)).not.toContain(`${PREFIX}owner@example.com`);
    }
  });

  it.each([
    ['email', () => ({ sharedWithEmail: `${PREFIX}friend@example.com` })],
    ['account', () => ({ sharedWithUserId: friend })],
  ])('a share addressed by %s needs a verified recipient', async (_name, addressee) => {
    const token = await createShare({ isPublic: false, ...addressee() });
    const list = async () =>
      (
        await run(getSharedWithMeController, {
          user: { id: friend, email: `${PREFIX}friend@example.com`, role: 'user' },
        })
      ).sent.body.data.shares.length;

    await User.updateOne({ _id: friend }, { emailVerified: false });
    expect((await access(token, friend)).error?.statusCode).toBe(403);
    expect(await list()).toBe(0);

    await User.updateOne({ _id: friend }, { emailVerified: true });
    expect((await access(token, friend)).sent.statusCode).toBe(200);
    expect(await list()).toBe(1);
  });

  it('owners need no verified address for their own share', async () => {
    const token = await createShare({ isPublic: false });
    await User.updateOne({ _id: owner }, { emailVerified: false });
    expect((await access(token, owner)).error).toBeUndefined();
  });
});
