import mongoose, { Types } from 'mongoose';
import { parseArgs, recountLinks, syncIndexes } from '../../../../src/scripts/maintenance';
import Link from '../../../../src/models/link.model';
import User from '../../../../src/models/user.model';
import { seedUser } from '../../../helpers/db.helper';

const names = async () => (await Link.collection.indexes()).map(({ name }) => name);

describe('maintenance commands (item R)', () => {
  describe('arguments', () => {
    it('writes only with --apply', () => {
      expect(parseArgs(['sync-indexes'])).toEqual({ command: 'sync-indexes', apply: false });
      expect(parseArgs(['recount-links', '--apply'])).toEqual({ command: 'recount-links', apply: true });
    });
    it.each([[[]], [['drop-all']], [['sync-indexes', '--aply']], [['sync-indexes', 'recount-links']]])(
      'refuses %j',
      (args) => expect(() => parseArgs(args)).toThrow(/Usage/)
    );
  });

  describe('sync-indexes', () => {
    beforeEach(async () => {
      await Link.init();
      await Link.syncIndexes();
      await Link.collection.createIndex({ isActive: 1 });
      await Link.collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, sparse: true });
      await Link.collection.dropIndex('tags_1');
    });
    afterAll(() => Link.syncIndexes());

    it('reports without changing anything', async () => {
      const before = await names();
      const report = (await syncIndexes(false)).find(({ model }) => model === 'Link');
      expect(report?.toDrop.sort()).toEqual(['expiresAt_1', 'isActive_1']);
      expect(report?.toCreate).toEqual(['{"tags":1}']);
      expect(await names()).toEqual(before);
    });

    it('applies, keeps _id, and has nothing left to do', async () => {
      await syncIndexes(true);
      const after = await names();
      expect(after).toEqual(expect.arrayContaining(['_id_', 'tags_1', 'slug_1']));
      expect(after).not.toContain('expiresAt_1');
      expect(after).not.toContain('isActive_1');
      expect(await syncIndexes(false)).toEqual([]);
    });

    it('covers every model, webhooks included', () => {
      expect(Object.keys(mongoose.models)).toEqual(
        expect.arrayContaining(['User', 'Link', 'Webhook', 'WebhookDelivery', 'LinkShare', 'Ticket'])
      );
    });
  });

  describe('recount-links', () => {
    const PREFIX = 'maintenance-';
    let ids: Types.ObjectId[];
    const counts = async () =>
      Promise.all(ids.map(async (id) => (await User.findById(id))?.quota.linksCreated));

    beforeEach(async () => {
      await Link.deleteMany({});
      await User.deleteMany({});
      ids = [];
      for (const n of [0, 1, 2]) {
        const user = await seedUser({ email: `${PREFIX}${n}@example.com` });
        ids.push(user._id as Types.ObjectId);
      }
      const links = [true, true, false].map((isActive, i) => ({
        slug: `recount-${i}`,
        originalUrl: 'https://example.com',
        shortUrl: `https://sho.rt/recount-${i}`,
        userId: ids[0],
        isActive,
      }));
      await Link.insertMany(links);
      await User.updateOne({ _id: ids[0] }, { 'quota.linksCreated': 9 });
      await User.updateOne({ _id: ids[1] }, { 'quota.linksCreated': 4 });
      await User.updateOne({ _id: ids[2] }, { 'quota.linksCreated': 0 });
    });

    it('reports without changing anything', async () => {
      expect(await recountLinks(false)).toEqual({ checked: 3, corrected: 2, skipped: 0 });
      expect(await counts()).toEqual([9, 4, 0]);
    });

    it('corrects drifted counters across batches, once', async () => {
      expect(await recountLinks(true, 2)).toEqual({ checked: 3, corrected: 2, skipped: 0 });
      expect(await counts()).toEqual([2, 0, 0]);
      expect(await recountLinks(true)).toMatchObject({ corrected: 0 });
    });

    it('leaves a counter alone that changed while it was counting', async () => {
      const aggregate = Link.aggregate.bind(Link);
      jest.spyOn(Link, 'aggregate').mockImplementation(((pipeline: any) => ({
        then: (resolve: any, reject: any) =>
          User.updateOne({ _id: ids[0] }, { 'quota.linksCreated': 10 })
            .then(() => aggregate(pipeline))
            .then(resolve, reject),
      })) as any);
      expect(await recountLinks(true)).toEqual({ checked: 3, corrected: 1, skipped: 1 });
      expect((await counts())[0]).toBe(10);
    });
  });
});
