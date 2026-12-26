import axios from 'axios';
import express, { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import { inspect } from 'util';
import { Types } from 'mongoose';
import { errorHandler } from '../../../../src/middleware/errorMiddleware';
import { AuthRequest } from '../../../../src/middleware/auth.middleware';
import Analytics from '../../../../src/models/analytics.model';
import Domain from '../../../../src/models/domain.model';
import Link from '../../../../src/models/link.model';
import { batchImportController, batchStatusController } from '../../../../src/controllers/batch.controller';
import { getLinkAnalyticsController, getLinkByIdController, shortenUrlController } from '../../../../src/controllers/link.controller';
import { getAnalyticsSummaryController } from '../../../../src/controllers/analytics.controller';
import { getDomainByIdController } from '../../../../src/controllers/domain.controller';
import { redirectController } from '../../../../src/controllers/redirect.controller';
import { getLinkQrController } from '../../../../src/controllers/qr.controller';
import { getUserDevicesController } from '../../../../src/controllers/userAnalytics.controller';
import { linkService } from '../../../../src/services/link.service';
import { logger } from '../../../../src/utils/logger';
import { clearDatabase, seedLink, seedProUser } from '../../../helpers/db.helper';

let userId: string;

const app = express();
app.use(express.json());
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as AuthRequest).user = { id: userId } as AuthRequest['user'];
  next();
});
app.get('/links/:id', getLinkByIdController);
app.get('/links/:id/stats', getLinkAnalyticsController);
app.post('/links', shortenUrlController);
app.get('/analytics/:linkId', getAnalyticsSummaryController);
app.get('/domains/:id', getDomainByIdController);
app.get('/qr/:id', getLinkQrController);
app.get('/user/devices', getUserDevicesController);
app.post('/batch/status', batchStatusController);
app.post('/batch/import', batchImportController);
app.get('/r/:slug', redirectController);
app.use(errorHandler);

const LEVELS = ['error', 'warn', 'info', 'debug'] as const;
const takeLog = () => {
  const entries = LEVELS.flatMap((level) =>
    (logger[level] as unknown as jest.Mock).mock.calls.map((args: unknown[]) => ({ level, args }))
  );
  LEVELS.forEach((level) => (logger[level] as unknown as jest.Mock).mockClear());
  return entries;
};
const failures = () => takeLog().filter(({ level }) => level === 'error' || level === 'warn');

describe('failures are logged once', () => {
  beforeEach(async () => {
    await clearDatabase();
    userId = String((await seedProUser())._id);
    process.env.QR_CODE_ENABLED = 'true';
    jest.spyOn(axios, 'get').mockRejectedValue(new Error('No network in tests'));
    takeLog();
  });

  afterAll(async () => {
    delete process.env.QR_CODE_ENABLED;
    await clearDatabase();
  });

  it.each(['/links/ID', '/links/ID/stats', '/analytics/ID', '/domains/ID', '/qr/ID'])(
    'an expected 404 of %s is one info line without a stack',
    async (path) => {
      await request(app).get(path.replace('ID', String(new Types.ObjectId()))).expect(404);

      const entries = takeLog().filter(({ level }) => level !== 'debug');
      expect(entries).toHaveLength(1);
      expect(entries[0].level).toBe('info');
      expect(inspect(entries, { depth: 10 })).not.toMatch(/\n\s+at /);
    }
  );

  it.each<[string, () => unknown]>([
    ['/links/ID', () => jest.spyOn(Link, 'findById')],
    ['/analytics/ID', () => jest.spyOn(Link, 'findById')],
    ['/domains/ID', () => jest.spyOn(Domain, 'findById')],
    ['/user/devices', () => jest.spyOn(Analytics, 'aggregate')],
  ])('an unexpected failure of %s is one error entry', async (path, spy) => {
    (spy() as jest.SpyInstance).mockImplementation(() => {
      throw new Error('database is down');
    });
    await request(app).get(path.replace('ID', String(new Types.ObjectId()))).expect(500);

    const entries = failures();
    expect(entries).toHaveLength(1);
    expect(entries[0].level).toBe('error');
    expect(entries[0].args[0]).toContain('database is down');
  });

  describe('of single items in a batch, which never reach the error middleware', () => {
    it('unexpected ones are one error entry', async () => {
      const link = await seedLink(new Types.ObjectId(userId));
      jest.spyOn(linkService, 'updateLink').mockRejectedValue(new Error('database is down'));

      const res = await request(app)
        .post('/batch/status')
        .send({ linkIds: [String(link._id)], isActive: false })
        .expect(200);

      expect(res.body.data.failed).toBe(1);
      expect(JSON.stringify(res.body)).not.toContain('database is down');
      const entries = failures();
      expect(entries).toHaveLength(1);
      expect(entries[0].level).toBe('error');
      expect(inspect(entries[0].args)).toContain('database is down');
      expect(entries[0].args[0]).toContain(String(link._id));
    });

    it('unexpected ones of an import are one error entry without the row', async () => {
      jest.spyOn(linkService, 'findEquivalentLink').mockRejectedValue(new Error('database is down'));
      const originalUrl = 'https://example.com/?key=private-value';

      const res = await request(app).post('/batch/import').send({ links: [{ originalUrl }] }).expect(200);

      expect(res.body.data.failed).toBe(1);
      const entries = failures();
      expect(entries).toHaveLength(1);
      expect(entries[0].level).toBe('error');
      expect(inspect(entries)).toContain('database is down');
      expect(inspect(entries)).not.toContain('private-value');
    });

    it('expected ones are reported to the caller only', async () => {
      const res = await request(app)
        .post('/batch/import')
        .send({ links: [{ originalUrl: 'not a url' }] })
        .expect(200);

      expect(res.body.data.failed).toBe(1);
      expect(failures()).toHaveLength(0);
    });
  });

  it('destination URLs keep their query strings out of the log', async () => {
    const originalUrl = 'https://example.com/invite?key=private-value';
    // The host of the preview fetch is not under test here
    jest.spyOn(linkService, 'extractMetadata').mockResolvedValue({});

    const created = await request(app).post('/links').send({ originalUrl }).expect(201);
    // The same again finds the link, which is logged as well
    await request(app).post('/links').send({ originalUrl }).expect(200);
    await request(app).get(`/r/${created.body.data.link.slug}`).expect('Location', originalUrl);
    await request(app).get(`/qr/${created.body.data.link._id}`).expect(200);

    const text = inspect(takeLog(), { depth: 10 });
    expect(text).toContain('Link created');
    expect(text).toContain('Redirecting');
    expect(text).not.toContain('private-value');
  });
});
