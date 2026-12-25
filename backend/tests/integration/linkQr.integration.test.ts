import axios from 'axios';
import QRCode from 'qrcode';
import request from 'supertest';
import app from '../../src/app';
import * as redis from '../../src/config/redis';
import Link from '../../src/models/link.model';
import User from '../../src/models/user.model';
import { authService } from '../../src/services/auth.service';
import { clearDatabase } from '../helpers/db.helper';
import { createFakeRedis } from '../unit/hardening/helpers';

const ENV_KEYS = ['QR_CODE_ENABLED', 'ENABLE_QR_CODES'];
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const PNG_SIGNATURE = '89504e470d0a1a0a';

let sequence = 0;

const createUser = async (plan: string) => {
  const email = `qr-${++sequence}@example.com`;
  const password = 'Test123456';
  const user = await User.create({ name: 'QR User', email, password, plan: { type: plan } });
  const { tokens } = await authService.login({ email, password });
  return { id: String(user._id), auth: `Bearer ${tokens.accessToken}` };
};

const changePlan = (userId: string, plan: string) =>
  User.updateOne({ _id: userId }, { 'plan.type': plan });

const shorten = async (auth: string): Promise<string> => {
  const res = await request(app)
    .post('/api/links/shorten')
    .set('Authorization', auth)
    .send({ originalUrl: `https://example.com/${++sequence}` })
    .expect(201);
  return res.body.data.link._id;
};

const getQr = (linkId: string, auth: string, query: Record<string, unknown> = {}) =>
  request(app).get(`/api/links/${linkId}/qr`).query(query).set('Authorization', auth);

const storedQr = async (linkId: string) => (await Link.findById(linkId).lean())?.qrCode;

describe('GET /api/links/:id/qr', () => {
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

  it('asks owners on the free plan to upgrade', async () => {
    const { auth } = await createUser('free');
    const linkId = await shorten(auth);

    const res = await getQr(linkId, auth).expect(403);

    expect(res.body.error.code).toBe('QR_NOT_AVAILABLE');
    expect(res.body.error.message).toMatch(/upgrade/);
    expect(await storedQr(linkId)).toBeFalsy();
  });

  it.each([['without Redis', false], ['with Redis', true]])(
    'serves and stores a code for a link made before the upgrade, %s',
    async (_name, withRedis) => {
      if (withRedis) (redis.getRedisClient as jest.Mock).mockReturnValue(createFakeRedis());
      const { id, auth } = await createUser('free');
      const linkId = await shorten(auth);
      await getQr(linkId, auth).expect(403);
      await changePlan(id, 'pro');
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

  it('stores one code when the first requests are concurrent', async () => {
    const { id, auth } = await createUser('free');
    const linkId = await shorten(auth);
    await changePlan(id, 'pro');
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

  it('stops serving stored codes after a downgrade, and resumes after an upgrade', async () => {
    const { id, auth } = await createUser('pro');
    const linkId = await shorten(auth);
    const stored = await storedQr(linkId);
    expect(stored).toBeTruthy();
    await getQr(linkId, auth).expect(200);

    await changePlan(id, 'free');
    const res = await getQr(linkId, auth).expect(403);
    expect(res.body.error.code).toBe('QR_NOT_AVAILABLE');
    expect(await storedQr(linkId)).toBe(stored);

    await changePlan(id, 'pro');
    await getQr(linkId, auth).expect(200);
  });

  it('answers 503 like /api/qr while QR codes are switched off', async () => {
    const { auth } = await createUser('pro');
    const linkId = await shorten(auth);

    process.env.QR_CODE_ENABLED = 'false';
    await getQr(linkId, auth).expect(503);
    await request(app).get(`/api/qr/links/${linkId}`).set('Authorization', auth).expect(503);

    process.env.ENABLE_QR_CODES = 'true';
    await getQr(linkId, auth).expect(200);
  });

  it.each([['svg'], ['PNG'], [''], [['png', 'base64']]])('rejects the format %j', async (format) => {
    const { auth } = await createUser('pro');
    const linkId = await shorten(auth);

    await getQr(linkId, auth, { format }).expect(400);
  });

  it('draws nothing for another user', async () => {
    const owner = await createUser('free');
    const stranger = await createUser('pro');
    const linkId = await shorten(owner.auth);

    await getQr(linkId, stranger.auth).expect(403);
    expect(await storedQr(linkId)).toBeFalsy();
  });
});
