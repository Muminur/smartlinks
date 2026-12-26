import axios from 'axios';
import { Types } from 'mongoose';
import request from 'supertest';
import app from '../../src/app';
import Analytics from '../../src/models/analytics.model';
import Domain from '../../src/models/domain.model';
import Link from '../../src/models/link.model';
import User from '../../src/models/user.model';
import Plan from '../../src/models/plan.model';
import { authService } from '../../src/services/auth.service';
import { paymentService } from '../../src/services/payment.service';
import { ensureDefaultPlans } from '../../src/services/planSeed.service';
import { subscriptionService } from '../../src/services/subscription.service';
import { clearDatabase } from '../helpers/db.helper';

const DAY_MS = 24 * 60 * 60 * 1000;
const daysFromNow = (days: number): Date => new Date(Date.now() + days * DAY_MS);
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

/** A paid plan whose access ended yesterday, as it is stored until the daily job runs */
const ENDED_PRO = {
  type: 'pro',
  startDate: daysFromNow(-31),
  endDate: daysFromNow(-1),
  autoRenew: false,
};

let sequence = 0;

const createUser = async (plan: object = { type: 'free' }, quota: object = {}) => {
  const email = `plan-rules-${++sequence}@example.com`;
  const password = 'Test123456';
  const user = await User.create({ name: 'Plan User', email, password, plan, quota });
  const { tokens } = await authService.login({ email, password });
  return { id: user._id as Types.ObjectId, auth: `Bearer ${tokens.accessToken}` };
};

const shorten = (auth: string, body: object = {}) =>
  request(app)
    .post('/api/links/shorten')
    .set('Authorization', auth)
    .send({ originalUrl: `https://example.com/plan-rules/${++sequence}`, ...body });

const addClicks = async (userId: Types.ObjectId, count: number, timestamp = new Date()) => {
  await Analytics.collection.insertMany(
    Array.from({ length: count }, () => ({ userId, linkId: new Types.ObjectId(), timestamp }))
  );
};

const expectRefusal = (res: request.Response, code: string, message: RegExp | string): void => {
  expect(res.status).toBe(403);
  expect(res.body).toMatchObject({ success: false, error: { code } });
  if (typeof message === 'string') expect(res.body.error.message).toBe(message);
  else expect(res.body.error.message).toMatch(message);
};

describe('Plan rules over HTTP', () => {
  beforeEach(async () => {
    await clearDatabase();
    // Creating a link fetches its page for a preview; tests must not depend on the network
    jest.spyOn(axios, 'get').mockRejectedValue(new Error('No network in tests'));
  });

  afterAll(clearDatabase);

  describe('at the click limit of the plan', () => {
    it('refuses new links, while the existing ones keep redirecting and counting', async () => {
      const user = await createUser();
      const created = await shorten(user.auth).expect(201);
      const { slug, _id: linkId } = created.body.data.link;
      await addClicks(user.id, 1000);
      // The answer to "may this user create a link" is reused for a minute, and it was
      // "yes" a moment ago: this is a user who comes back later
      const later = Date.now() + 61 * 1000;
      const now = jest.spyOn(Date, 'now').mockImplementation(() => later);

      const refused = await shorten(user.auth);
      now.mockRestore();

      expectRefusal(
        refused,
        'CLICK_LIMIT_REACHED',
        'Your links have reached your plan limit of 1000 tracked clicks for the current billing period, so new links cannot be created. Your existing links keep working. Please upgrade your plan or wait for the next period.'
      );
      expect(await Link.countDocuments({ userId: user.id })).toBe(1);

      const visit = await request(app).get(`/${slug}`).redirects(0).set('User-Agent', USER_AGENT);
      expect([301, 302]).toContain(visit.status);
      expect(visit.headers.location).toBe(created.body.data.link.originalUrl);
      // The click is recorded after the response
      for (let i = 0; i < 200 && (await Analytics.countDocuments({ userId: user.id })) < 1001; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(await Analytics.countDocuments({ userId: user.id })).toBe(1001);
      expect((await Link.findById(linkId).lean())?.clicks).toBe(1);

      // Managing what exists is not affected either
      await request(app)
        .put(`/api/links/${linkId}`)
        .set('Authorization', user.auth)
        .send({ title: 'Still mine' })
        .expect(200);
    });

    it('stops an import at the first row and tells why', async () => {
      const user = await createUser();
      await addClicks(user.id, 1000);

      const res = await request(app)
        .post('/api/batch/links/import')
        .set('Authorization', user.auth)
        .send({
          links: [1, 2, 3].map((row) => ({ originalUrl: `https://example.com/import/${row}` })),
        })
        .expect(200);

      expect(res.body.data).toMatchObject({ total: 3, succeeded: 0, failed: 3 });
      for (const result of res.body.data.results) {
        expect(result.error).toEqual({
          code: 'QUOTA_EXCEEDED',
          message: expect.stringContaining('limit of 1000 tracked clicks'),
        });
      }
    });

    it('shows the same count on the usage page', async () => {
      const user = await createUser();
      await addClicks(user.id, 1000);

      const usage = await request(app)
        .get('/api/subscriptions/usage')
        .set('Authorization', user.auth)
        .expect(200);

      expect(usage.body.data.usage.clicks).toEqual({ used: 1000, limit: 1000, percentage: 100 });
    });

    it('does not apply to a plan with a higher limit or to a new period', async () => {
      const pro = await createUser({
        type: 'pro',
        startDate: daysFromNow(-1),
        endDate: daysFromNow(29),
        autoRenew: true,
      });
      await addClicks(pro.id, 1000);
      const secondMonth = await createUser({ type: 'free', startDate: daysFromNow(-40) });
      await addClicks(secondMonth.id, 1000, daysFromNow(-35));

      await shorten(pro.auth).expect(201);
      await shorten(secondMonth.auth).expect(201);
    });
  });

  describe('the link limit of the plan', () => {
    it('refuses a new link and the activation of an existing one', async () => {
      const user = await createUser({ type: 'free' }, { linksCreated: 50 });
      const inactive = await Link.create({
        slug: `inactive-${++sequence}`,
        originalUrl: 'https://example.com/inactive',
        shortUrl: `http://localhost:5000/inactive-${sequence}`,
        userId: user.id,
        isActive: false,
      });

      expectRefusal(
        await shorten(user.auth),
        'LINK_LIMIT_REACHED',
        'You have reached your plan limit of 50 links. Please upgrade your plan to create more links.'
      );
      expectRefusal(
        await request(app).patch(`/api/links/${inactive._id}/toggle`).set('Authorization', user.auth),
        'LINK_LIMIT_REACHED',
        'You have reached your plan limit of 50 links. Please upgrade your plan to add more active links.'
      );
    });
  });

  describe('a paid plan whose access has ended', () => {
    it('counts as the free plan at once, before the daily job has run', async () => {
      const user = await createUser(ENDED_PRO, { linksCreated: 49 });

      expectRefusal(
        await shorten(user.auth, { password: 'SecurePass123' }),
        'PASSWORD_PROTECTION_NOT_AVAILABLE',
        'Password protection is not available on your plan. Please upgrade to Pro or higher.'
      );
      expectRefusal(
        await shorten(user.auth, { domain: 'go.example.org' }),
        'CUSTOM_DOMAIN_NOT_AVAILABLE',
        'Custom domains are not available on your plan. Please upgrade to Pro or higher.'
      );

      // The fiftieth link is the last one of the free plan
      await shorten(user.auth).expect(201);
      expectRefusal(await shorten(user.auth), 'LINK_LIMIT_REACHED', /limit of 50 links/);

      const usage = await request(app)
        .get('/api/subscriptions/usage')
        .set('Authorization', user.auth)
        .expect(200);
      expect(usage.body.data.usage).toMatchObject({
        plan: 'free',
        links: { used: 50, limit: 50, percentage: 100 },
        domains: { used: 0, limit: 0 },
      });
      // The stored plan is untouched: the daily job still moves the user to Free
      expect((await User.findById(user.id))?.plan.type).toBe('pro');
    });

    it('keeps the paid plan while a renewal is late but within the grace period', async () => {
      const user = await createUser(
        { type: 'pro', startDate: daysFromNow(-33), endDate: daysFromNow(-3), autoRenew: true },
        { linksCreated: 50 }
      );

      const res = await shorten(user.auth, { password: 'SecurePass123' }).expect(201);

      expect(res.body.data.link.isPasswordProtected).toBe(true);
    });
  });

  describe('GET /api/links/:id/analytics', () => {
    /** The first moment of a plan with this many days of history: whole UTC days before today */
    const earliestFor = (days: number): string =>
      new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS - days * DAY_MS).toISOString();

    const createLinkWithClicks = async (user: { id: Types.ObjectId }, agesInDays: number[]) => {
      const link = await Link.create({
        slug: `history-${++sequence}`,
        originalUrl: 'https://example.com/history',
        shortUrl: `http://localhost:5000/history-${sequence}`,
        userId: user.id,
      });
      await Analytics.collection.insertMany(
        agesInDays.map((age) => ({
          linkId: link._id,
          userId: user.id,
          ip: `visitor-${age}`,
          timestamp: new Date(new Date(earliestFor(age)).getTime() + DAY_MS / 2),
        }))
      );
      return String(link._id);
    };
    const getAnalytics = (linkId: string, auth: string, query: object = {}) =>
      request(app).get(`/api/links/${linkId}/analytics`).query(query).set('Authorization', auth);

    it('reaches back as far as the plan includes history, and says so next to the data', async () => {
      const free = await createUser();
      const pro = await createUser({
        type: 'pro',
        startDate: daysFromNow(-1),
        endDate: daysFromNow(29),
        autoRenew: true,
      });
      const ended = await createUser(ENDED_PRO);
      const ages = [0, 10, 40, 100];

      const answers = [];
      for (const user of [free, pro, ended]) {
        const res = await getAnalytics(await createLinkWithClicks(user, ages), user.auth).expect(200);
        answers.push([res.body.data.analytics.totalClicks, res.body.retention]);
      }

      expect(answers).toEqual([
        [2, { days: 30, earliestDate: earliestFor(30), limited: true }],
        [3, { days: 90, earliestDate: earliestFor(90), limited: true }],
        [2, { days: 30, earliestDate: earliestFor(30), limited: true }],
      ]);
    });

    it('is not limited for a range within the plan, and cut for one that starts before it', async () => {
      const user = await createUser();
      const linkId = await createLinkWithClicks(user, [0, 10, 40]);

      const within = await getAnalytics(linkId, user.auth, {
        startDate: daysFromNow(-20).toISOString(),
      }).expect(200);
      const before = await getAnalytics(linkId, user.auth, {
        startDate: daysFromNow(-60).toISOString(),
        endDate: daysFromNow(-5).toISOString(),
      }).expect(200);

      expect([within.body.data.analytics.totalClicks, within.body.retention.limited]).toEqual([2, false]);
      expect([before.body.data.analytics.totalClicks, before.body.retention.limited]).toEqual([1, true]);
      expect(within.body.data.analytics.retention).toBeUndefined();
    });

    it('says nothing about history when the answer is a refusal', async () => {
      const owner = await createUser();
      const stranger = await createUser();
      const linkId = await createLinkWithClicks(owner, [0]);

      const res = await getAnalytics(linkId, stranger.auth).expect(403);

      expect(res.body.retention).toBeUndefined();
    });
  });

  describe('GET /api/subscriptions/current', () => {
    const getCurrent = async (auth: string) => {
      const res = await request(app)
        .get('/api/subscriptions/current')
        .set('Authorization', auth)
        .expect(200);
      return res.body.data.subscription;
    };
    const getUsedPlan = async (auth: string): Promise<string> =>
      (await request(app).get('/api/subscriptions/usage').set('Authorization', auth).expect(200))
        .body.data.usage.plan;

    beforeEach(async () => {
      await ensureDefaultPlans();
    });

    it('reports the free plan and the plan that ended, once access to a paid plan is over', async () => {
      // The operator calls the plan differently here
      await Plan.updateOne({ tier: 'pro' }, { name: 'Professional' });
      const user = await createUser(ENDED_PRO);

      const subscription = await getCurrent(user.auth);

      expect(subscription).toEqual({
        plan: 'free',
        currentPlan: 'free',
        planDetails: expect.objectContaining({
          tier: 'free',
          name: 'Free',
          price: 0,
          features: expect.objectContaining({ linksLimit: 50, passwordProtection: false }),
        }),
        isActive: true,
        isTrial: false,
        trialEndsAt: null,
        autoRenew: false,
        startDate: ENDED_PRO.endDate.toISOString(),
        endDate: null,
        cancelledAt: null,
        scheduledPlan: null,
        daysRemaining: 0,
        isExpiringSoon: false,
        endedPlan: {
          plan: 'pro',
          name: 'Professional',
          endedAt: ENDED_PRO.endDate.toISOString(),
          wasTrial: false,
        },
      });
      expect(await getUsedPlan(user.auth)).toBe(subscription.plan);
      // Reading it changes nothing: the daily job still moves the user to Free
      expect((await User.findById(user.id))?.plan.type).toBe('pro');
    });

    it('dates the end of a renewing plan at the end of its grace period', async () => {
      const endDate = daysFromNow(-8);
      const user = await createUser({
        type: 'business',
        startDate: daysFromNow(-38),
        endDate,
        autoRenew: true,
      });

      const subscription = await getCurrent(user.auth);

      expect(subscription).toMatchObject({
        plan: 'free',
        endedPlan: {
          plan: 'business',
          name: 'Business',
          endedAt: new Date(endDate.getTime() + 7 * DAY_MS).toISOString(),
          wasTrial: false,
        },
      });
    });

    it('tells that the plan that ended was a trial', async () => {
      const user = await createUser();
      await subscriptionService.startTrial(String(user.id));
      await User.updateOne({ _id: user.id }, { 'plan.endDate': daysFromNow(-1) });

      const subscription = await getCurrent(user.auth);

      expect(subscription).toMatchObject({
        plan: 'free',
        isTrial: false,
        trialEndsAt: null,
        endedPlan: { plan: 'pro', name: 'Pro', wasTrial: true },
      });
    });

    it('reports a paid plan as it is while access lasts, the grace period included', async () => {
      const running = { type: 'pro', startDate: daysFromNow(-1), endDate: daysFromNow(29), autoRenew: true };
      const late = { type: 'pro', startDate: daysFromNow(-33), endDate: daysFromNow(-3), autoRenew: true };

      for (const plan of [running, late]) {
        const user = await createUser(plan);
        const subscription = await getCurrent(user.auth);

        expect(subscription).toMatchObject({
          plan: 'pro',
          currentPlan: 'pro',
          planDetails: { tier: 'pro' },
          isActive: true,
          autoRenew: true,
          startDate: plan.startDate.toISOString(),
          endDate: plan.endDate.toISOString(),
          endedPlan: null,
        });
        expect(await getUsedPlan(user.auth)).toBe('pro');
      }
    });

    it('has no ended plan for a user on the free plan, also after the daily job has run', async () => {
      const free = await createUser();
      const moved = await createUser(ENDED_PRO);
      expect(await paymentService.checkExpiredSubscriptions()).toBe(1);

      for (const user of [free, moved]) {
        expect(await getCurrent(user.auth)).toMatchObject({
          plan: 'free',
          isActive: true,
          endDate: null,
          endedPlan: null,
        });
      }
    });
  });

  describe('an address the user has already shortened', () => {
    const originalUrl = 'https://example.com/known';
    const PRO = { type: 'pro', startDate: daysFromNow(-1), endDate: daysFromNow(29), autoRenew: true };
    const linksOf = (userId: Types.ObjectId) => Link.countDocuments({ userId });
    const slotsUsedBy = async (userId: Types.ObjectId) =>
      (await User.findById(userId))?.quota.linksCreated;

    it('is answered with the existing link, marked as such, when nothing else is asked for', async () => {
      const user = await createUser();
      const created = await shorten(user.auth, { originalUrl }).expect(201);
      expect(created.body.data.duplicate).toBe(false);

      const repeated = await shorten(user.auth, { originalUrl }).expect(200);

      expect(repeated.body).toMatchObject({
        success: true,
        data: { link: { _id: created.body.data.link._id }, duplicate: true },
        message: 'You have already shortened this address: this is your existing link',
      });
      expect(await linksOf(user.id)).toBe(1);
      expect(await slotsUsedBy(user.id)).toBe(1);
    });

    it('gets the slug and the domain that are asked for, on a new link', async () => {
      const user = await createUser(PRO);
      await Domain.create({ domain: 'go.known.example', userId: user.id, isVerified: true, isActive: true });
      const old = (await shorten(user.auth, { originalUrl }).expect(201)).body.data.link;
      const asked = { originalUrl, customSlug: 'promo', domain: 'go.known.example' };

      const created = await shorten(user.auth, asked).expect(201);

      expect(created.body.data.duplicate).toBe(false);
      expect(created.body.data.link).toMatchObject({
        slug: 'promo',
        domain: 'go.known.example',
        shortUrl: 'http://go.known.example/promo',
      });
      expect(created.body.data.link._id).not.toBe(old._id);
      expect(await linksOf(user.id)).toBe(2);
      expect(await slotsUsedBy(user.id)).toBe(2);

      // Asking for the same again finds that link, not the older one
      const repeated = await shorten(user.auth, asked).expect(200);
      expect(repeated.body.data).toMatchObject({
        link: { _id: created.body.data.link._id },
        duplicate: true,
      });
      expect(await linksOf(user.id)).toBe(2);
    });

    it('is still refused what the plan does not include, and a slug that is taken', async () => {
      const [user, other] = [await createUser(), await createUser()];
      await shorten(user.auth, { originalUrl }).expect(201);
      await shorten(other.auth, { customSlug: 'taken' }).expect(201);

      expectRefusal(
        await shorten(user.auth, { originalUrl, password: 'CorrectHorse1' }),
        'PASSWORD_PROTECTION_NOT_AVAILABLE',
        /^Password protection is not available on your plan\./
      );
      const conflict = await shorten(user.auth, { originalUrl, customSlug: 'taken' }).expect(409);
      expect(conflict.body.error.message).toBe(
        'This slug is already in use. Please choose a different one.'
      );
      expect(await linksOf(user.id)).toBe(1);
    });

    it('is shortened anew every time without an account', async () => {
      const publicShorten = (body: object) =>
        request(app).post('/api/links/public/shorten').send({ originalUrl, ...body });

      const first = await publicShorten({}).expect(201);
      const second = await publicShorten({}).expect(201);
      const named = await publicShorten({ customSlug: 'guest-promo' }).expect(201);

      expect(second.body.data.link._id).not.toBe(first.body.data.link._id);
      expect(named.body.data.link.slug).toBe('guest-promo');
      for (const res of [first, second, named]) expect(res.body.data.duplicate).toBe(false);
      expect(await Link.countDocuments({ originalUrl })).toBe(3);
    });
  });
});
