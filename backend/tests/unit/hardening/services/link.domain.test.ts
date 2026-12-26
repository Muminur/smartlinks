import { Types } from 'mongoose';
import * as links from '../../../../src/controllers/link.controller';
import { linkService } from '../../../../src/services/link.service';
import Domain from '../../../../src/models/domain.model';
import Link from '../../../../src/models/link.model';
import User from '../../../../src/models/user.model';
import { seedUser } from '../../../helpers/db.helper';
import { run } from '../helpers';

const EMAIL = 'hardening-link-domain@example.com';
let userId: string;
const savedShortDomain = process.env.SHORT_DOMAIN;

const create = async (domain: unknown, owner: string | null = userId) =>
  (await linkService.shortenUrl(owner, { originalUrl: 'https://example.com/a', domain: domain as string }))
    .link;

const addDomain = (fields: Record<string, unknown> = {}) =>
  Domain.create({ domain: 'go.mine.com', userId, isVerified: true, isActive: true, ...fields });

beforeEach(async () => {
  await Promise.all([Link.deleteMany({}), Domain.deleteMany({}), User.deleteMany({ email: EMAIL })]);
  const user = await seedUser({ email: EMAIL });
  userId = String(user._id);
  await User.updateOne({ _id: userId }, { 'plan.type': 'business' });
  jest.spyOn(linkService, 'extractMetadata').mockResolvedValue({});
});

afterEach(() => {
  if (savedShortDomain === undefined) delete process.env.SHORT_DOMAIN;
  else process.env.SHORT_DOMAIN = savedShortDomain;
});

describe('custom domain of a link (item O)', () => {
  it('accepts a verified, active domain of the caller, normalised', async () => {
    await addDomain();
    const link = await create('  GO.Mine.com ');
    expect(link.domain).toBe('go.mine.com');
    expect(link.shortUrl.toLowerCase()).toBe(`http://go.mine.com/${link.slug}`);
  });

  it("refuses another user's domain with 403, without naming the owner", async () => {
    const owner = new Types.ObjectId();
    await addDomain({ userId: owner });
    const error = await create('GO.mine.com').catch((e) => e);
    expect(error.statusCode).toBe(403);
    expect(error.message).not.toContain(String(owner));
  });

  it.each([
    ['unverified', { isVerified: false }],
    ['inactive', { isActive: false }],
  ])('refuses an %s own domain with 400', async (_name, fields) => {
    await addDomain(fields);
    await expect(create('go.mine.com')).rejects.toMatchObject({ statusCode: 400 });
  });

  // Whichever claim the database happens to return first, the answer is the same
  describe.each([
    ['an older account', '000000000000000000000001'],
    ['a newer account', 'ffffffffffffffffffffffff'],
  ])('when %s has claimed the hostname as well', (_name, id) => {
    const other = new Types.ObjectId(id);
    const notVerified = {
      statusCode: 400,
      message: 'This domain is not one of your verified, active domains',
    };

    it("accepts the caller's verified domain, whatever others have claimed", async () => {
      await addDomain({ userId: other, isVerified: false });
      await addDomain();
      const link = await create('go.mine.com');
      expect(link.domain).toBe('go.mine.com');
    });

    it("answers 400 while the caller's own claim is not verified", async () => {
      await addDomain({ userId: other, isVerified: false });
      await addDomain({ isVerified: false });
      await expect(create('go.mine.com')).rejects.toMatchObject(notVerified);
    });

    it('answers 400 when only others have claimed it and nobody has verified it', async () => {
      await addDomain({ userId: other, isVerified: false });
      await expect(create('go.mine.com')).rejects.toMatchObject(notVerified);
    });

    it('answers 403 when another account has verified it, also to a caller with a claim', async () => {
      await addDomain({ isVerified: false });
      await addDomain({ userId: other });
      await expect(create('go.mine.com')).rejects.toMatchObject({
        statusCode: 403,
        message: 'You do not have permission to use this domain',
      });
    });
  });

  it.each(['unknown.example.com', 'sub.go.mine.com', 'mine.com', 'go.mine.com/evil?', { $ne: null }])(
    'refuses %p, which is not exactly a registered domain, with 400',
    async (domain) => {
      await addDomain();
      await expect(create(domain)).rejects.toMatchObject({ statusCode: 400 });
      expect(await Link.countDocuments()).toBe(0);
    }
  );

  it('anonymous callers cannot set one', async () => {
    await addDomain();
    await expect(create('go.mine.com', null)).rejects.toMatchObject({ statusCode: 403 });
    const { sent } = await run(links.shortenUrlPublicController, {
      body: { originalUrl: 'https://example.com/a', domain: 'go.mine.com' },
    });
    expect(sent.statusCode).toBe(201);
    expect((await Link.findOne())?.domain).not.toBe('go.mine.com');
  });

  it('the default domains need no registration', async () => {
    process.env.SHORT_DOMAIN = 'sho.rt';
    await User.updateOne({ _id: userId }, { 'plan.type': 'free' });
    for (const domain of [undefined, 'SHO.rt', 'short.link']) {
      await Link.deleteMany({});
      const link = await create(domain);
      expect(link.shortUrl).toMatch(/^http:\/\/sho\.rt\//);
      expect(await Link.collection.findOne({ _id: link._id as Types.ObjectId })).not.toHaveProperty('domain');
    }
  });

  it('filtering by the platform domain finds links however it was stored', async () => {
    process.env.SHORT_DOMAIN = 'sho.rt';
    const domains = [undefined, 'short.link', 'sho.rt', 'go.mine.com'];
    await Link.insertMany(
      domains.map((domain, i) => ({
        slug: `stored-${i}`,
        userId,
        domain,
        originalUrl: `https://example.com/${i}`,
        shortUrl: `https://sho.rt/stored-${i}`,
      }))
    );
    for (const list of ['getUserLinks', 'getUserLinksCursor'] as const) {
      const slugs = async (domain: string) =>
        (await linkService[list](userId, { domain })).data.map(({ slug }) => slug).sort();
      expect(await slugs('sho.rt')).toEqual(['stored-0', 'stored-1', 'stored-2']);
      expect(await slugs('short.link')).toEqual(['stored-0', 'stored-1', 'stored-2']);
      expect(await slugs('GO.mine.com')).toEqual(['stored-3']);
    }
  });

  it('an update cannot move a link to another domain', async () => {
    const link = await create(undefined);
    const before = link.domain;
    await run(links.updateLinkController, {
      user: { id: userId, email: EMAIL, role: 'user' },
      params: { id: String(link._id) },
      body: { title: 'New', domain: 'go.mine.com' },
    });
    expect(await Link.findById(link._id)).toMatchObject({ title: 'New', domain: before });
  });
});
