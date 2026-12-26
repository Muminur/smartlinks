import axios from 'axios';
import QRCode from 'qrcode';
import request from 'supertest';
import app from '../../src/app';
import * as redis from '../../src/config/redis';
import Link from '../../src/models/link.model';
import User from '../../src/models/user.model';
import { authService } from '../../src/services/auth.service';
import * as planTable from '../../src/services/planSeed.service';
import { clearDatabase } from '../helpers/db.helper';
import { createFakeRedis } from '../unit/hardening/helpers';

const ENV_KEYS = ['QR_CODE_ENABLED', 'ENABLE_QR_CODES'];
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const PNG_SIGNATURE = '89504e470d0a1a0a';
const DAY_MS = 24 * 60 * 60 * 1000;

let sequence = 0;

const createUser = async (plan: string) => {
  const email = `qr-${++sequence}@example.com`;
  const password = 'Test123456';
  const user = await User.create({ name: 'QR User', email, password, plan: { type: plan } });
  const { tokens } = await authService.login({ email, password });
  return { id: String(user._id), auth: `Bearer ${tokens.accessToken}` };
};

const shorten = async (auth: string): Promise<{ _id: string; qrCode?: string }> => {
  const res = await request(app)
    .post('/api/links/shorten')
    .set('Authorization', auth)
    .send({ originalUrl: `https://example.com/${++sequence}` })
    .expect(201);
  return res.body.data.link;
};

/** A link as it was created while QR codes were switched off or not part of the plan */
const shortenWithoutQr = async (auth: string): Promise<string> => {
  process.env.QR_CODE_ENABLED = 'false';
  try {
    return (await shorten(auth))._id;
  } finally {
    process.env.QR_CODE_ENABLED = 'true';
  }
};

const getQr = (linkId: string, auth: string, query: Record<string, unknown> = {}) =>
  request(app).get(`/api/links/${linkId}/qr`).query(query).set('Authorization', auth);

const storedQr = async (linkId: string) => (await Link.findById(linkId).lean())?.qrCode;

describe('QR codes', () => {
  beforeEach(async () => {
    await clearDatabase();
    delete process.env.ENABLE_QR_CODES;
    process.env.QR_CODE_ENABLED = 'true';
    // Creating a link fetches its page for a preview; tests must not depend on the network
    jest.spyOn(axios, 'get').mockRejectedValue(new Error('No network in tests'));
  });

  afterAll(async () => {
    for (const key of ENV_KEYS) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    await clearDatabase();
  });

  it.each(['free', 'pro', 'business', 'enterprise'])(
    'come with every link of a signed-in user on the %s plan, and from every QR endpoint',
    async (plan) => {
      const { auth } = await createUser(plan);

      const link = await shorten(auth);
      expect(link.qrCode).toMatch(/^data:image\/png;base64,/);
      expect(await storedQr(link._id)).toBe(link.qrCode);

      const png = await getQr(link._id, auth).expect(200).expect('Content-Type', /image\/png/);
      expect((png.body as Buffer).subarray(0, 8).toString('hex')).toBe(PNG_SIGNATURE);
      const base64 = await getQr(link._id, auth, { format: 'base64' }).expect(200);
      expect(base64.body.data.qrCode).toBe(link.qrCode);

      await request(app)
        .get(`/api/qr/links/${link._id}`)
        .set('Authorization', auth)
        .expect(200)
        .expect('Content-Type', /image\/png/);
      await request(app)
        .post('/api/qr/generate')
        .set('Authorization', auth)
        .send({ url: 'https://example.com/anything' })
        .expect(200)
        .expect('Content-Type', /image\/png/);
    }
  );

  it('are on when the installation does not set the switch at all', async () => {
    delete process.env.QR_CODE_ENABLED;
    delete process.env.ENABLE_QR_CODES;
    const { auth } = await createUser('free');

    const link = await shorten(auth);

    expect(link.qrCode).toMatch(/^data:image\/png;base64,/);
    await getQr(link._id, auth).expect(200).expect('Content-Type', /image\/png/);
    await request(app)
      .post('/api/qr/generate')
      .set('Authorization', auth)
      .send({ url: 'https://example.com/anything' })
      .expect(200);
  });

  it('are not stored with a link that is shortened without an account', async () => {
    const draw = jest.spyOn(QRCode, 'toDataURL');

    const res = await request(app)
      .post('/api/links/public/shorten')
      .send({ originalUrl: `https://example.com/${++sequence}` })
      .expect(201);

    expect(res.body.data.link.qrCode).toBeFalsy();
    expect(await storedQr(res.body.data.link._id)).toBeFalsy();
    expect(draw).not.toHaveBeenCalled();
  });

  it.each([['without Redis', false], ['with Redis', true]])(
    'are drawn and stored on first request for a link that has none, %s',
    async (_name, withRedis) => {
      if (withRedis) (redis.getRedisClient as jest.Mock).mockReturnValue(createFakeRedis());
      const { auth } = await createUser('free');
      const linkId = await shortenWithoutQr(auth);
      expect(await storedQr(linkId)).toBeFalsy();
      const { updatedAt } = (await Link.findById(linkId).lean())!;

      const png = await getQr(linkId, auth).expect(200).expect('Content-Type', /image\/png/);
      expect((png.body as Buffer).subarray(0, 8).toString('hex')).toBe(PNG_SIGNATURE);

      const stored = await storedQr(linkId);
      expect(stored).toMatch(/^data:image\/png;base64,/);
      expect((await Link.findById(linkId).lean())!.updatedAt).toEqual(updatedAt);

      // From now on the stored image is served; nothing is drawn again
      const draw = jest.spyOn(QRCode, 'toDataURL');
      const base64 = await getQr(linkId, auth, { format: 'base64' }).expect(200);
      expect(base64.body.data.qrCode).toBe(stored);
      await getQr(linkId, auth, { format: 'download' })
        .expect(200)
        .expect('Content-Disposition', /^attachment/);
      expect(draw).not.toHaveBeenCalled();
    }
  );

  it('are stored once when the first requests are concurrent', async () => {
    const { auth } = await createUser('free');
    const linkId = await shortenWithoutQr(auth);
    // Every drawing is different, so that a lost race would show
    let drawings = 0;
    jest.spyOn(QRCode, 'toDataURL').mockImplementation((async () => {
      drawings += 1;
      const image = `data:image/png;base64,${Buffer.from(`image ${drawings}`).toString('base64')}`;
      await new Promise((resolve) => setTimeout(resolve, 100));
      return image;
    }) as unknown as typeof QRCode.toDataURL);

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => getQr(linkId, auth, { format: 'base64' }).expect(200))
    );

    expect(drawings).toBeGreaterThan(1);
    const stored = await storedQr(linkId);
    expect(stored).toBeTruthy();
    expect(new Set(responses.map((res) => res.body.data.qrCode))).toEqual(new Set([stored]));
  });

  it('stay available when a paid plan has ended', async () => {
    const { id, auth } = await createUser('pro');
    const link = await shorten(auth);

    await User.updateOne(
      { _id: id },
      { 'plan.endDate': new Date(Date.now() - DAY_MS), 'plan.autoRenew': false }
    );
    await getQr(link._id, auth).expect(200);

    await User.updateOne({ _id: id }, { 'plan.type': 'free', 'plan.endDate': null });
    const base64 = await getQr(link._id, auth, { format: 'base64' }).expect(200);
    expect(base64.body.data.qrCode).toBe(link.qrCode);
  });

  it('follow the plan table: a plan without them is refused everywhere', async () => {
    const { auth } = await createUser('pro');
    const withCode = await shorten(auth);
    const { getEffectivePlan } = planTable;
    jest.spyOn(planTable, 'getEffectivePlan').mockImplementation((user, now) => {
      const plan = getEffectivePlan(user, now);
      return { ...plan, limits: { ...plan.limits, qrCode: false } };
    });

    const refusals = [
      await getQr(withCode._id, auth),
      await request(app).get(`/api/qr/links/${withCode._id}`).set('Authorization', auth),
      await request(app)
        .post('/api/qr/generate')
        .set('Authorization', auth)
        .send({ url: 'https://example.com' }),
    ];
    for (const res of refusals) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('QR_NOT_AVAILABLE');
      expect(res.body.error.message).toMatch(/^QR codes are not available on your plan\./);
    }
    expect((await shorten(auth)).qrCode).toBeFalsy();
    // The code that was stored earlier is kept for when the plan includes it again
    expect(await storedQr(withCode._id)).toBe(withCode.qrCode);
  });

  it('answer 503 everywhere while they are switched off', async () => {
    const { auth } = await createUser('free');
    const link = await shorten(auth);

    process.env.QR_CODE_ENABLED = 'false';
    const refusals = [
      await getQr(link._id, auth),
      await request(app).get(`/api/qr/links/${link._id}`).set('Authorization', auth),
      await request(app)
        .post('/api/qr/generate')
        .set('Authorization', auth)
        .send({ url: 'https://example.com' }),
    ];
    for (const res of refusals) {
      expect(res.status).toBe(503);
      expect(res.body.error).toMatchObject({
        code: 'QR_DISABLED',
        message: 'QR code generation is disabled on this server',
      });
    }
    expect((await shorten(auth)).qrCode).toBeFalsy();

    process.env.ENABLE_QR_CODES = 'true';
    await getQr(link._id, auth).expect(200);
  });

  it.each([['svg'], ['PNG'], [''], [['png', 'base64']]])('rejects the format %j', async (format) => {
    const { auth } = await createUser('pro');
    const link = await shorten(auth);

    await getQr(link._id, auth, { format }).expect(400);
  });

  it('are not drawn for another user', async () => {
    const owner = await createUser('free');
    const stranger = await createUser('pro');
    const linkId = await shortenWithoutQr(owner.auth);

    await getQr(linkId, stranger.auth).expect(403);
    await request(app).get(`/api/qr/links/${linkId}`).set('Authorization', stranger.auth).expect(404);
    expect(await storedQr(linkId)).toBeFalsy();
  });
});
