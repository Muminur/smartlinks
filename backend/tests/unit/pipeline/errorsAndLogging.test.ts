import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { errorHandler, notFound, redactUrl } from '../../../src/middleware/errorMiddleware';
import { logger } from '../../../src/utils/logger';

const appThrowing = (error: unknown) => {
  const app = express();
  app.get('/', () => {
    throw error;
  });
  app.use(errorHandler);
  return app;
};

describe('client errors raised by Express and its body parsers', () => {
  const app = express();
  app.use(express.json({ limit: '1kb' }));
  app.post('/', (_req, res) => {
    res.json({ ok: true });
  });
  app.get('/item/:slug', (_req, res) => {
    res.json({ ok: true });
  });
  app.use(notFound);
  app.use(errorHandler);

  it('answers malformed JSON with 400', async () => {
    const response = await request(app)
      .post('/')
      .set('Content-Type', 'application/json')
      .send('{"password":"hunter2",')
      .expect(400);
    expect(response.body).toMatchObject({ success: false });
    expect(JSON.stringify(response.body)).not.toMatch(/hunter2|node_modules|position/);
  });

  it('answers an oversized body with 413', async () => {
    const response = await request(app).post('/').send({ text: 'x'.repeat(2000) }).expect(413);
    expect(response.body.success).toBe(false);
  });

  it('answers an unsupported charset with 415', async () => {
    await request(app)
      .post('/')
      .set('Content-Type', 'application/json; charset=nonsense')
      .send('{}')
      .expect(415);
  });

  it('answers an undecodable path with 400', async () => {
    await request(app).get('/item/%E0%A4%A').expect(400);
  });
});

describe('errors raised by libraries', () => {
  const Model = mongoose.model(
    'PipelineErrorSample',
    new mongoose.Schema({ owner: mongoose.Schema.Types.ObjectId, name: { type: String, required: true } })
  );

  it('maps a Mongoose CastError to 400 without internals', async () => {
    const error = new mongoose.Error.CastError('ObjectId', 'nope', '_id');
    const response = await request(appThrowing(error)).get('/').expect(400);
    expect(response.body.error.message).toBe('Invalid _id');
  });

  it('maps a Mongoose ValidationError to 400 without internals', async () => {
    const error = new Model({ owner: 'nope' }).validateSync();
    const response = await request(appThrowing(error)).get('/').expect(400);
    expect(response.body.error.message).toContain('Path `name` is required.');
    expect(response.body.error.message).toContain('Invalid owner');
    expect(response.body.error.message).not.toMatch(/PipelineErrorSample|BSONError|Cast to/);
  });

  it.each(['MongoServerError', 'MongoBulkWriteError'])('maps duplicate keys (%s) to 409', async (name) => {
    const error = Object.assign(new Error('E11000 duplicate key { email: "a@b.c" }'), { name, code: 11000 });
    const response = await request(appThrowing(error)).get('/').expect(409);
    expect(JSON.stringify(response.body)).not.toContain('a@b.c');
  });

  it.each([
    new jwt.JsonWebTokenError('invalid signature'),
    new jwt.TokenExpiredError('jwt expired', new Date()),
    new jwt.NotBeforeError('jwt not active', new Date()),
  ])('maps $name to 401', async (error) => {
    await request(appThrowing(error)).get('/').expect(401);
  });

  it('does not trust the status of an upstream HTTP failure', async () => {
    const error = Object.assign(new Error('Request failed'), { isAxiosError: true, status: 404 });
    await request(appThrowing(error)).get('/').expect(500);
  });
});

describe('unknown errors', () => {
  const original = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = original;
  });

  it('hide message and stack in production', async () => {
    process.env.NODE_ENV = 'production';
    const response = await request(appThrowing(new Error('connect mongodb://db.internal'))).get('/').expect(500);
    expect(response.body).toEqual({
      success: false,
      error: { code: 'INTERNAL_SERVER_ERROR', message: 'An unexpected error occurred' },
    });
  });

  it('after the response has started close the connection', async () => {
    const app = express();
    app.get('/', (_req, res) => {
      res.write('partial');
      throw new Error('late');
    });
    app.use(errorHandler);
    // No JSON is appended to the body
    await expect(request(app).get('/')).rejects.toThrow(/aborted|hang up|ECONNRESET/);
  });
});

describe('secrets in URLs', () => {
  it.each([
    ['/abc?pwd=hunter2', '/abc?pwd=[REDACTED]'],
    ['/abc?a=1&pwd=hunter2&b=2', '/abc?a=1&pwd=[REDACTED]&b=2'],
    ['/abc?PWD=x&password=y&token=z&code=c&state=s', '/abc?PWD=[REDACTED]&password=[REDACTED]&token=[REDACTED]&code=[REDACTED]&state=[REDACTED]'],
    ['/abc?p%77d=hunter2', '/abc?p%77d=[REDACTED]'],
    ['/abc?pwd[]=x&pwd=a=b', '/abc?pwd[]=[REDACTED]&pwd=[REDACTED]'],
    ['/abc?%zz=1&token=x', '/abc?%zz=1&token=[REDACTED]'],
    ['http://localhost:3000/auth/callback?token=x', 'http://localhost:3000/auth/callback?token=[REDACTED]'],
    ['/api/auth/verify-email/s3cret', '/api/auth/verify-email/[REDACTED]'],
    ['/api/links?page=1&search=code', '/api/links?page=1&search=code'],
    ['/abc', '/abc'],
  ])('%s is logged as %s', (url, expected) => {
    expect(redactUrl(url)).toBe(expected);
  });

  it.each(['dev', 'combined'])('are redacted in the %s access log', async (format) => {
    const lines: string[] = [];
    const app = express();
    // The same wiring as src/app.ts, which these tests may not import
    morgan.token('url', (req: express.Request) => redactUrl(req.originalUrl || req.url));
    morgan.token('referrer', (req) => redactUrl(String(req.headers.referer ?? '-')));
    app.use(morgan(format, { stream: { write: (line) => lines.push(line) } }));
    app.use((_req, res) => {
      res.json({});
    });
    await request(app).get('/abc?pwd=hunter2&x=1').set('Referer', 'http://x.test/?token=hunter2');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('/abc?pwd=[REDACTED]&x=1');
    expect(lines[0]).not.toContain('hunter2');
  });

  it('are redacted by the error handler', async () => {
    const app = express();
    app.use(notFound);
    app.use(errorHandler);
    await request(app).get('/a/b?pwd=hunter2').expect(404);
    const logged = JSON.stringify((logger.info as jest.Mock).mock.calls);
    expect(logged).toContain('pwd=[REDACTED]');
    expect(logged).not.toContain('hunter2');
  });
});

describe('CORS and helmet as configured in src/app.ts', () => {
  const appWith = (origin: string | string[]) => {
    const app = express();
    app.use(helmet());
    app.use(cors({ origin, credentials: true }));
    app.get('/', (_req, res) => {
      res.json({ ok: true });
    });
    app.use(errorHandler);
    return app;
  };

  it.each([['http://localhost:3000'], [['http://localhost:3000', 'https://app.test']], [['*']]])(
    'never reflects an unknown origin (%p)',
    async (origin) => {
      const response = await request(appWith(origin)).get('/').set('Origin', 'https://evil.test').expect(200);
      expect(response.headers['access-control-allow-origin']).not.toBe('https://evil.test');
      expect(response.headers['access-control-allow-origin']).not.toBe('*');
    }
  );
});
