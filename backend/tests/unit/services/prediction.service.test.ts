import { Types } from 'mongoose';
import Analytics from '../../../src/models/analytics.model';
import Link, { ILinkDocument } from '../../../src/models/link.model';
import { predictionService } from '../../../src/services/prediction.service';
import { clearDatabase } from '../../helpers/db.helper';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The clock of every test stands still, so that the age of a link and the day of a click
 * are exact. The service counts days back from this moment: "0 days ago" is the last
 * 24 hours, "1 day ago" the 24 hours before those.
 */
const NOW = ((): number => {
  const today = new Date();
  return Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), 12);
})();
const daysAgo = (days: number): Date => new Date(NOW - days * DAY_MS);

/** Only the date is frozen: the database driver keeps its real timers */
const REAL_TIMERS = [
  'nextTick',
  'setImmediate',
  'clearImmediate',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'queueMicrotask',
  'performance',
  'hrtime',
] as const;

const owner = new Types.ObjectId();
const stranger = new Types.ObjectId();

let sequence = 0;

/**
 * A link that no factor applies to: exactly 7 days old, a short slug, no password,
 * no expiry, with a title, a description and a tag.
 */
const createLink = (overrides: Record<string, unknown> = {}): Promise<ILinkDocument> => {
  const slug = (overrides.slug as string | undefined) ?? `lnk${++sequence}`;
  return Link.create({
    slug,
    originalUrl: 'https://example.com/page',
    shortUrl: `http://localhost:5000/${slug}`,
    userId: owner,
    title: 'A title',
    description: 'A description',
    tags: ['news'],
    createdAt: daysAgo(7),
    ...overrides,
  });
};

/**
 * Clicks per day, oldest day first, on consecutive days, each in the middle of its day.
 * The last entry is the day `lastDayAgo` days ago: the last 24 hours unless told otherwise.
 */
const addClicks = async (link: ILinkDocument, perDay: number[], lastDayAgo = 0): Promise<void> => {
  const clicks = perDay.flatMap((count, index) => {
    const timestamp = daysAgo(lastDayAgo + perDay.length - 1 - index + 0.5);
    return Array.from({ length: count }, () => ({
      linkId: link._id,
      userId: link.userId,
      timestamp,
      ip: '203.0.113.7',
    }));
  });
  if (clicks.length > 0) {
    await Analytics.insertMany(clicks);
  }
};

/** A link that is as many days old as there are entries, with those clicks per day */
const linkWith = async (
  perDay: number[],
  overrides: Record<string, unknown> = {}
): Promise<ILinkDocument> => {
  const link = await createLink({ createdAt: daysAgo(perDay.length), ...overrides });
  await addClicks(link, perDay);
  return link;
};

const steady = (clicks: number, days: number): number[] =>
  Array.from({ length: days }, () => clicks);

const predict = async (link: ILinkDocument, userId: Types.ObjectId = owner) => {
  const prediction = await predictionService.predictClicks(String(link._id), String(userId));
  if (!prediction) {
    throw new Error('Expected a prediction');
  }
  return prediction;
};

const predictedFor = async (perDay: number[], overrides: Record<string, unknown> = {}) =>
  (await predict(await linkWith(perDay, overrides))).predictedClicks;

const INSUFFICIENT_DATA = {
  confidence: 0.15,
  trend: 'stable',
  factors: [{ name: 'Insufficient data', impact: 'neutral', weight: 0 }],
  recommendations: [
    'Continue using this link to gather more data for accurate predictions',
    'Share your link to start collecting click data',
  ],
};

const LOW_RECENT_ACTIVITY = { name: 'Low recent activity', impact: 'negative', weight: -0.2 };

const SHARE_ON_SOCIAL_MEDIA = 'Consider sharing your link on social media to boost traffic';
const UPDATE_TITLE = 'Update your link title and description to make it more engaging';
const GAINING_TRACTION =
  'Great job! Your link is gaining traction. Consider creating similar content';
const REMOVE_PASSWORD = 'Consider removing password protection to increase accessibility';
const PROMOTE_AGAIN = 'Your link has been inactive. Try promoting it again';
const EXTEND_EXPIRY = 'Extend the expiration date to continue tracking clicks';
const ADD_TITLE = 'Add a title and description to improve link preview';
const ADD_TAGS = 'Add tags to organize your link and improve tracking';

/*
 * How the expected numbers are computed. For the clicks y of the days t = 0 .. n-1:
 *
 *   mean   = sum(y) / n
 *   slope  = Sxy / Sxx           Sxy = sum((t - (n-1)/2) * y),  Sxx = n (n^2 - 1) / 12
 *   fit    = Sxy^2 / (Sxx * Syy) Syy = sum(y^2) - n * mean^2    (0 for a constant series)
 *   change = slope * fit         clicks a day gained or lost from one day to the next
 *   level  = mean + change * (n-1)/2
 *   day h  = level + change * (1 - 0.5^h)
 *
 * Each day is multiplied by (1 + the weights of the factors) and by the balance of the
 * days of the week, which is 1 when every day of the week occurs equally often in the
 * series. A day below 0 is 0, and a day above 1.5 times the best day of the series is cut
 * to that. As long as no day is cut, the days add up to
 *
 *   next 24 hours = level + change * 0.5
 *   next 7 days   = 7 * level + change * 6.0078      (6 + 1/128)
 *   next 30 days  = 30 * level + change * 29
 *
 * times the factors and the balance.
 */

describe('Prediction service', () => {
  beforeEach(async () => {
    await clearDatabase();
    jest.useFakeTimers({ now: NOW, doNotFake: [...REAL_TIMERS] });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  afterAll(clearDatabase);

  describe('predictClicks: whose link it is', () => {
    it('answers null for a link that does not exist', async () => {
      const unknown = String(new Types.ObjectId());
      expect(await predictionService.predictClicks(unknown, String(owner))).toBeNull();
    });

    it('rejects an ID that is none with the cast error that the API answers 400 for', async () => {
      await expect(
        predictionService.predictClicks('not-an-id', String(owner))
      ).rejects.toMatchObject({ name: 'CastError', path: '_id' });
    });

    it('answers null for the link of another account, whatever clicks it has', async () => {
      const theirs = await linkWith(steady(20, 7), { userId: stranger });

      expect(await predictionService.predictClicks(String(theirs._id), String(owner))).toBeNull();
      // The same link, asked for by its owner
      expect((await predict(theirs, stranger)).predictedClicks.next24Hours).toBe(20);
    });
  });

  describe('predictClicks: a link younger than three days', () => {
    it.each([
      // [total clicks of the link, age in days, expected clicks per day]
      ['no clicks yet: none are predicted', 0, 2, 0],
      ['7 clicks in 2 days: 3.5 a day, rounded up', 7, 2, 4],
      ['50 clicks in 2.5 days: 20 a day', 50, 2.5, 20],
      ['3 clicks in half a day: a link younger than a day counts as one day old', 3, 0.5, 3],
    ])('%s', async (_case, clicks, ageInDays, perDay) => {
      const link = await createLink({ clicks, createdAt: daysAgo(ageInDays) });

      expect(await predict(link)).toEqual({
        linkId: String(link._id),
        predictedClicks: { next24Hours: perDay, next7Days: perDay * 7, next30Days: perDay * 30 },
        ...INSUFFICIENT_DATA,
      });
    });

    it('is estimated from its total until it has three full days of history', async () => {
      // One millisecond short of three days old: 50 clicks / 3 days = 16.7 a day, rounded up
      const young = await createLink({ clicks: 50, createdAt: new Date(NOW - 3 * DAY_MS + 1) });
      await addClicks(young, [20, 20]);

      expect(await predict(young)).toMatchObject({
        predictedClicks: { next24Hours: 17, next7Days: 119, next30Days: 510 },
        ...INSUFFICIENT_DATA,
      });

      // Exactly three days old: its three days of 20 clicks are analysed (+20 % for a new link)
      const analysed = await predict(await linkWith([20, 20, 20], { clicks: 50 }));
      expect(analysed.predictedClicks).toEqual({
        next24Hours: 24,
        next7Days: 168,
        next30Days: 720,
      });
      expect(analysed.factors).toEqual([{ name: 'New link', impact: 'positive', weight: 0.2 }]);
    });
  });

  describe('predictClicks: the days it counts', () => {
    it('counts a day without clicks as a day with none', async () => {
      // 5 clicks on three of seven days: 15 / 7 = 2.14 a day, not 5.
      // The days mirror each other, so there is no slope: 2.14, 15.0, 64.3
      expect(await predictedFor([5, 0, 0, 5, 0, 0, 5])).toEqual({
        next24Hours: 2,
        next7Days: 15,
        next30Days: 64,
      });
    });

    it('looks at the last 30 days only', async () => {
      const link = await createLink({ createdAt: daysAgo(60) });
      await addClicks(link, steady(1, 30));
      // The 24 hours before the window: these would raise the first day to 51
      await addClicks(link, [50], 30);

      const prediction = await predict(link);

      expect(prediction.predictedClicks).toEqual({ next24Hours: 1, next7Days: 7, next30Days: 30 });
      // 30 of 30 days of history, and traffic that does not vary: 0.5 + 0.3
      expect(prediction.confidence).toBeCloseTo(0.8, 10);
    });

    it('takes the age of a link without a creation date from its ID', async () => {
      // The ID says that it was generated 7 days ago. Without it, the link would count
      // as created just now, and its 140 clicks as those of one day.
      const link = await linkWith(steady(20, 7), {
        _id: Types.ObjectId.createFromTime((NOW - 7 * DAY_MS) / 1000),
        clicks: 140,
      });
      await Link.collection.updateOne({ _id: link._id }, { $unset: { createdAt: '' } });

      expect(await predict(link)).toMatchObject({
        predictedClicks: { next24Hours: 20, next7Days: 140, next30Days: 600 },
        factors: [],
      });
    });

    it('leaves out the first, incomplete day of a link', async () => {
      // 7.5 days old: seven full days, and 100 clicks in the half day before them
      const link = await createLink({ createdAt: daysAgo(7.5) });
      await addClicks(link, steady(20, 7));
      await Analytics.insertMany(
        Array.from({ length: 100 }, () => ({
          linkId: link._id,
          userId: owner,
          timestamp: daysAgo(7.25),
          ip: '203.0.113.7',
        }))
      );

      expect((await predict(link)).predictedClicks).toEqual({
        next24Hours: 20,
        next7Days: 140,
        next30Days: 600,
      });
    });
  });

  describe('predictClicks: the forecast', () => {
    it.each([
      [
        '3 clicks a day for a week',
        steady(3, 7),
        { next24Hours: 3, next7Days: 21, next30Days: 90 },
      ],
      [
        '20 clicks a day for a week',
        steady(20, 7),
        { next24Hours: 20, next7Days: 140, next30Days: 600 },
      ],
      [
        '1 click a day for 30 days',
        steady(1, 30),
        { next24Hours: 1, next7Days: 7, next30Days: 30 },
      ],
    ])('projects %s unchanged', async (_case, perDay, expected) => {
      expect(await predictedFor(perDay)).toEqual(expected);
    });

    it('answers a steady week in full', async () => {
      const link = await linkWith(steady(20, 7));

      expect(await predict(link)).toEqual({
        linkId: String(link._id),
        predictedClicks: { next24Hours: 20, next7Days: 140, next30Days: 600 },
        // 7 of 30 days of history: 7 / 30 * 0.5, plus 0.3 for traffic that does not vary
        confidence: expect.closeTo(0.4167, 4),
        trend: 'stable',
        factors: [],
        recommendations: [],
      });
    });

    describe('20 clicks on each of three scattered days of a month', () => {
      const scattered = async (days: number[]) => {
        const link = await createLink({ createdAt: daysAgo(30) });
        for (const day of days) {
          await addClicks(link, [20], day);
        }
        return predict(link);
      };

      it('predicts 60 for the next 30 days when they are different days of the week', async () => {
        // mean 60 / 30 = 2 a day. Days t = 3, 14, 25 of 0..29:
        //   Sxy = 20 * (-11.5 - 0.5 + 10.5) = -30, Sxx = 2247.5, Syy = 1200 - 120 = 1080
        //   slope -0.0133, fit 900 / (2247.5 * 1080) = 0.0004: the change is nil
        //   level 1.9999 -> 2.00 a day, 14.00 a week, 60.00 in 30 days
        const prediction = await scattered([26, 15, 4]);

        expect(prediction).toMatchObject({
          predictedClicks: { next24Hours: 2, next7Days: 14, next30Days: 60 },
          trend: 'stable',
          factors: [],
        });
        // A full window, but traffic that varies more than its mean: 0.5 + 0
        expect(prediction.confidence).toBeCloseTo(0.5, 10);
      });

      it('predicts 51 when they are the same day of the week', async () => {
        // 29, 15 and 1 days ago are one day of the week, which the window holds 5 times:
        // it averages 60 / 5 = 12 clicks, the six others 0. A week has one of each, so it
        // brings 12 clicks where 7 * 2 were assumed: 12 / 14 = 0.857 of the numbers above.
        //   2.00 * 0.857 = 1.71, 14.00 * 0.857 = 12.00, 60.00 * 0.857 = 51.43
        const prediction = await scattered([29, 15, 1]);

        expect(prediction.predictedClicks).toEqual({
          next24Hours: 2,
          next7Days: 12,
          next30Days: 51,
        });
      });
    });

    describe('a link whose clicks double every day for a week', () => {
      const DOUBLING = [1, 2, 4, 8, 16, 32, 64];

      it('is predicted to gain, but not to go on doubling', async () => {
        // mean 127 / 7 = 18.143
        // Sxy = -3 - 4 - 4 + 16 + 64 + 192 = 261, Sxx = 28: slope 9.3214
        // Syy = 5461 - 7 * 18.143^2 = 3156.857: fit 261^2 / (28 * 3156.857) = 0.77067
        // change 9.3214 * 0.77067 = 7.1837, level 18.143 + 3 * 7.1837 = 39.694
        //   39.694 + 7.1837 * 0.5        =   43.29
        //   7 * 39.694 + 7.1837 * 6.0078 =  321.02
        //   30 * 39.694 + 7.1837 * 29    = 1399.15
        const prediction = await predict(await linkWith(DOUBLING));

        expect(prediction.predictedClicks).toEqual({
          next24Hours: 43,
          next7Days: 321,
          next30Days: 1399,
        });
        expect(prediction.trend).toBe('growing');
        expect(prediction.recommendations).toEqual([GAINING_TRACTION]);
      });

      it('is predicted more than a link with as many clicks spread evenly', async () => {
        // 19 a day is 133 clicks in the week, where the doubling link had 127
        expect(await predictedFor(steady(19, 7))).toEqual({
          next24Hours: 19,
          next7Days: 133,
          next30Days: 570,
        });
        expect((await predictedFor(DOUBLING)).next30Days).toBeGreaterThan(570);
      });
    });

    it('cuts each day of a forecast at 1.5 times the best day of the window', async () => {
      // A new link going 20, 40, 60: a straight line, so the fit is 1 and the change 20.
      // level 60; the days to come would be 70, 75, 77.5 ... 80, times 1.2 for a new
      // link: 84, 90, 93 ... 96. The limit is 1.5 * 60 = 90 a day, so the first day
      // stays as it is and each of the others is 90.
      const prediction = await predict(await linkWith([20, 40, 60]));

      expect(prediction.factors).toEqual([{ name: 'New link', impact: 'positive', weight: 0.2 }]);
      expect(prediction.predictedClicks).toEqual({
        next24Hours: 84,
        next7Days: 84 + 6 * 90,
        next30Days: 84 + 29 * 90,
      });
    });

    it('rounds a forecast at the limit down, not over it', async () => {
      // A new link going 1, 2, 3 with a branded slug: level 3, change 1, times 1.3.
      // The days to come would be 4.55, 4.88, 5.04 ...: all above the limit of 4.5.
      expect(await predictedFor([1, 2, 3], { slug: 'brand-33333' })).toEqual({
        next24Hours: 4,
        next7Days: 31,
        next30Days: 135,
      });
    });

    it.each([
      ['one busy day after two silent ones', [0, 0, 100], {}],
      ['a jump that holds', [0, 100, 100], {}],
      ['tenfold every day', [1, 10, 100], {}],
      ['tenfold every day, with a branded slug', [1, 10, 100], { slug: 'brand-11111' }],
      ['one busy day after five silent ones', [0, 0, 0, 0, 0, 50], {}],
      ['one busy day after a silent month', [...steady(0, 29), 50], {}],
      // 1.5 times 3 is 4.5 a day: neither 5 the next day nor 32 (31.5) in a week
      ['an odd best day, with a branded slug', [1, 2, 3], { slug: 'brand-22222' }],
    ])('never predicts more than 1.5 times the best day: %s', async (_case, perDay, overrides) => {
      const best = Math.max(...perDay);

      const predicted = await predictedFor(perDay, overrides);

      expect(predicted.next24Hours).toBeLessThanOrEqual(1.5 * best);
      expect(predicted.next7Days).toBeLessThanOrEqual(7 * 1.5 * best);
      expect(predicted.next30Days).toBeLessThanOrEqual(30 * 1.5 * best);
      for (const clicks of Object.values(predicted)) {
        expect(Number.isInteger(clicks)).toBe(true);
        expect(clicks).toBeGreaterThanOrEqual(0);
      }
    });

    describe('a link that loses 10 clicks every day', () => {
      const FALLING = [70, 60, 50, 40, 30, 20, 10];

      it('is predicted to fade out, never below nothing', async () => {
        // mean 40, a straight line: slope -10, fit 1, level 40 - 3 * 10 = 10.
        // Day h: 10 - 10 * (1 - 0.5^h) = 10 * 0.5^h: 5, 2.5, 1.25 ...
        // which add up to 9.92 in 7 days and to 10.00 in 30 days.
        const prediction = await predict(await linkWith(FALLING));

        expect(prediction.predictedClicks).toEqual({
          next24Hours: 5,
          next7Days: 10,
          next30Days: 10,
        });
        expect(prediction.trend).toBe('declining');
        expect(prediction.recommendations).toEqual([SHARE_ON_SOCIAL_MEDIA, UPDATE_TITLE]);
      });

      it('is predicted less than a link with the same clicks spread evenly', async () => {
        // 280 clicks in the week either way
        expect(await predictedFor(steady(40, 7))).toEqual({
          next24Hours: 40,
          next7Days: 280,
          next30Days: 1200,
        });
        expect((await predictedFor(FALLING)).next30Days).toBeLessThan(1200);
      });
    });

    it('predicts nothing, not less, for a link whose clicks have stopped', async () => {
      // mean 120 / 7 = 17.14, Sxy = -180 - 80 - 20 = -280: slope -10
      // Syy = 5600 - 7 * 17.14^2 = 3542.86: fit 280^2 / (28 * 3542.86) = 0.79
      // change -7.90, level 17.14 - 3 * 7.90 = -6.57: below 0 on every day to come
      expect(await predictedFor([60, 40, 20, 0, 0, 0, 0])).toEqual({
        next24Hours: 0,
        next7Days: 0,
        next30Days: 0,
      });
    });

    it('predicts nothing for a link that was never clicked', async () => {
      const link = await createLink({ createdAt: daysAgo(10) });

      expect(await predict(link)).toEqual({
        linkId: String(link._id),
        predictedClicks: { next24Hours: 0, next7Days: 0, next30Days: 0 },
        // 10 of 30 days of history: 10 / 30 * 0.5, plus 0.3 for traffic that does not vary
        confidence: expect.closeTo(0.4667, 4),
        trend: 'stable',
        factors: [LOW_RECENT_ACTIVITY],
        recommendations: [PROMOTE_AGAIN],
      });
    });

    it('predicts nothing for a link of five days that was never clicked', async () => {
      const link = await createLink({ createdAt: daysAgo(5) });

      const prediction = await predict(link);

      expect(prediction.predictedClicks).toEqual({ next24Hours: 0, next7Days: 0, next30Days: 0 });
      // Too young to have been a week without a click
      expect(prediction.factors).toEqual([{ name: 'New link', impact: 'positive', weight: 0.2 }]);
      expect(prediction.recommendations).toEqual([]);
    });

    it('is not dragged down by a busy first day', async () => {
      // 100 clicks on the first of ten days, 10 on each day since.
      // mean 19, Sxy = 90 * -4.5 = -405, Sxx = 82.5: slope -4.909
      // Syy = 10900 - 10 * 361 = 7290: fit 405^2 / (82.5 * 7290) = 0.2727
      // change -1.3388, level 19 - 4.5 * 1.3388 = 12.975
      //   12.975 - 1.3388 * 0.5         =  12.306
      //   7 * 12.975 - 1.3388 * 6.0078  =  82.783
      //   30 * 12.975 - 1.3388 * 29     = 350.430
      // Days of the week: the day of the busy one occurs twice and averages 55, the six
      // others average 10. A week brings 115 clicks where 7 * 19 were assumed: 0.8647.
      //   12.306 * 0.8647 = 10.64, 82.783 * 0.8647 = 71.58, 350.430 * 0.8647 = 303.00
      expect(await predictedFor([100, ...steady(10, 9)])).toEqual({
        next24Hours: 11,
        next7Days: 72,
        next30Days: 303,
      });
    });

    it('balances the days of the week', async () => {
      // 20 clicks on one day of the week, which the eight days hold twice.
      // mean 40 / 8 = 5, and the two days mirror each other: no slope.
      // That day of the week averages 20, the six others 0: a week brings 20 clicks
      // where 7 * 5 were assumed, 0.5714 of them.
      //   5 * 0.5714 = 2.86, 35 * 0.5714 = 20.00, 150 * 0.5714 = 85.71
      expect(await predictedFor([20, 0, 0, 0, 0, 0, 0, 20])).toEqual({
        next24Hours: 3,
        next7Days: 20,
        next30Days: 86,
      });
    });
  });

  describe('predictClicks: trend', () => {
    // What the fitted line gains over half the series, in percent of an average day.
    // A straight line of 7 days gaining 1 click a day: 3.5 / mean.
    it.each([
      ['3.5 / 34 = 10.3 % up', [31, 32, 33, 34, 35, 36, 37], 'growing', [GAINING_TRACTION]],
      ['3.5 / 36 = 9.7 % up', [33, 34, 35, 36, 37, 38, 39], 'stable', []],
      ['3.5 / 36 = 9.7 % down', [39, 38, 37, 36, 35, 34, 33], 'stable', []],
      [
        '3.5 / 34 = 10.3 % down',
        [37, 36, 35, 34, 33, 32, 31],
        'declining',
        [SHARE_ON_SOCIAL_MEDIA, UPDATE_TITLE],
      ],
      // Six days are too few to call a trend, however steep
      ['doubling every day for six days', [1, 2, 4, 8, 16, 32], 'stable', []],
      // Mirrored days have no slope at all
      ['clicks on mirrored days only', [5, 0, 0, 5, 0, 0, 5], 'stable', []],
    ])('%s: %j is %s', async (_case, perDay, trend, recommendations) => {
      const prediction = await predict(await linkWith(perDay));

      expect(prediction.trend).toBe(trend);
      expect(prediction.recommendations).toEqual(recommendations);
    });

    it('calls a first busy day after a silent week growing', async () => {
      // mean 1, Sxy = 3 * 7 = 21, Sxx = 28: slope 0.75; Syy = 49 - 7 = 42: fit 0.375
      // change 0.28125, level 1 + 3 * 0.28125 = 1.84375
      //   1.84375 + 0.28125 * 0.5       =  1.98
      //   7 * 1.84375 + 0.28125 * 6.008 = 14.60
      //   30 * 1.84375 + 0.28125 * 29   = 63.47
      const prediction = await predict(await linkWith([0, 0, 0, 0, 0, 0, 7]));

      expect(prediction.trend).toBe('growing');
      expect(prediction.predictedClicks).toEqual({
        next24Hours: 2,
        next7Days: 15,
        next30Days: 63,
      });
    });
  });

  describe('predictClicks: factors', () => {
    const scaled = (base: number) => ({
      next24Hours: base,
      next7Days: base * 7,
      next30Days: base * 30,
    });

    // Every case has 20 clicks on each full day of the link: 20 / 140 / 600 without a factor
    it.each([
      [
        'a link created less than 7 days ago: +20 %',
        { createdAt: new Date(NOW - 7 * DAY_MS + 1) },
        [{ name: 'New link', impact: 'positive', weight: 0.2 }],
        24,
        [],
      ],
      ['a link created exactly 7 days ago', { createdAt: daysAgo(7) }, [], 20, []],
      ['a link created exactly 90 days ago', { createdAt: daysAgo(90) }, [], 20, []],
      [
        'a link created more than 90 days ago: +5 %',
        { createdAt: new Date(NOW - 90 * DAY_MS - 1) },
        [{ name: 'Mature link', impact: 'neutral', weight: 0.05 }],
        21,
        [],
      ],
      [
        'a slug of 11 characters: +10 %',
        { slug: 'brand-12345' },
        [{ name: 'Custom branded slug', impact: 'positive', weight: 0.1 }],
        22,
        [],
      ],
      ['a slug of 10 characters', { slug: 'brand-1234' }, [], 20, []],
      [
        'a password: -15 %',
        { password: 'open-sesame' },
        [{ name: 'Password protected', impact: 'negative', weight: -0.15 }],
        17,
        [REMOVE_PASSWORD],
      ],
      [
        'an expiry less than 7 days away: -10 %',
        { expiresAt: new Date(NOW + 7 * DAY_MS - 1) },
        [{ name: 'Expiring soon', impact: 'negative', weight: -0.1 }],
        18,
        [EXTEND_EXPIRY],
      ],
      ['an expiry exactly 7 days away', { expiresAt: new Date(NOW + 7 * DAY_MS) }, [], 20, []],
      [
        'everything at once: +20 % +10 % -15 % -10 %',
        {
          createdAt: daysAgo(5),
          slug: 'brand-67890',
          password: 'open-sesame',
          expiresAt: new Date(NOW + DAY_MS),
        },
        [
          { name: 'New link', impact: 'positive', weight: 0.2 },
          { name: 'Custom branded slug', impact: 'positive', weight: 0.1 },
          { name: 'Password protected', impact: 'negative', weight: -0.15 },
          { name: 'Expiring soon', impact: 'negative', weight: -0.1 },
        ],
        21,
        [REMOVE_PASSWORD, EXTEND_EXPIRY],
      ],
    ])('%s', async (_case, overrides, factors, base, recommendations) => {
      const link = await createLink(overrides);
      const fullDays = Math.min(30, Math.floor((NOW - link.createdAt!.getTime()) / DAY_MS));
      await addClicks(link, steady(20, fullDays));

      const prediction = await predict(link);

      expect(prediction.factors).toEqual(factors);
      expect(prediction.predictedClicks).toEqual(scaled(base));
      expect(prediction.recommendations).toEqual(recommendations);
    });

    // A link of 28 days with 70 clicks on each of two days that mirror each other:
    // mean 140 / 28 = 5 a day, no slope, every day of the week four times.
    it.each([
      ['6 days ago: within the last 7 days', [6, 21], [], 5, []],
      [
        '7 days ago: a week without a click, -20 %',
        [7, 20],
        [LOW_RECENT_ACTIVITY],
        4,
        [PROMOTE_AGAIN],
      ],
    ])('the last click %s', async (_case, days, factors, base, recommendations) => {
      const link = await createLink({ createdAt: daysAgo(28) });
      for (const day of days) {
        await addClicks(link, [70], day);
      }

      const prediction = await predict(link);

      expect(prediction.factors).toEqual(factors);
      expect(prediction.predictedClicks).toEqual(scaled(base));
      expect(prediction.recommendations).toEqual(recommendations);
    });
  });

  describe('predictClicks: confidence', () => {
    it('is lower for traffic that varies', async () => {
      // Mean 20, standard deviation sqrt(200 / 3) = 8.165, so the variation is 0.408.
      // 3 / 30 * 0.5 + (1 - 0.408) * 0.3 = 0.05 + 0.1775
      expect((await predict(await linkWith([10, 20, 30]))).confidence).toBeCloseTo(0.2275, 4);
    });

    it('is never below 0.1', async () => {
      // The standard deviation (13.7) exceeds the mean (10.7): only 3 / 30 * 0.5 = 0.05 is left
      expect((await predict(await linkWith([1, 1, 30]))).confidence).toBe(0.1);
    });

    it('reaches 0.8 for a steady click on each of 30 days', async () => {
      // 30 / 30 * 0.5 + 0.3
      expect((await predict(await linkWith(steady(1, 30)))).confidence).toBeCloseTo(0.8, 10);
    });
  });

  describe('predictClicks: recommendations', () => {
    it.each([
      ['no title', { title: undefined }],
      ['no description', { description: undefined }],
    ])('asks for a title and a description when there is %s', async (_case, overrides) => {
      const link = await linkWith(steady(20, 7), overrides);

      expect((await predict(link)).recommendations).toEqual([ADD_TITLE]);
    });

    it('asks for tags when there are none', async () => {
      const link = await linkWith(steady(20, 7), { tags: [] });

      expect((await predict(link)).recommendations).toEqual([ADD_TAGS]);
    });

    it('gives five recommendations at most, the first ones', async () => {
      // A week of 20 clicks a day, then a week of none: declining and inactive
      const link = await linkWith([...steady(20, 7), ...steady(0, 7)], {
        title: undefined,
        tags: [],
        expiresAt: new Date(NOW + DAY_MS),
      });

      const prediction = await predict(link);

      expect(prediction.trend).toBe('declining');
      expect(prediction.factors.map((factor) => factor.name)).toEqual([
        'Expiring soon',
        'Low recent activity',
      ]);
      // The sixth, to add tags, is left out
      expect(prediction.recommendations).toEqual([
        SHARE_ON_SOCIAL_MEDIA,
        UPDATE_TITLE,
        EXTEND_EXPIRY,
        PROMOTE_AGAIN,
        ADD_TITLE,
      ]);
    });
  });

  describe('predictMultipleLinks', () => {
    it('predicts the links of the account and leaves the others out', async () => {
      const unclicked = await createLink();
      const steadyLink = await linkWith(steady(20, 7));
      const theirs = await linkWith(steady(20, 7), { userId: stranger });
      const unknown = String(new Types.ObjectId());

      const predictions = await predictionService.predictMultipleLinks(
        [String(unclicked._id), String(steadyLink._id), String(theirs._id), unknown],
        String(owner)
      );

      expect([...predictions.keys()].sort()).toEqual(
        [String(unclicked._id), String(steadyLink._id)].sort()
      );
      expect(predictions.get(String(unclicked._id))).toMatchObject({
        linkId: String(unclicked._id),
        predictedClicks: { next24Hours: 0, next7Days: 0, next30Days: 0 },
        factors: [LOW_RECENT_ACTIVITY],
      });
      expect(predictions.get(String(steadyLink._id))).toMatchObject({
        linkId: String(steadyLink._id),
        predictedClicks: { next24Hours: 20, next7Days: 140, next30Days: 600 },
        factors: [],
      });
    });

    it('answers an empty map for an empty list', async () => {
      const predictions = await predictionService.predictMultipleLinks([], String(owner));
      expect(predictions.size).toBe(0);
    });
  });

  describe('getTrendingLinks', () => {
    // The growth rate is the change per day as a share of an average day (see above):
    //   doubling:        7.1837 / 18.143 = 0.3960
    //   after silence:   0.28125 / 1     = 0.28125
    //   one more a day:  slope 1, fit 1, mean 11: 1 / 11 = 0.0909
    const DOUBLING = [1, 2, 4, 8, 16, 32, 64];
    const AFTER_SILENCE = [0, 0, 0, 0, 0, 0, 7];
    const ONE_MORE_A_DAY = [8, 9, 10, 11, 12, 13, 14];

    it('lists the links whose recent days are above their earlier ones, the fastest first', async () => {
      const oneMoreADay = await linkWith(ONE_MORE_A_DAY);
      const afterSilence = await linkWith(AFTER_SILENCE);
      const doubling = await linkWith(DOUBLING);
      await linkWith(steady(3, 7));
      await linkWith([14, 13, 12, 11, 10, 9, 8]);
      await createLink();
      // Too young by a day, switched off, and somebody else's
      await linkWith(DOUBLING.slice(1));
      await linkWith(DOUBLING, { isActive: false });
      await linkWith(DOUBLING, { userId: stranger });

      const trending = await predictionService.getTrendingLinks(String(owner));

      expect(trending).toEqual([
        { linkId: String(doubling._id), growthRate: expect.closeTo(0.396, 3) },
        { linkId: String(afterSilence._id), growthRate: expect.closeTo(0.28125, 10) },
        { linkId: String(oneMoreADay._id), growthRate: expect.closeTo(0.0909, 4) },
      ]);
      for (const { growthRate } of trending) {
        expect(Number.isFinite(growthRate)).toBe(true);
      }
    });

    it('takes a click after a silent day neither for a jump nor a silent day for a collapse', async () => {
      // Clicks on every other day. From 0 to 3 is not growth of 200 % (nor of infinity),
      // from 3 to 0 not a loss of 100 %: over the eight days the clicks hardly change.
      //   mean 1.5, Sxy = 3 * (-2.5 - 0.5 + 1.5 + 3.5) = 6, Sxx = 42: slope 0.1429
      //   Syy = 36 - 8 * 2.25 = 18: fit 36 / (42 * 18) = 0.0476
      //   change 0.0068, as a share of 1.5 clicks a day: 0.0045
      const onAndOff = await linkWith([0, 3, 0, 3, 0, 3, 0, 3]);
      // The same days the other way round end on a silent day: -0.0045, not trending
      await linkWith([3, 0, 3, 0, 3, 0, 3, 0]);
      // From 0 to 0 is no growth
      await linkWith(steady(0, 8));

      const trending = await predictionService.getTrendingLinks(String(owner));

      expect(trending).toEqual([
        { linkId: String(onAndOff._id), growthRate: expect.closeTo(0.004535, 6) },
      ]);
    });

    it('returns no more links than asked for', async () => {
      await linkWith(ONE_MORE_A_DAY);
      const doubling = await linkWith(DOUBLING);

      expect(await predictionService.getTrendingLinks(String(owner), 1)).toEqual([
        { linkId: String(doubling._id), growthRate: expect.closeTo(0.396, 3) },
      ]);
    });

    it('answers an empty list for an account without links', async () => {
      expect(await predictionService.getTrendingLinks(String(owner))).toEqual([]);
    });
  });
});
