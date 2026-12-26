import express from 'express';
import request from 'supertest';
import { Types } from 'mongoose';
import app from '../../../src/app';
import {
  getBatchPredictionsController,
  getPredictionController,
  getTrendingLinksController,
} from '../../../src/controllers/prediction.controller';
import { errorHandler } from '../../../src/middleware/errorMiddleware';
import Analytics from '../../../src/models/analytics.model';
import Link, { ILinkDocument } from '../../../src/models/link.model';
import User from '../../../src/models/user.model';
import { authService } from '../../../src/services/auth.service';
import { predictionService } from '../../../src/services/prediction.service';
import { clearDatabase } from '../../helpers/db.helper';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

interface Account {
  id: Types.ObjectId;
  auth: string;
}

const createAccount = async (label: string): Promise<Account> => {
  const email = `prediction-${label}@example.com`;
  const password = 'Test123456';
  const user = await User.create({ name: 'Prediction Tester', email, password });
  const { tokens } = await authService.login({ email, password });
  return { id: user._id as Types.ObjectId, auth: `Bearer ${tokens.accessToken}` };
};

let sequence = 0;

/**
 * A link that no prediction factor applies to: a week old, short slug, described and
 * tagged. The hour on top of the week keeps it at seven full days of history while the
 * suite runs.
 */
const createLink = (account: Account, overrides: Record<string, unknown> = {}) => {
  const slug = `pre${++sequence}`;
  return Link.create({
    slug,
    originalUrl: 'https://example.com/page',
    shortUrl: `http://localhost:5000/${slug}`,
    userId: account.id,
    title: 'A title',
    description: 'A description',
    tags: ['news'],
    createdAt: new Date(Date.now() - 7 * DAY_MS - HOUR_MS),
    ...overrides,
  });
};

/**
 * The clicks of one link per day, oldest day first. Days are counted back from now: the
 * last entry is the day `lastDayAgo` days ago (the last 24 hours unless told otherwise),
 * and each click is in the middle of its day.
 */
const clicksOf = (link: ILinkDocument, perDay: number[], lastDayAgo = 0) => {
  const now = Date.now();
  return perDay.flatMap((count, index) =>
    Array.from({ length: count }, () => ({
      linkId: link._id,
      userId: link.userId,
      timestamp: new Date(now - (lastDayAgo + perDay.length - 1 - index + 0.5) * DAY_MS),
      ip: '203.0.113.8',
    }))
  );
};

const addClicks = async (link: ILinkDocument, perDay: number[]): Promise<void> => {
  await Analytics.insertMany(clicksOf(link, perDay));
};

const STEADY = [20, 20, 20, 20, 20, 20, 20];
const STEADY_PREDICTION = {
  // 20 clicks a day without growth: 20, 20 * 7, 20 * 30
  predictedClicks: { next24Hours: 20, next7Days: 140, next30Days: 600 },
  // 7 of 30 days of history: 7 / 30 * 0.5, plus 0.3 for traffic that does not vary
  confidence: expect.closeTo(0.4167, 4),
  trend: 'stable',
  factors: [],
  recommendations: [],
};
const UNCLICKED_PREDICTION = {
  // Seven days without a click: none are predicted
  predictedClicks: { next24Hours: 0, next7Days: 0, next30Days: 0 },
  confidence: expect.closeTo(0.4167, 4),
  trend: 'stable',
  factors: [{ name: 'Low recent activity', impact: 'negative', weight: -0.2 }],
  recommendations: ['Your link has been inactive. Try promoting it again'],
};
const TOO_YOUNG_PREDICTION = {
  confidence: 0.15,
  trend: 'stable',
  factors: [{ name: 'Insufficient data', impact: 'neutral', weight: 0 }],
  recommendations: [
    'Continue using this link to gather more data for accurate predictions',
    'Share your link to start collecting click data',
  ],
};

/*
 * The growth rate of a link: the slope of the line fitted to its days, times how well
 * the line fits, as a share of the clicks of an average day.
 *
 * Doubling: mean 127 / 7 = 18.143, Sxy = -3 - 4 - 4 + 16 + 64 + 192 = 261, Sxx = 28,
 * Syy = 5461 - 7 * 18.143^2 = 3156.857. Slope 9.3214, fit 261^2 / (28 * 3156.857) = 0.7707:
 * 7.1837 clicks more a day, 0.3960 of 18.143.
 */
const GROWING_FAST = [1, 2, 4, 8, 16, 32, 64];
// One click more every day: slope 1, fit 1, mean 11: 1 / 11 = 0.0909
const GROWING = [8, 9, 10, 11, 12, 13, 14];

describe('Prediction API', () => {
  let owner: Account;
  let stranger: Account;

  beforeAll(async () => {
    await clearDatabase();
    owner = await createAccount('owner');
    stranger = await createAccount('stranger');
  });

  beforeEach(async () => {
    await Promise.all([Link.deleteMany({}), Analytics.deleteMany({})]);
  });

  afterAll(clearDatabase);

  describe('without a session', () => {
    it.each<['get' | 'post', string]>([
      ['get', '/api/predictions/trending'],
      ['post', '/api/predictions/batch'],
      ['get', `/api/predictions/${new Types.ObjectId()}`],
    ])('%s %s answers 401', async (method, path) => {
      const anonymous = await request(app)[method](path);
      expect(anonymous.status).toBe(401);
      expect(anonymous.body.success).toBe(false);

      const forged = await request(app)[method](path).set('Authorization', 'Bearer not-a-token');
      expect(forged.status).toBe(401);
      expect(forged.body.success).toBe(false);
    });

    it('the controllers themselves refuse a request that no middleware authenticated', async () => {
      const unguarded = express();
      unguarded.use(express.json());
      unguarded.get('/trending', getTrendingLinksController);
      unguarded.post('/batch', getBatchPredictionsController);
      unguarded.get('/:linkId', getPredictionController);
      unguarded.use(errorHandler);
      const link = await createLink(owner);

      const responses = [
        await request(unguarded).get('/trending'),
        await request(unguarded)
          .post('/batch')
          .send({ linkIds: [String(link._id)] }),
        await request(unguarded).get(`/${link._id}`),
      ];

      for (const response of responses) {
        expect(response.status).toBe(401);
        expect(response.body).toEqual({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
        });
      }
    });
  });

  describe('when the prediction cannot be computed', () => {
    it.each<
      ['get' | 'post', string, 'predictClicks' | 'predictMultipleLinks' | 'getTrendingLinks']
    >([
      ['get', `/api/predictions/${new Types.ObjectId()}`, 'predictClicks'],
      ['post', '/api/predictions/batch', 'predictMultipleLinks'],
      ['get', '/api/predictions/trending', 'getTrendingLinks'],
    ])('%s %s answers 500', async (method, path, failing) => {
      jest.spyOn(predictionService, failing).mockRejectedValue(new Error('database is down'));

      const response = await request(app)
        [method](path)
        .set('Authorization', owner.auth)
        .send(method === 'post' ? { linkIds: [String(new Types.ObjectId())] } : undefined);

      expect(response.status).toBe(500);
      expect(response.body).toEqual({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'database is down' },
      });
    });
  });

  describe('GET /api/predictions/:linkId', () => {
    it('predicts the clicks of a link of the caller', async () => {
      const link = await createLink(owner);
      await addClicks(link, STEADY);

      const response = await request(app)
        .get(`/api/predictions/${link._id}`)
        .set('Authorization', owner.auth);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        success: true,
        data: { prediction: { linkId: String(link._id), ...STEADY_PREDICTION } },
      });
    });

    it('predicts no clicks for a link that was never clicked', async () => {
      const link = await createLink(owner);

      const response = await request(app)
        .get(`/api/predictions/${link._id}`)
        .set('Authorization', owner.auth);

      expect(response.status).toBe(200);
      expect(response.body.data.prediction).toEqual({
        linkId: String(link._id),
        ...UNCLICKED_PREDICTION,
      });
    });

    it('counts the days without clicks of a link that is clicked now and then', async () => {
      // 20 clicks on each of three days of the last 30, on different days of the week:
      // 60 clicks in 30 days are 2 a day, not 20
      const link = await createLink(owner, { createdAt: new Date(Date.now() - 31 * DAY_MS) });
      await Analytics.insertMany([26, 15, 4].flatMap((daysAgo) => clicksOf(link, [20], daysAgo)));

      const response = await request(app)
        .get(`/api/predictions/${link._id}`)
        .set('Authorization', owner.auth);

      expect(response.status).toBe(200);
      expect(response.body.data.prediction.predictedClicks).toEqual({
        next24Hours: 2,
        next7Days: 14,
        next30Days: 60,
      });
    });

    it('does not let growth run away', async () => {
      // 10, 20 and 40 clicks on the first three days of a link. A new link: +20 %.
      //   mean 23.33, Sxy = 30, Sxx = 2: slope 15; Syy = 2100 - 3 * 23.33^2 = 466.67:
      //   fit 900 / (2 * 466.67) = 0.9643, change 14.464, level 23.33 + 14.464 = 37.80
      // The days to come: 45.03, 48.65, 50.45 ... 52.26, times 1.2: 54.04, 58.38, 60.54 ...
      // The limit is 1.5 * 40 = 60 a day, so each day from the third on is 60:
      //   54.04 + 58.38 + 5 * 60 = 412.4 and 54.04 + 58.38 + 28 * 60 = 1792.4
      // The same clicks used to be predicted as 47, 20907 and 751619276800.
      const link = await createLink(owner, {
        createdAt: new Date(Date.now() - 3 * DAY_MS - HOUR_MS),
      });
      await addClicks(link, [10, 20, 40]);

      const response = await request(app)
        .get(`/api/predictions/${link._id}`)
        .set('Authorization', owner.auth);

      expect(response.status).toBe(200);
      expect(response.body.data.prediction.predictedClicks).toEqual({
        next24Hours: 54,
        next7Days: 412,
        next30Days: 1792,
      });
    });

    it('estimates a link of less than three days from its total of clicks', async () => {
      // 50 clicks in two and a half days: 20 a day
      const link = await createLink(owner, {
        clicks: 50,
        createdAt: new Date(Date.now() - 2.5 * DAY_MS),
      });

      const response = await request(app)
        .get(`/api/predictions/${link._id}`)
        .set('Authorization', owner.auth);

      expect(response.status).toBe(200);
      expect(response.body.data.prediction).toEqual({
        linkId: String(link._id),
        predictedClicks: { next24Hours: 20, next7Days: 140, next30Days: 600 },
        ...TOO_YOUNG_PREDICTION,
      });
    });

    it('answers 404 for the link of another account', async () => {
      const theirs = await createLink(stranger);
      await addClicks(theirs, STEADY);

      const response = await request(app)
        .get(`/api/predictions/${theirs._id}`)
        .set('Authorization', owner.auth);

      expect(response.status).toBe(404);
      expect(response.body).toEqual({
        success: false,
        error: {
          code: 'NotFoundError',
          message: 'Link not found or you do not have permission',
        },
      });
    });

    it('answers 404 for a link that does not exist', async () => {
      const response = await request(app)
        .get(`/api/predictions/${new Types.ObjectId()}`)
        .set('Authorization', owner.auth);

      expect(response.status).toBe(404);
      expect(response.body.success).toBe(false);
    });

    it('answers 400 for an ID that is none', async () => {
      const response = await request(app)
        .get('/api/predictions/not-an-id')
        .set('Authorization', owner.auth);

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
    });
  });

  describe('POST /api/predictions/batch', () => {
    const batch = (body?: object) => {
      const call = request(app).post('/api/predictions/batch').set('Authorization', owner.auth);
      return body === undefined ? call : call.send(body);
    };

    it('predicts the links of the caller and leaves out all others', async () => {
      const steady = await createLink(owner);
      const unclicked = await createLink(owner);
      const theirs = await createLink(stranger);
      await addClicks(steady, STEADY);
      await addClicks(theirs, STEADY);

      const response = await batch({
        linkIds: [
          String(steady._id),
          String(theirs._id),
          String(new Types.ObjectId()),
          String(unclicked._id),
        ],
      });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        success: true,
        data: {
          predictions: {
            [String(steady._id)]: { linkId: String(steady._id), ...STEADY_PREDICTION },
            [String(unclicked._id)]: { linkId: String(unclicked._id), ...UNCLICKED_PREDICTION },
          },
        },
      });
    });

    it('answers an empty set when none of the links belongs to the caller', async () => {
      const theirs = await createLink(stranger);

      const response = await batch({ linkIds: [String(theirs._id)] });

      expect(response.status).toBe(200);
      expect(response.body.data.predictions).toEqual({});
    });

    it('predicts the first 20 links of a longer list', async () => {
      const links = [];
      for (let i = 0; i < 21; i++) {
        links.push(await createLink(owner));
      }
      const linkIds = links.map((link) => String(link._id));

      const response = await batch({ linkIds });

      expect(response.status).toBe(200);
      expect(Object.keys(response.body.data.predictions).sort()).toEqual(
        linkIds.slice(0, 20).sort()
      );
    });

    it.each([
      ['no body', undefined],
      ['no linkIds', {}],
      ['linkIds that is null', { linkIds: null }],
      ['linkIds that is a string', { linkIds: String(new Types.ObjectId()) }],
      ['linkIds that is an object', { linkIds: { 0: String(new Types.ObjectId()) } }],
      ['an empty list', { linkIds: [] }],
    ])('answers 400 for %s', async (_case, body) => {
      const response = await batch(body);

      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'linkIds array is required' },
      });
    });

    it.each([
      ['a string that is no ID', 'not-an-id'],
      ['a number', 123],
      ['a query operator', { $ne: null }],
      ['a list', [String(new Types.ObjectId())]],
    ])('answers 400 for a list containing %s', async (_case, entry) => {
      // The caller has links: an operator in place of an ID would match one of them
      const link = await createLink(owner);
      await addClicks(link, STEADY);

      const response = await batch({ linkIds: [String(link._id), entry] });

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
    });
  });

  describe('GET /api/predictions/trending', () => {
    const trending = (query: Record<string, string> = {}, account: Account = owner) =>
      request(app).get('/api/predictions/trending').query(query).set('Authorization', account.auth);

    it('lists the growing links of the caller, the fastest first', async () => {
      const growing = await createLink(owner);
      const growingFast = await createLink(owner);
      const flat = await createLink(owner);
      const theirs = await createLink(stranger);
      await addClicks(growing, GROWING);
      await addClicks(growingFast, GROWING_FAST);
      await addClicks(flat, [3, 3, 3, 3, 3, 3, 3]);
      await addClicks(theirs, GROWING_FAST);

      const response = await trending();

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        success: true,
        data: {
          trendingLinks: [
            { linkId: String(growingFast._id), growthRate: expect.closeTo(0.396, 3) },
            { linkId: String(growing._id), growthRate: expect.closeTo(0.0909, 4) },
          ],
        },
      });

      // The other account sees its own link only
      const theirResponse = await trending({}, stranger);
      expect(theirResponse.body.data.trendingLinks).toEqual([
        { linkId: String(theirs._id), growthRate: expect.closeTo(0.396, 3) },
      ]);
    });

    it('answers an empty list when nothing is growing', async () => {
      const flat = await createLink(owner);
      await addClicks(flat, [3, 3, 3, 3, 3, 3, 3]);

      const response = await trending();

      expect(response.status).toBe(200);
      expect(response.body.data.trendingLinks).toEqual([]);
    });

    it('returns 10 links by default, as many as asked for, and 50 at most', async () => {
      const links = [];
      for (let i = 0; i < 51; i++) {
        links.push(await createLink(owner));
      }
      // Clicks that rise over the week
      await Analytics.insertMany(links.flatMap((link) => clicksOf(link, [1, 2, 2, 3, 3, 4, 4])));

      expect((await trending()).body.data.trendingLinks).toHaveLength(10);
      expect((await trending({ limit: '1' })).body.data.trendingLinks).toHaveLength(1);
      expect((await trending({ limit: '20' })).body.data.trendingLinks).toHaveLength(20);
      expect((await trending({ limit: '50' })).body.data.trendingLinks).toHaveLength(50);
      expect((await trending({ limit: '500' })).body.data.trendingLinks).toHaveLength(50);
    });

    it.each([['abc'], ['0'], ['-1'], ['']])('answers 400 for limit "%s"', async (limit) => {
      const growing = await createLink(owner);
      const growingFast = await createLink(owner);
      await addClicks(growing, GROWING);
      await addClicks(growingFast, GROWING_FAST);

      const response = await trending({ limit });

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
    });
  });
});
