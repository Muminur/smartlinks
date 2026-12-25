import express from 'express';
import request from 'supertest';
import { NextFunction, Request, Response } from 'express';
import { errorHandler } from '../../../src/middleware/errorMiddleware';

// The real router and validators; only authentication and the handlers are stubbed
jest.mock('../../../src/middleware/auth.middleware', () => ({
  authenticateToken: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
jest.mock('../../../src/controllers/link.controller', () => {
  const reached = (req: Request, res: Response) => res.json({ reached: true, body: req.body });
  return new Proxy({}, { get: (_target, name) => (name === '__esModule' ? true : reached) });
});
jest.mock('../../../src/middleware/rateLimiter', () => ({
  createLinkLimiterForGuests: (_req: Request, _res: Response, next: NextFunction) => next(),
}));

import linkRoutes from '../../../src/routes/link.routes';
import { shortenUrlSchema } from '../../../src/middleware/link.validation';

const app = express();
app.use(express.json());
app.use('/links', linkRoutes);
app.use(errorHandler);

const future = new Date(Date.now() + 86400000).toISOString();
const past = '2020-01-01T00:00:00.000Z';
const base = { originalUrl: 'https://example.com' };
const update = '/links/507f1f77bcf86cd799439011';

const invalidOptions: Array<[string, Record<string, unknown>, RegExp]> = [
  ['expiresAt in the past', { expiresAt: past }, /future/i],
  ['expiresAt not a date', { expiresAt: 'tomorrow' }, /ISO/],
  ['expiresAt not ISO', { expiresAt: '12/31/2099' }, /ISO/],
  ['maxClicks 0', { maxClicks: 0 }, /at least 1/],
  ['maxClicks negative', { maxClicks: -5 }, /at least 1/],
  ['maxClicks fractional', { maxClicks: 1.5 }, /integer/],
  ['maxClicks too large', { maxClicks: 1000001 }, /1,000,000/],
];

describe('link route validation', () => {
  describe.each(['/links/shorten', '/links/public/shorten'])('POST %s', (path) => {
    it.each([
      ...invalidOptions,
      ['password too short', { password: 'abc' }, /at least 4/],
      ['password too long', { password: 'x'.repeat(51) }, /50/],
      ['slug with an underscore', { customSlug: 'my_slug' }, /slug/i],
    ] as typeof invalidOptions)('rejects %s', async (_name, options, message) => {
      const response = await request(app).post(path).send({ ...base, ...options }).expect(400);
      expect(response.body.error.message).toMatch(message);
    });

    it('accepts valid options', async () => {
      await request(app)
        .post(path)
        .send({ ...base, expiresAt: future, maxClicks: 100, password: 'secret', customSlug: 'my-slug' })
        .expect(200);
    });

    it('does not make up a domain', async () => {
      const response = await request(app).post(path).send(base).expect(200);
      expect(response.body.reached).toBe(true);
      expect(response.body.body.domain).toBeUndefined();
      expect(shortenUrlSchema.validate(base).value.domain).toBeUndefined();
    });

    it.each(['go.example.com', 'example.co.uk', 'Go.Example.com', 'xn--bcher-kva.example'])(
      'accepts the domain %s',
      async (domain) => {
        await request(app).post(path).send({ ...base, domain }).expect(200);
        expect(shortenUrlSchema.validate({ ...base, domain }).value.domain).toBe(domain.toLowerCase());
      }
    );

    it.each([
      'localhost',
      '127.0.0.1',
      '::1',
      'example.com:8080',
      'https://example.com',
      'example.com/path',
      'user@example.com',
      '*.example.com',
      '-a.example.com',
      'a..example.com',
      'bücher.example',
      `${'a'.repeat(63)}.`.repeat(4) + 'com',
    ])('rejects the domain %s', async (domain) => {
      const response = await request(app).post(path).send({ ...base, domain }).expect(400);
      expect(response.body.error.message).toContain('Please provide a valid domain name');
    });
  });

  describe('PUT /links/:id', () => {
    it.each(invalidOptions)('rejects %s', async (_name, options, message) => {
      const response = await request(app).put(update).send(options).expect(400);
      expect(response.body.error.message).toMatch(message);
    });

    it.each([
      { expiresAt: future },
      { expiresAt: null },
      { expiresAt: '' },
      { expiresAt: 'null' },
      { maxClicks: 1000000 },
      { maxClicks: null },
      { maxClicks: '' },
      { maxClicks: 'null' },
    ])('accepts %j', async (options) => {
      await request(app).put(update).send(options).expect(200);
    });
  });

  it('validates the preview URL', async () => {
    for (const body of [undefined, {}, { url: 5 }, { url: 'nope' }, { url: 'file:///etc/passwd' }]) {
      await request(app).post('/links/preview').send(body).expect(400);
    }
    await request(app).post('/links/preview').send({ url: 'https://example.com/a?b=c' }).expect(200);
  });
});
