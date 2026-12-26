import nodeDns from 'dns';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { Types } from 'mongoose';
import { config } from '../../../src/config/env';
import { errorHandler } from '../../../src/middleware/errorMiddleware';
import { REFUND_PERMISSION } from '../../../src/middleware/admin.validation';
import User, { ADMIN_PERMISSION_SETS, IUserDocument } from '../../../src/models/user.model';
import adminRoutes from '../../../src/routes/admin.routes';
import paymentRoutes from '../../../src/routes/payment.routes';
import { paymentService } from '../../../src/services/payment.service';
import { clearDatabase, seedAdmin, seedUser } from '../../helpers/db.helper';

const PAYMENT_ID = String(new Types.ObjectId());

describe('permission to refund a payment', () => {
  let refund: jest.SpyInstance;

  const app = express()
    .use(express.json())
    .use('/api/payments', paymentRoutes)
    .use('/api/admin', adminRoutes)
    .use(errorHandler);
  const auth = (user: IUserDocument, role = user.role) =>
    `Bearer ${jwt.sign({ id: String(user._id), email: user.email, role }, config.JWT_SECRET, { expiresIn: '15m' })}`;
  const requestRefund = (as?: IUserDocument, body: object = { reason: 'Customer request' }) => {
    const call = request(app).post(`/api/payments/${PAYMENT_ID}/refund`);
    return (as ? call.set('Authorization', auth(as)) : call).send(body);
  };
  const permissionsOf = async (admin: IUserDocument): Promise<string[]> =>
    (await request(app).get('/api/admin/me').set('Authorization', auth(admin))).body.data.permissions;

  beforeEach(async () => {
    await clearDatabase();
    refund = jest
      .spyOn(paymentService, 'processRefund')
      .mockResolvedValue({ _id: PAYMENT_ID, status: 'refunded', refundAmount: 9 } as never);
    // supertest starts a server on 127.0.0.1, which needs the resolver
    jest.spyOn(nodeDns, 'lookup').mockImplementation(((_host: string, options: any, callback: any) => {
      const done = typeof options === 'function' ? options : callback;
      setImmediate(() =>
        options?.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4)
      );
    }) as never);
  });

  it('is called payments:refund', () => {
    expect(REFUND_PERMISSION).toBe('payments:refund');
  });

  it('is held by super admins', async () => {
    const superAdmin = await seedAdmin({ isSuperAdmin: true });
    const res = await requestRefund(superAdmin, { amount: 5, reason: 'Customer request' });

    expect(res.status).toBe(200);
    expect(res.body.data.payment.status).toBe('refunded');
    expect(refund).toHaveBeenCalledWith(PAYMENT_ID, { amount: 5, reason: 'Customer request' });
    expect(await permissionsOf(superAdmin)).toContain('payments:refund');
  });

  it('is held by a super admin whatever their stored list says', async () => {
    const superAdmin = await seedAdmin({ isSuperAdmin: true, adminPermissions: ['users:read'] });
    expect((await requestRefund(superAdmin)).status).toBe(200);
  });

  it.each([
    ['without a list of their own', undefined],
    ['with the support set', [...ADMIN_PERMISSION_SETS.support]],
    ['with the moderator set', [...ADMIN_PERMISSION_SETS.moderator]],
    ['with the admin set', [...ADMIN_PERMISSION_SETS.admin]],
  ])('is not held by an admin %s', async (_label, adminPermissions) => {
    const admin = await seedAdmin({ adminPermissions });
    const res = await requestRefund(admin);

    expect(res.status).toBe(403);
    expect(res.body.error.message).toBe('Access denied. Required permission: payments:refund');
    expect(refund).not.toHaveBeenCalled();
    expect(await permissionsOf(admin)).not.toContain('payments:refund');
  });

  it('can be granted to an admin by name', async () => {
    const admin = await seedAdmin({ adminPermissions: ['users:read', 'payments:refund'] });
    expect((await requestRefund(admin)).status).toBe(200);
    expect(await permissionsOf(admin)).toEqual(['users:read', 'payments:refund']);
  });

  it('is checked before the request itself', async () => {
    const [admin, superAdmin] = [await seedAdmin(), await seedAdmin({ isSuperAdmin: true })];
    expect((await requestRefund(admin, {})).status).toBe(403);
    expect((await requestRefund(superAdmin, {})).status).toBe(400);
    expect(refund).not.toHaveBeenCalled();
  });

  it('follows the account as it is now, not the token', async () => {
    const user = await seedUser();
    const banned = await seedAdmin({ isSuperAdmin: true });
    const demoted = await seedAdmin({ isSuperAdmin: true });
    const deleted = await seedAdmin({ isSuperAdmin: true });
    // Tokens issued while each was a super admin in good standing
    const tokens = [banned, demoted, deleted].map((admin) => auth(admin));
    await User.updateOne({ _id: banned._id }, { isBanned: true });
    await User.updateOne({ _id: demoted._id }, { role: 'user' });
    await User.deleteOne({ _id: deleted._id });

    const statuses = [];
    for (const token of [auth(user), auth(user, 'admin' as never), ...tokens]) {
      const res = await request(app)
        .post(`/api/payments/${PAYMENT_ID}/refund`)
        .set('Authorization', token)
        .send({ reason: 'Customer request' });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 4)).toEqual([403, 403, 403, 403]);
    expect([401, 403]).toContain(statuses[4]);
    expect(refund).not.toHaveBeenCalled();
  });

  it('is not asked of anyone who is not signed in', async () => {
    expect((await requestRefund()).status).toBe(401);
    expect(refund).not.toHaveBeenCalled();
  });

  it('does not open any other admin route to those who hold only it', async () => {
    const admin = await seedAdmin({ adminPermissions: ['payments:refund'] });
    const res = await request(app).get('/api/admin/users').set('Authorization', auth(admin));
    expect(res.status).toBe(403);
  });
});
