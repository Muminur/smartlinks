import crypto from 'crypto';
import nodeDns from 'dns';
import axios from 'axios';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { Types } from 'mongoose';
import { config } from '../../../../src/config/env';
import { errorHandler } from '../../../../src/middleware/errorMiddleware';
import { IWebhookDocument, Webhook, WebhookDelivery } from '../../../../src/models/webhook.model';
import { IUserDocument } from '../../../../src/models/user.model';
import webhookRoutes from '../../../../src/routes/webhook.routes';
import { webhookService } from '../../../../src/services/webhook.service';
import { loggedLines } from '../../outbound/logs';
import { clearDatabase, seedUser } from '../../../helpers/db.helper';

const id = (doc: { _id?: unknown }) => String(doc._id);
const sign = (secret: string, body: string) => crypto.createHmac('sha256', secret).update(body).digest('hex');

describe('webhook secret rotation', () => {
  let alice: IUserDocument;
  let bob: IUserDocument;
  let webhook: IWebhookDocument;
  let oldSecret: string;
  /** What each delivery signed, and with what */
  let sent: Array<{ body: string; signature: string }>;
  let receiver: () => Promise<{ status: number; data: string }>;

  const app = express().use(express.json()).use(webhookRoutes).use(errorHandler);
  const auth = (user: IUserDocument) =>
    `Bearer ${jwt.sign({ id: id(user), email: user.email, role: user.role }, config.JWT_SECRET, { expiresIn: '15m' })}`;
  const rotate = (target: string, as?: IUserDocument) => {
    const call = request(app).post(`/${target}/rotate-secret`);
    return as ? call.set('Authorization', auth(as)) : call;
  };
  const stored = async () => (await Webhook.findById(webhook._id))!;
  const signedWith = (delivery: { body: string; signature: string }, secret: string) =>
    delivery.signature === sign(secret, delivery.body);

  /** Runs the retry that a failed delivery scheduled, without waiting for its delay */
  const captureRetries = () => {
    const schedule = jest.spyOn(global, 'setTimeout');
    return async () => {
      const call = schedule.mock.calls.find(([, delay]) => delay === 1000);
      expect(call).toBeDefined();
      webhookService.clearTimers();
      (call![0] as () => void)();
      // The retry runs detached from its timer: wait until it has been recorded or dropped
      await new Promise((resolve) => setImmediate(resolve));
      for (let i = 0; i < 50 && sent.length < 2; i++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
  };

  beforeEach(async () => {
    await clearDatabase();
    [alice, bob] = await Promise.all([seedUser(), seedUser()]);
    webhook = await Webhook.create({
      userId: alice._id,
      name: 'Orders',
      url: 'https://hooks.example.com/in',
      events: ['link.clicked'],
      headers: { 'X-Custom': 'yes' },
    });
    oldSecret = webhook.secret;

    sent = [];
    receiver = async () => ({ status: 200, data: 'ok' });
    jest.spyOn(axios, 'post').mockImplementation(((_url: string, _data: unknown, options: any) => {
      sent.push({ body: options.transformRequest[0](), signature: options.headers['X-Webhook-Signature'] });
      return receiver();
    }) as never);
    // supertest starts a server on 127.0.0.1, which needs the resolver
    jest.spyOn(nodeDns, 'lookup').mockImplementation(((_host: string, options: any, callback: any) => {
      const done = typeof options === 'function' ? options : callback;
      setImmediate(() =>
        options?.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4)
      );
    }) as never);
  });

  afterEach(() => {
    webhookService.clearTimers();
  });

  it('gives the owner a new secret, once, and changes nothing else', async () => {
    const res = await rotate(id(webhook), alice);
    expect(res.status).toBe(200);

    const { secret, ...rest } = res.body.data.webhook;
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(secret).not.toBe(oldSecret);
    expect((await stored()).secret).toBe(secret);
    expect(rest).toMatchObject({
      _id: id(webhook),
      name: 'Orders',
      url: 'https://hooks.example.com/in',
      events: ['link.clicked'],
      isActive: true,
      failureCount: 0,
    });

    // Shown in the answer to the rotation only
    for (const path of ['/', `/${id(webhook)}`]) {
      const later = await request(app).get(path).set('Authorization', auth(alice));
      expect(later.status).toBe(200);
      expect(JSON.stringify(later.body)).not.toMatch(/"secret"/);
      expect(JSON.stringify(later.body)).not.toContain(secret);
    }
  });

  it('gives a different secret every time', async () => {
    const first = (await rotate(id(webhook), alice)).body.data.webhook.secret;
    const second = (await rotate(id(webhook), alice)).body.data.webhook.secret;
    expect(new Set([oldSecret, first, second]).size).toBe(3);
    expect((await stored()).secret).toBe(second);
  });

  it('is for the owner only', async () => {
    const asOther = await rotate(id(webhook), bob);
    expect(asOther.status).toBe(404);
    expect((await rotate(id(webhook))).status).toBe(401);
    expect((await stored()).secret).toBe(oldSecret);
    // The same answer as for a webhook that does not exist
    const unknown = await rotate(String(new Types.ObjectId()), bob);
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toEqual(asOther.body.error);
    expect((await rotate('not-an-id', alice)).status).toBe(400);
  });

  it('does not take a secret from the caller', async () => {
    const res = await rotate(id(webhook), alice).send({ secret: 'chosen-by-caller' });
    expect(res.body.data.webhook.secret).toMatch(/^[0-9a-f]{64}$/);
    expect((await stored()).secret).not.toBe('chosen-by-caller');
  });

  it('never writes either secret to the log', async () => {
    const { secret } = (await rotate(id(webhook), alice)).body.data.webhook;
    const text = loggedLines().join('\n');
    expect(text).not.toContain(secret);
    expect(text).not.toContain(oldSecret);
  });

  it('signs every delivery after the rotation with the new secret', async () => {
    await webhookService.triggerWebhooks(id(alice), 'link.clicked', { n: 1 });
    const { secret } = (await rotate(id(webhook), alice)).body.data.webhook;
    await webhookService.triggerWebhooks(id(alice), 'link.clicked', { n: 2 });
    await request(app).post(`/${id(webhook)}/test`).set('Authorization', auth(alice));

    expect(sent).toHaveLength(3);
    expect(signedWith(sent[0], oldSecret)).toBe(true);
    for (const delivery of sent.slice(1)) {
      expect(signedWith(delivery, secret)).toBe(true);
      expect(signedWith(delivery, oldSecret)).toBe(false);
    }
  });

  it('signs a retry that was waiting during the rotation with the new secret', async () => {
    const runRetry = captureRetries();
    receiver = async () => ({ status: 500, data: 'down' });
    await webhookService.triggerWebhooks(id(alice), 'link.clicked', { n: 1 });
    expect(signedWith(sent[0], oldSecret)).toBe(true);

    const { secret } = (await rotate(id(webhook), alice)).body.data.webhook;
    receiver = async () => ({ status: 200, data: 'ok' });
    await runRetry();

    expect(sent).toHaveLength(2);
    expect(sent[1].body).toBe(sent[0].body);
    expect(signedWith(sent[1], secret)).toBe(true);
    expect(signedWith(sent[1], oldSecret)).toBe(false);
    expect(await WebhookDelivery.countDocuments({ webhookId: webhook._id, attempt: 2, success: true })).toBe(1);
  });

  it.each([
    ['deleted', () => Webhook.deleteOne({ _id: webhook._id })],
    ['switched off', () => Webhook.updateOne({ _id: webhook._id }, { isActive: false })],
  ])('does not retry for a webhook that was %s in the meantime', async (_label, change) => {
    const runRetry = captureRetries();
    receiver = async () => ({ status: 500, data: 'down' });
    await webhookService.triggerWebhooks(id(alice), 'link.clicked', { n: 1 });
    await change();
    await runRetry();

    expect(sent).toHaveLength(1);
    expect(await WebhookDelivery.countDocuments({ webhookId: webhook._id })).toBe(1);
  });

  it('keeps the new secret when a delivery that began before the rotation is recorded after it', async () => {
    let release!: () => void;
    receiver = () =>
      new Promise((resolve) => {
        release = () => resolve({ status: 200, data: 'ok' });
      });
    const delivery = webhookService.triggerWebhooks(id(alice), 'link.clicked', { n: 1 });
    for (let i = 0; i < 100 && sent.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const { secret } = (await rotate(id(webhook), alice)).body.data.webhook;
    release();
    await delivery;

    expect((await stored()).secret).toBe(secret);
    expect((await stored()).lastSuccessAt).toBeInstanceOf(Date);
  });
});
