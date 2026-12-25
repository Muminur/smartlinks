import express, { Request, RequestHandler, Response } from 'express';
import request from 'supertest';
import { logger } from '../../../src/utils/logger';
import Joi from 'joi';
import { validateRequest } from '../../../src/middleware/validateRequest';
import {
  validateCompareLinksQuery,
  validateDateRangeQuery,
  validateLinkAnalyticsQuery,
  validatePaginationQuery,
  validateTimelineQuery,
} from '../../../src/middleware/analytics.validation';
import { errorHandler } from '../../../src/middleware/errorMiddleware';

// A real server: Express 5 only makes req.query a getter on real requests
const appWith = (validator: RequestHandler) => {
  const app = express();
  app.use(express.json());
  app.all('/', validator, (req: Request, res: Response) => {
    const startDate: unknown = req.query.startDate;
    res.json({
      query: req.query,
      startIsDate: startDate instanceof Date,
      body: req.body,
    });
  });
  app.use(errorHandler);
  return app;
};

const id = '507f1f77bcf86cd799439011';
const start = '2026-01-01T00:00:00.000Z';
const end = '2026-02-01T00:00:00.000Z';

describe('query validation on real Express 5 requests', () => {
  it.each([
    ['validateDateRangeQuery', validateDateRangeQuery, { page: 1, limit: 100 }],
    ['validateLinkAnalyticsQuery', validateLinkAnalyticsQuery, { page: 1, limit: 100 }],
    ['validateTimelineQuery', validateTimelineQuery, { period: 'day' }],
  ] as const)('%s exposes defaults and converted values', async (_name, validator, defaults) => {
    const response = await request(appWith(validator))
      .get('/')
      .query({ startDate: '2026-01-01', endDate: end, unknown: 'x' })
      .expect(200);
    expect(response.body.query).toEqual({ ...defaults, startDate: start, endDate: end });
    expect(response.body.startIsDate).toBe(true);
  });

  it('validateCompareLinksQuery exposes linkIds as an array', async () => {
    const response = await request(appWith(validateCompareLinksQuery))
      .get('/')
      .query({ linkIds: `${id}, ${id}` })
      .expect(200);
    expect(response.body.query).toEqual({ linkIds: [id, id] });
  });

  it('validatePaginationQuery converts numbers', async () => {
    const response = await request(appWith(validatePaginationQuery)).get('/?page=3').expect(200);
    expect(response.body.query).toEqual({ page: 3, limit: 100 });
  });

  it('validateRequest converts, defaults and strips the query', async () => {
    const app = appWith(
      validateRequest({ query: Joi.object({ page: Joi.number().min(1), limit: Joi.number().default(10) }) })
    );
    const response = await request(app).get('/?page=2&unknown=x').expect(200);
    expect(response.body.query).toEqual({ page: 2, limit: 10 });
    await request(app).get('/?page=0').expect(400);
  });

  it('still rejects invalid values with 400', async () => {
    await request(appWith(validateTimelineQuery)).get('/?period=decade').expect(400);
    await request(appWith(validateDateRangeQuery)).get('/?startDate=nope').expect(400);
    await request(appWith(validateCompareLinksQuery)).get('/').expect(400);
  });
});

describe('invalid date ranges', () => {
  it.each([
    ['validateDateRangeQuery', validateDateRangeQuery, { startDate: end, endDate: start }],
    ['validateLinkAnalyticsQuery', validateLinkAnalyticsQuery, { startDate: end, endDate: start }],
    ['validateTimelineQuery', validateTimelineQuery, { startDate: end, endDate: start }],
    ['validateCompareLinksQuery', validateCompareLinksQuery, { linkIds: 'nope' }],
  ] as const)('%s leaves logging to the error handler', async (_name, validator, query) => {
    await request(appWith(validator)).get('/').query(query).expect(400);
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['validateDateRangeQuery', validateDateRangeQuery, '2020-01-01'],
    ['validateLinkAnalyticsQuery', validateLinkAnalyticsQuery, '2020-01-01'],
    ['validateTimelineQuery', validateTimelineQuery, '2020-01-01'],
  ] as const)('%s explains what is wrong', async (_name, validator, longAgo) => {
    const app = appWith(validator);
    const reversed = await request(app).get('/').query({ startDate: end, endDate: start }).expect(400);
    expect(reversed.body.error.message).toBe('Start date must be before end date');
    const tooLong = await request(app).get('/').query({ startDate: longAgo, endDate: start }).expect(400);
    expect(tooLong.body.error.message).toMatch(/^Date range .*cannot exceed/);
  });

  it('validateCompareLinksQuery explains a bad ID list', async () => {
    const app = appWith(validateCompareLinksQuery);
    const badId = await request(app).get('/?linkIds=nope').expect(400);
    expect(badId.body.error.message).toBe('Invalid link ID format: nope');
    const tooMany = await request(app).get('/').query({ linkIds: Array(11).fill(id).join(',') }).expect(400);
    expect(tooMany.body.error.message).toBe('Must provide between 1 and 10 link IDs');
  });
});

describe('requests without a body', () => {
  // Express 5 leaves req.body undefined, which an object schema accepts
  const schema = Joi.object({ email: Joi.string().required() });

  it.each([
    ['a single schema', validateRequest(schema)],
    ['a schemas object', validateRequest({ body: schema })],
  ])('are rejected with 400 by %s', async (_name, validator) => {
    const response = await request(appWith(validator)).post('/').expect(400);
    expect(response.body.error.message).toContain('email');
  });

  it('still get the defaults of an optional body', async () => {
    const validator = validateRequest({ body: Joi.object({ hard: Joi.boolean().default(false) }) });
    const response = await request(appWith(validator)).post('/').expect(200);
    expect(response.body.body).toEqual({ hard: false });
  });
});
