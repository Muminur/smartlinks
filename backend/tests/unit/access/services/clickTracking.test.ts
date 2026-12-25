import { Request } from 'express';
import { Types } from 'mongoose';
import { batchTrackClicks, trackClick } from '../../../../src/middleware/clickTracking.middleware';
import Analytics from '../../../../src/models/analytics.model';
import Link from '../../../../src/models/link.model';
import { webhookService } from '../../../../src/services/webhook.service';
import { websocketService } from '../../../../src/services/websocket.service';
import { getAnalyticsSummary } from '../../../../src/services/analytics.service';
import { hashIp } from '../../../../src/utils/analytics.utils';
import { logger } from '../../../../src/utils/logger';
import { clearDatabase, seedLink } from '../../../helpers/db.helper';
import { createReq } from '../../hardening/helpers';

const IPV4 = '203.0.113.5';
const visit = (ip = IPV4): Request => createReq({ ip });

describe('click tracking', () => {
  const owner = new Types.ObjectId();

  /** trackClick stores the analytics record in the background */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
  const clicks = async (linkId: unknown) => (await Link.findById(linkId))?.clicks;

  beforeEach(clearDatabase);

  it.each([[IPV4], ['2001:db8::1'], ['::ffff:203.0.113.5'], ['::1']])(
    'stores a click from %s on an owned link, with the IP hashed once',
    async (ip) => {
      const link = await seedLink(owner);
      await trackClick(visit(ip), String(link._id), String(owner), link.slug);
      await settle();

      expect(logger.error).not.toHaveBeenCalled();
      const [record, ...others] = await Analytics.find().lean();
      expect(others).toHaveLength(0);
      expect(record).toMatchObject({ linkId: link._id, userId: owner, ip: hashIp(ip) });
      expect(await clicks(link._id)).toBe(1);
      const summary = await getAnalyticsSummary(String(link._id), String(owner));
      expect(summary.totalClicks).toBe(1);
    }
  );

  it('counts a click on an ownerless link without a record or an error', async () => {
    const link = await seedLink(owner, { userId: undefined });
    const emit = jest.spyOn(websocketService, 'emitClickEvent').mockReturnValue(undefined);
    await trackClick(visit(), String(link._id), '', link.slug);
    await settle();

    expect(await clicks(link._id)).toBe(1);
    expect(await Analytics.countDocuments()).toBe(0);
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('batch: an ownerless link does not discard the other clicks', async () => {
    const owned = await seedLink(owner);
    const ownerless = await seedLink(owner, { userId: undefined });
    await batchTrackClicks([
      { req: visit(), linkId: String(owned._id), userId: String(owner), slug: owned.slug },
      { req: visit(), linkId: String(ownerless._id), userId: '', slug: ownerless.slug },
    ]);

    expect(logger.error).not.toHaveBeenCalled();
    expect([await clicks(owned._id), await clicks(ownerless._id)]).toEqual([1, 1]);
    expect(await Analytics.find().lean()).toEqual([
      expect.objectContaining({ linkId: owned._id, ip: hashIp(IPV4) }),
    ]);
  });

  describe('link.clicked webhooks', () => {
    // Batches are kept per owner between tests, so every test uses its own owner
    let user: string;
    let trigger: jest.SpyInstance;
    const calls = () => trigger.mock.calls.filter(([userId]) => userId === user);
    const track = (link: { _id: unknown; slug: string }, req = visit()) =>
      trackClick(req, String(link._id), user, link.slug);

    beforeEach(() => {
      user = String(new Types.ObjectId());
      trigger = jest.spyOn(webhookService, 'triggerWebhooks').mockResolvedValue(undefined);
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    });
    afterEach(() => jest.useRealTimers());

    it('announces a click to the owner without IP, user agent or full referrer', async () => {
      const link = await seedLink(new Types.ObjectId(user));
      await track(
        link,
        createReq({
          ip: '8.8.8.8',
          headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1 secret', referer: 'https://ref.example.com/p?q=1' },
        })
      );
      expect(calls()).toEqual([
        [
          user,
          'link.clicked',
          {
            clicks: 1,
            links: [
              {
                linkId: String(link._id),
                slug: link.slug,
                clicks: 1,
                lastClick: {
                  timestamp: expect.any(String),
                  country: 'US',
                  device: 'mobile',
                  referrer: 'ref.example.com',
                },
              },
            ],
          },
        ],
      ]);
      expect(JSON.stringify(calls())).not.toMatch(/8\.8\.8\.8|Mozilla|secret|q=1/);
      expect(JSON.stringify(calls())).not.toContain(hashIp('8.8.8.8'));
    });

    it('sends at most one delivery per owner every ten seconds, losing no clicks', async () => {
      const [a, b] = [await seedLink(new Types.ObjectId(user)), await seedLink(new Types.ObjectId(user))];
      for (let i = 0; i < 20; i++) await track(i % 2 ? a : b);
      expect(calls()).toHaveLength(1);

      await jest.advanceTimersByTimeAsync(9900);
      expect(calls()).toHaveLength(1);
      await jest.advanceTimersByTimeAsync(200);
      expect(calls()).toHaveLength(2);
      expect(calls()[1][2]).toMatchObject({ clicks: 19, links: [{ clicks: 10 }, { clicks: 9 }] });

      // Quiet window: nothing is sent and the owner is forgotten
      await jest.advanceTimersByTimeAsync(60000);
      expect(calls()).toHaveLength(2);
      await track(a);
      expect(calls()).toHaveLength(3);
    });

    it('waits for a slow receiver instead of piling up deliveries', async () => {
      let finish: () => void = () => undefined;
      trigger.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
      const link = await seedLink(new Types.ObjectId(user));
      await track(link);
      await track(link);
      await jest.advanceTimersByTimeAsync(60000);
      expect(calls()).toHaveLength(1);
      finish();
      await jest.advanceTimersByTimeAsync(10000);
      expect(calls()).toHaveLength(2);
    });

    it('lists at most 100 links in one delivery, but counts every click', async () => {
      jest.spyOn(Link, 'findByIdAndUpdate').mockResolvedValue(null);
      jest.spyOn(Analytics, 'create').mockResolvedValue([] as never);
      for (let i = 0; i < 151; i++) await track({ _id: new Types.ObjectId(), slug: `s${i}` });
      await jest.advanceTimersByTimeAsync(10000);
      const { clicks: total, links } = calls()[1][2];
      expect(total).toBe(150);
      expect(links).toHaveLength(100);
    });

    it('never delays or fails the click', async () => {
      const link = await seedLink(new Types.ObjectId(user));
      trigger.mockReturnValue(new Promise(() => undefined));
      await track(link);
      user = String(new Types.ObjectId());
      trigger.mockImplementation(() => {
        throw new Error('boom');
      });
      await expect(track(link)).resolves.toBeUndefined();
      user = String(new Types.ObjectId());
      trigger.mockRejectedValue(new Error('boom'));
      await expect(track(link)).resolves.toBeUndefined();
      expect(await clicks(link._id)).toBe(3);
    });

    it('ignores ownerless links', async () => {
      const link = await seedLink(owner, { userId: undefined });
      user = '';
      await track(link);
      expect(calls()).toHaveLength(0);
    });
  });

  it('expires records after a bounded time', () => {
    const ttl = Analytics.schema.indexes().find(([, options]) => options?.expireAfterSeconds);
    expect(ttl?.[0]).toEqual({ timestamp: 1 });
  });
});
