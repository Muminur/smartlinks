import axios, { AxiosError, AxiosRequestConfig, InternalAxiosRequestConfig } from 'axios';
import crypto from 'crypto';
import request from 'supertest';
import app from '../../../src/app';
import { config } from '../../../src/config/env';
import Payment, { IPaymentDocument } from '../../../src/models/payment.model';
import PaymentLog from '../../../src/models/paymentLog.model';
import Plan from '../../../src/models/plan.model';
import User, { IUserDocument } from '../../../src/models/user.model';
import { authService } from '../../../src/services/auth.service';
import { paymentService } from '../../../src/services/payment.service';
import { ensureDefaultPlans, getEffectivePlan } from '../../../src/services/planSeed.service';
import { hashIp } from '../../../src/utils/analytics.utils';
import { logger } from '../../../src/utils/logger';
import { clearDatabase } from '../../helpers/db.helper';

jest.mock('../../../src/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
  morganStream: { write: () => undefined },
}));

type Fields = Record<string, string | string[]>;
type Method = 'get' | 'post' | 'put';

interface TestUser {
  id: string;
  email: string;
  token: string;
  isAdmin: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const SECRET_KEY = 'gateway-secret-key-7f3a';
const IPN_SECRET = 'ipn-secret-91bc';
const BUY_LINK_SECRET = 'buy-link-secret-55de';
const SECRETS = [SECRET_KEY, IPN_SECRET, BUY_LINK_SECRET];

const GATEWAY_ENV: Record<string, string> = {
  TWOCHECKOUT_MERCHANT_CODE: 'MERCHANT1',
  TWOCHECKOUT_SECRET_KEY: SECRET_KEY,
  TWOCHECKOUT_IPN_SECRET: IPN_SECRET,
  TWOCHECKOUT_BUY_LINK_SECRET: BUY_LINK_SECRET,
  TWOCHECKOUT_PLAN_PRO_MONTHLY: 'PRO_M',
  TWOCHECKOUT_PLAN_BUSINESS_MONTHLY: 'BUSINESS_M',
};
const ENV_KEYS = [
  ...Object.keys(GATEWAY_ENV),
  'TWOCHECKOUT_SANDBOX',
  'TWOCHECKOUT_API_URL',
  'WEBHOOK_ALLOWED_IPS',
  'WEBHOOK_IP_CHECK_ENABLED',
];
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

const configureGateway = (enabled: boolean): void => {
  ENV_KEYS.forEach((key) => delete process.env[key]);
  if (enabled) Object.assign(process.env, GATEWAY_ENV);
};

let sequence = 0;
let clientIp: string;
let users: TestUser[];
let gateway: jest.SpyInstance;

const gatewayCalls = (method: string, path: RegExp): AxiosRequestConfig[] =>
  gateway.mock.calls
    .map(([options]) => options as AxiosRequestConfig)
    .filter(({ method: used, url }) => used === method && path.test(url ?? ''));

const createUser = async (role: 'user' | 'admin' = 'user'): Promise<TestUser> => {
  // Rate limits are counted per user, so every test works with new ones
  const email = `billing-${Date.now()}-${++sequence}@example.com`;
  const password = 'Test123456';
  const user = await User.create({ name: `Customer ${sequence}`, email, password, role });
  const { tokens } = await authService.login({ email, password });
  const created = {
    id: String(user._id),
    email,
    token: tokens.accessToken,
    isAdmin: role === 'admin',
  };
  users.push(created);
  return created;
};

/** Every response in this file passes through here and is checked for leaks */
const assertNoLeak = (response: request.Response, viewer?: TestUser): void => {
  const text = response.text ?? '';
  for (const secret of SECRETS) {
    expect(text).not.toContain(secret);
  }
  if (!viewer?.isAdmin) {
    for (const other of users.filter((user) => user.id !== viewer?.id)) {
      expect(text).not.toContain(other.email);
      expect(text).not.toContain(other.id);
    }
  }
};

const call = async (
  user: TestUser | undefined,
  method: Method,
  path: string,
  body?: object
): Promise<request.Response> => {
  const req = request(app)[method](`/api${path}`).set('X-Forwarded-For', clientIp);
  if (user) req.set('Authorization', `Bearer ${user.token}`);
  const response = await (body ? req.send(body) : req);
  assertNoLeak(response, user);
  return response;
};

/** Signs like 2Checkout: every value in order, each preceded by its length in bytes */
const sign = (fields: Fields, secret = IPN_SECRET): Fields => ({
  ...fields,
  SIGNATURE_SHA2_256: crypto
    .createHmac('sha256', secret)
    .update(
      Object.values(fields)
        .flat()
        .map((value) => `${Buffer.byteLength(value)}${value}`)
        .join('')
    )
    .digest('hex'),
});

const ipnFields = (payment: { transactionId: string; amount: number }, overrides: Fields = {}): Fields => ({
  REFNO: '11223344',
  REFNOEXT: payment.transactionId,
  ORDERSTATUS: 'COMPLETE',
  COMPANY: '',
  FIRSTNAME: 'Zoë',
  CURRENCY: 'USD',
  'IPN_PID[]': ['1'],
  'IPN_PNAME[]': ['Pro plan'],
  IPN_TOTALGENERAL: payment.amount.toFixed(2),
  IPN_DATE: '20240101120000',
  TEST_ORDER: '0',
  ...overrides,
});

const sendIpn = async (fields: Fields): Promise<request.Response> => {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    [value].flat().forEach((item) => body.append(key, item));
  }
  const response = await request(app)
    .post('/api/payments/webhook')
    .set('X-Forwarded-For', clientIp)
    .type('form')
    .send(body.toString());
  assertNoLeak(response);
  return response;
};

/** Everything logged during the current test, including the stacks of errors */
const getLogOutput = (): string =>
  [logger.info, logger.warn, logger.error, logger.debug]
    .flatMap((method) => (method as unknown as jest.Mock).mock.calls.flat())
    .map((entry) => (entry instanceof Error ? `${entry.stack}` : JSON.stringify(entry)))
    .join('\n');

const planId = async (tier: string): Promise<string> =>
  String((await Plan.findOne({ tier }).orFail())._id);

const checkout = async (
  user: TestUser,
  tier = 'pro'
): Promise<{ paymentId: string; transactionId: string; amount: number }> => {
  const response = await call(user, 'post', '/payments/checkout', { planId: await planId(tier) });
  expect(response.status).toBe(201);
  return response.body.data;
};

/** Buys a plan the way a customer does: checkout, then the notification */
const buy = async (user: TestUser, tier = 'pro'): Promise<{ paymentId: string; amount: number }> => {
  const session = await checkout(user, tier);
  const reference = `${++sequence}`.padStart(8, '9');
  const response = await sendIpn(sign(ipnFields(session, { REFNO: reference })));
  expect(response.status).toBe(200);
  return session;
};

const reload = (user: TestUser): Promise<IUserDocument> => User.findById(user.id).orFail();
const loadPayment = (id: string): Promise<IPaymentDocument> => Payment.findById(id).orFail();
const countLogs = (filter: object): Promise<number> => PaymentLog.countDocuments(filter);

describe('Billing over HTTP', () => {
  beforeAll(async () => {
    // Replays and concurrent renewals rely on the unique transaction ID
    await Payment.init();
  });

  beforeEach(async () => {
    sequence += 1;
    clientIp = `10.9.${Math.floor(sequence / 250) % 250}.${(sequence % 250) + 1}`;
    users = [];
    await clearDatabase();
    await ensureDefaultPlans();
    configureGateway(true);

    // Stands in for the 2Checkout API: no test reaches the network
    gateway = jest.spyOn(axios, 'request').mockImplementation(async (options) => {
      const { method, url = '' } = options;
      if (method === 'GET' && /^\/orders\/\d+\/$/.test(url)) {
        const reference = url.split('/')[2];
        return {
          data: {
            RefNo: reference,
            Status: 'COMPLETE',
            Items: [
              {
                LineItemReference: 'line-1',
                ProductDetails: { Subscriptions: [{ SubscriptionReference: `SUB${reference}` }] },
              },
            ],
          },
        };
      }
      if (method === 'GET' && url === '/orders/') return { data: { Items: [] } };
      if (/\/refund\/$/.test(url)) return { data: { RefundId: 'R1', Status: 'APPROVED' } };
      if (/\/renewal\/$/.test(url)) return { data: true };
      throw new Error(`Unexpected gateway request: ${method} ${url}`);
    });
  });

  afterEach(async () => {
    const output = getLogOutput();
    for (const secret of [...SECRETS, 'X-Avangate-Authentication', 'SIGNATURE_SHA2_256', 'Zoë']) {
      expect(output).not.toContain(secret);
    }
    expect(output).not.toContain(clientIp);
    // Nor is the address of a customer or sender kept in the billing records
    const records = [
      ...(await Payment.collection.find().toArray()),
      ...(await PaymentLog.collection.find().toArray()),
    ];
    expect(JSON.stringify(records)).not.toContain(clientIp);
  });

  afterAll(async () => {
    for (const key of ENV_KEYS) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    // The database is shared with the other test files
    await clearDatabase();
  });

  describe('without a configured gateway', () => {
    beforeEach(() => configureGateway(false));

    it('still serves plans, subscription, usage and warnings', async () => {
      const user = await createUser();

      const plans = await call(user, 'get', '/subscriptions/plans');
      expect(plans.status).toBe(200);
      expect(plans.body.data.plans.map((plan: { tier: string }) => plan.tier)).toEqual([
        'free',
        'pro',
        'business',
        'enterprise',
      ]);

      const current = await call(user, 'get', '/subscriptions/current');
      expect(current.status).toBe(200);
      expect(current.body.data.subscription).toMatchObject({ plan: 'free', isActive: true });
      expect(current.body.data.subscription.planDetails.tier).toBe('free');

      const usage = await call(user, 'get', '/subscriptions/usage');
      expect(usage.status).toBe(200);
      expect(usage.body.data.usage.links).toEqual({ used: 0, limit: 50, percentage: 0 });

      const warnings = await call(user, 'get', '/subscriptions/quota-warnings');
      expect(warnings.status).toBe(200);
      expect(warnings.body.data).toEqual({ warnings: [], hasWarnings: false });

      expect((await call(user, 'get', '/payments')).status).toBe(200);
      expect(gateway).not.toHaveBeenCalled();
    });

    it('answers 503 wherever the gateway is needed and stores nothing', async () => {
      const user = await createUser();
      const responses = [
        await call(user, 'post', '/payments/checkout', { planId: await planId('pro') }),
        await call(user, 'post', '/subscriptions/upgrade', { targetTier: 'pro' }),
        await call(user, 'put', '/subscriptions/payment-method', {
          last4: '4242',
          expiryMonth: 12,
          expiryYear: new Date().getFullYear() + 1,
        }),
        await sendIpn(sign(ipnFields({ transactionId: 'TXN_1', amount: 9 }))),
      ];

      expect(responses.map(({ status }) => status)).toEqual([503, 503, 503, 503]);
      expect(await Payment.countDocuments()).toBe(0);
    });
  });

  describe('the plans that are shown', () => {
    type ShownPlan = { tier: string; price: number; name: string; features: Record<string, unknown> };
    const shownPlans = async (user: TestUser): Promise<Record<string, ShownPlan>> => {
      const response = await call(user, 'get', '/subscriptions/plans');
      expect(response.status).toBe(200);
      return Object.fromEntries(
        (response.body.data.plans as ShownPlan[]).map((plan) => [plan.tier, plan])
      );
    };

    it('are the rules that the server enforces', async () => {
      const plans = await shownPlans(await createUser());

      expect(
        Object.values(plans).map(({ tier, price, features }) => [
          tier,
          price,
          features.linksLimit,
          features.clicksLimit,
          features.customDomains,
          features.analyticsRetention,
          features.qrCodes,
          features.passwordProtection,
          features.customSlugs,
          features.linkExpiration,
        ])
      ).toEqual([
        ['free', 0, 50, 1000, 0, 30, true, false, true, true],
        ['pro', 9, 1000, 50000, 1, 90, true, true, true, true],
        ['business', 29, 10000, 500000, 10, 365, true, true, true, true],
        // -1: no limit
        ['enterprise', 99, -1, -1, -1, 730, true, true, true, true],
      ]);
      for (const tier of ['free', 'pro', 'business', 'enterprise'] as const) {
        const { limits } = getEffectivePlan({ plan: { type: tier } });
        const { features } = plans[tier];
        expect(features.qrCodes).toBe(limits.qrCode);
        expect(features.passwordProtection).toBe(limits.passwordProtection);
        expect(features.customSlugs).toBe(limits.customSlug);
        expect(features.analyticsRetention).toBe(limits.analyticsRetentionDays);
        expect(features.linksLimit).toBe(limits.linksLimit === Infinity ? -1 : limits.linksLimit);
        expect(features.clicksLimit).toBe(limits.clicksLimit === Infinity ? -1 : limits.clicksLimit);
        expect(features.customDomains).toBe(
          limits.customDomains === Infinity ? -1 : limits.customDomains
        );
      }
      // Internal fields and numbers that nothing enforces are not part of the answer
      for (const plan of Object.values(plans)) {
        expect(Object.keys(plan)).not.toEqual(
          expect.arrayContaining(['limits', 'twoCheckoutPlanId', 'stripePriceId', '__v'])
        );
      }
    });

    it('are the same for a database whose plans were stored under earlier rules', async () => {
      // As the plan documents looked before QR codes on Free and a custom domain on Pro,
      // with a name and a price that the operator has changed since
      await Plan.collection.updateOne(
        { tier: 'free' },
        { $set: { 'features.qrCodes': false, 'features.linksLimit': 25 } }
      );
      await Plan.collection.updateOne(
        { tier: 'pro' },
        { $set: { 'features.customDomains': 0, price: 12.5, name: 'Professional' } }
      );
      const user = await createUser();

      const plans = await shownPlans(user);
      expect(plans.free.features).toMatchObject({ qrCodes: true, linksLimit: 50 });
      expect(plans.pro).toMatchObject({ price: 12.5, name: 'Professional' });
      expect(plans.pro.features).toMatchObject({ customDomains: 1 });

      await User.updateOne(
        { _id: user.id },
        { plan: { type: 'pro', startDate: new Date(), endDate: new Date(Date.now() + 30 * DAY_MS) } }
      );
      const current = await call(user, 'get', '/subscriptions/current');
      expect(current.body.data.subscription.planDetails).toMatchObject({
        tier: 'pro',
        price: 12.5,
        name: 'Professional',
        features: { customDomains: 1, qrCodes: true },
      });
      const usage = await call(user, 'get', '/subscriptions/usage');
      expect(usage.body.data.usage.domains).toEqual({ used: 0, limit: 1, percentage: 0 });

      // The next start brings the stored copy in line and keeps the operator's changes
      await ensureDefaultPlans();
      const stored = await Plan.findOne({ tier: 'pro' }).orFail();
      expect(stored).toMatchObject({ price: 12.5, name: 'Professional' });
      expect(stored.features.customDomains).toBe(1);
      expect((await Plan.findOne({ tier: 'free' }).orFail()).features).toMatchObject({
        qrCodes: true,
        linksLimit: 50,
      });
      expect((await shownPlans(user)).pro).toMatchObject({ price: 12.5, name: 'Professional' });
    });

    it('charges the price that the operator has set', async () => {
      await Plan.collection.updateOne({ tier: 'pro' }, { $set: { price: 12.5 } });
      await ensureDefaultPlans();
      const user = await createUser();

      const { amount } = await checkout(user);

      expect(amount).toBe(12.5);
    });
  });

  it('keeps a hash of the address of the customer, never the address itself', async () => {
    const user = await createUser();
    const { paymentId } = await checkout(user);

    const payment = await Payment.collection.findOne({ _id: (await loadPayment(paymentId))._id });
    expect(payment?.metadata.ipAddress).toBe(hashIp(clientIp));
    const logs = await PaymentLog.collection.find({ action: 'CHECKOUT_INITIATED' }).toArray();
    expect(logs.map((log) => log.ipAddress)).toEqual([hashIp(clientIp)]);

    // The sender of a notification, accepted or not, is recorded the same way
    await sendIpn(ipnFields({ transactionId: 'TXN_1', amount: 9 }));
    const rejected = await PaymentLog.collection.findOne({ action: 'WEBHOOK_REJECTED' });
    expect(rejected?.ipAddress).toBe(hashIp(clientIp));
  });

  it('requires authentication everywhere except on the webhook', async () => {
    const id = '507f1f77bcf86cd799439011';
    const routes: [Method, string][] = [
      ['get', '/subscriptions/plans'],
      ['get', '/subscriptions/current'],
      ['get', '/subscriptions/usage'],
      ['get', '/subscriptions/quota-warnings'],
      ['get', '/subscriptions/proration?targetTier=pro'],
      ['post', '/subscriptions/upgrade'],
      ['post', '/subscriptions/downgrade'],
      ['post', '/subscriptions/cancel'],
      ['post', '/subscriptions/reactivate'],
      ['put', '/subscriptions/payment-method'],
      ['post', '/payments/checkout'],
      ['post', '/payments/verify'],
      ['get', '/payments'],
      ['get', '/payments/history'],
      ['get', '/payments/stats'],
      ['get', `/payments/${id}`],
      ['get', `/payments/${id}/invoice`],
      ['get', `/payments/invoice/${id}`],
      ['post', `/payments/${id}/retry`],
      ['post', `/payments/${id}/refund`],
    ];
    for (const [method, path] of routes) {
      const { status } = await call(undefined, method, path);
      expect(`${method} ${path} ${status}`).toBe(`${method} ${path} 401`);
    }
  });

  describe('checkout', () => {
    it('creates a pending payment and a signed link for the plan price', async () => {
      const user = await createUser();
      const response = await call(user, 'post', '/payments/checkout', { planId: await planId('pro') });

      expect(response.status).toBe(201);
      const { checkoutUrl, paymentId, transactionId, amount } = response.body.data;
      const url = new URL(checkoutUrl);
      expect(url.origin).toBe('https://secure.2checkout.com');
      expect(url.searchParams.get('price')).toBe('USD:9.00');
      expect(url.searchParams.get('order-ext-ref')).toBe(transactionId);
      expect(url.searchParams.get('signature')).toMatch(/^[0-9a-f]{64}$/);
      expect(amount).toBe(9);
      expect((await loadPayment(paymentId)).status).toBe('pending');
      expect((await reload(user)).plan.type).toBe('free');
    });

    it('refuses the free plan and redirects to other sites', async () => {
      const user = await createUser();
      const free = await call(user, 'post', '/payments/checkout', { planId: await planId('free') });
      const redirect = await call(user, 'post', '/payments/checkout', {
        planId: await planId('pro'),
        successUrl: 'https://evil.example/steal',
      });
      const own = await call(user, 'post', '/payments/checkout', {
        planId: await planId('pro'),
        successUrl: `${config.FRONTEND_URL}/dashboard/billing`,
      });
      expect([free.status, redirect.status, own.status]).toEqual([400, 400, 201]);
    });
  });

  describe('payment notifications', () => {
    it('activates the plan and returns the signed receipt', async () => {
      const user = await createUser();
      const session = await checkout(user);
      const response = await sendIpn(sign(ipnFields(session)));

      expect(response.status).toBe(200);
      expect(response.text).toMatch(/^<sig algo="sha256" date="\d{14}">[0-9a-f]{64}<\/sig>$/);

      const { plan, quota } = await reload(user);
      expect(plan).toMatchObject({ type: 'pro', autoRenew: true });
      expect(plan.endDate!.getTime()).toBeGreaterThan(Date.now() + 27 * DAY_MS);
      expect(quota.linksLimit).toBe(1000);

      const payment = await call(user, 'get', `/payments/${session.paymentId}`);
      expect(payment.body.data.payment.status).toBe('completed');
      expect(payment.body.data.payment).not.toHaveProperty('metadata');
    });

    it('applies a notification once when it is replayed concurrently', async () => {
      const user = await createUser();
      const session = await checkout(user);
      const notification = sign(ipnFields(session));

      const responses = await Promise.all(Array.from({ length: 5 }, () => sendIpn(notification)));
      expect(responses.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200]);
      const { endDate } = (await reload(user)).plan;

      expect((await sendIpn(notification)).status).toBe(200);
      expect((await reload(user)).plan.endDate).toEqual(endDate);
      expect(endDate!.getTime()).toBeLessThan(Date.now() + 32 * DAY_MS);
      expect(await Payment.countDocuments({ userId: user.id })).toBe(1);
      expect(await countLogs({ action: 'WEBHOOK_DUPLICATE' })).toBeGreaterThan(0);
    });

    it('extends the subscription once per renewal order', async () => {
      const user = await createUser();
      const session = await checkout(user);
      await sendIpn(sign(ipnFields(session)));
      const firstEnd = (await reload(user)).plan.endDate!;

      const renewal = sign(
        ipnFields(session, {
          REFNO: '55667788',
          REFNOEXT: '',
          ORIGINAL_REFNOEXT: session.transactionId,
        })
      );
      const responses = await Promise.all([sendIpn(renewal), sendIpn(renewal), sendIpn(renewal)]);

      expect(responses.map(({ status }) => status)).toEqual([200, 200, 200]);
      const { endDate } = (await reload(user)).plan;
      expect(endDate!.getTime()).toBeGreaterThan(firstEnd.getTime() + 27 * DAY_MS);
      expect(endDate!.getTime()).toBeLessThan(firstEnd.getTime() + 32 * DAY_MS);
      expect(await Payment.countDocuments({ userId: user.id })).toBe(2);
    });

    it('rejects and records an invalid signature', async () => {
      const user = await createUser();
      const session = await checkout(user);
      const valid = sign(ipnFields(session));

      const tampered = await sendIpn({ ...valid, IPN_TOTALGENERAL: '900.00' });
      const wrongSecret = await sendIpn(sign(ipnFields(session), 'guess'));
      const unsigned = await sendIpn(ipnFields(session));

      expect([tampered.status, wrongSecret.status, unsigned.status]).toEqual([400, 400, 400]);
      expect((await reload(user)).plan.type).toBe('free');
      expect((await loadPayment(session.paymentId)).status).toBe('pending');
      expect(
        await countLogs({ action: 'WEBHOOK_REJECTED', 'details.reason': 'invalid_signature' })
      ).toBe(3);
    });

    it.each([
      ['amount', { IPN_TOTALGENERAL: '1.00' }, /^Amount mismatch/],
      ['currency', { CURRENCY: 'IDR' }, /^Currency mismatch/],
    ])('does not activate a plan on a wrong %s', async (_name, overrides, problem) => {
      const user = await createUser();
      const session = await checkout(user);

      // Acknowledged, because sending it again would not change anything
      expect((await sendIpn(sign(ipnFields(session, overrides)))).status).toBe(200);

      expect((await reload(user)).plan.type).toBe('free');
      expect((await loadPayment(session.paymentId)).status).toBe('pending');
      const log = await PaymentLog.findOne({
        paymentId: session.paymentId,
        action: 'PAYMENT_REVIEW_REQUIRED',
      }).orFail();
      expect(log.details.problem).toMatch(problem);
    });

    it('accepts test orders in sandbox mode only', async () => {
      const user = await createUser();
      const session = await checkout(user);
      const notification = sign(ipnFields(session, { TEST_ORDER: '1' }));

      expect((await sendIpn(notification)).status).toBe(200);
      expect((await reload(user)).plan.type).toBe('free');
      const log = await PaymentLog.findOne({ action: 'WEBHOOK_REJECTED' }).orFail();
      expect(log.details).toMatchObject({
        reason: 'test_order',
        claimedTransactionId: session.transactionId,
      });

      process.env.TWOCHECKOUT_SANDBOX = 'true';
      expect((await sendIpn(notification)).status).toBe(200);
      expect((await reload(user)).plan.type).toBe('pro');
    });

    it('answers 404 for an unknown order', async () => {
      const response = await sendIpn(sign(ipnFields({ transactionId: 'TXN_unknown', amount: 9 })));
      expect(response.status).toBe(404);
    });
  });

  describe("another user's payment", () => {
    it('cannot be verified, viewed, retried or invoiced', async () => {
      const owner = await createUser();
      const stranger = await createUser();
      const pending = await checkout(owner);
      const { paymentId } = await buy(owner);
      const failed = await checkout(await createUser());
      await (await loadPayment(failed.paymentId)).markAsFailed('Declined');
      gateway.mockClear();

      const responses = [
        await call(stranger, 'post', '/payments/verify', { transactionId: pending.transactionId }),
        await call(stranger, 'get', `/payments/${paymentId}`),
        await call(stranger, 'get', `/payments/${paymentId}/invoice`),
        await call(stranger, 'get', `/payments/invoice/${paymentId}`),
        await call(stranger, 'post', `/payments/${failed.paymentId}/retry`),
      ];
      expect(responses.map(({ status }) => status)).toEqual([403, 403, 403, 403, 403]);
      expect(gateway).not.toHaveBeenCalled();

      const history = await call(stranger, 'get', '/payments');
      expect(history.body.data.data).toEqual([]);

      const invoice = await call(owner, 'get', `/payments/${paymentId}/invoice`);
      expect(invoice.status).toBe(200);
      expect(invoice.body.data.invoice).toMatchObject({ total: 9, status: 'paid' });
      expect(invoice.body.data.invoice.customer.email).toBe(owner.email);
    });

    it('does not upgrade the user who presents its transaction ID', async () => {
      const owner = await createUser();
      const stranger = await createUser();
      const session = await checkout(owner);
      const response = await call(stranger, 'post', '/subscriptions/upgrade', {
        targetTier: 'pro',
        transactionId: session.transactionId,
      });
      expect(response.status).toBe(403);
      expect((await reload(stranger)).plan.type).toBe('free');
    });
  });

  describe('logging', () => {
    it('logs a gateway failure once, with its cause but without credentials', async () => {
      const user = await createUser();
      const { transactionId } = await checkout(user);
      gateway.mockImplementation(async (options: InternalAxiosRequestConfig) => {
        throw new AxiosError(`failed ${SECRET_KEY}`, 'ECONNABORTED', options);
      });

      const response = await call(user, 'post', '/payments/verify', { transactionId });

      expect(response.status).toBe(502);
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(getLogOutput()).toContain('GET /orders/ status=none code=ECONNABORTED');
    });

    it('logs an invalid signature once, as a security event', async () => {
      await sendIpn(ipnFields({ transactionId: 'TXN_1', amount: 9 }));
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(getLogOutput()).toContain('event=payment_webhook_signature_invalid');
    });

    it('logs a hash of an address that is not allowed to send notifications', async () => {
      process.env.WEBHOOK_ALLOWED_IPS = '192.0.2.0/24';
      const response = await sendIpn(ipnFields({ transactionId: 'TXN_1', amount: 9 }));
      expect(response.status).toBe(403);
      expect(getLogOutput()).toContain(hashIp(clientIp));
    });
  });

  describe('refunds and statistics', () => {
    it('are for admins only', async () => {
      const user = await createUser();
      const { paymentId } = await buy(user);

      const refund = await call(user, 'post', `/payments/${paymentId}/refund`, { reason: 'Please' });
      const stats = await call(user, 'get', '/payments/stats');

      expect([refund.status, stats.status]).toEqual([403, 403]);
      expect((await loadPayment(paymentId)).status).toBe('completed');
    });

    it('does not refund twice when two admins act at the same time', async () => {
      const user = await createUser();
      const admins = [await createUser('admin'), await createUser('admin')];
      // Refunding takes the payments:refund permission, which super admins hold
      await User.updateMany({ _id: { $in: admins.map(({ id }) => id) } }, { isSuperAdmin: true });
      const { paymentId } = await buy(user);

      const responses = await Promise.all(
        admins.map((admin) =>
          call(admin, 'post', `/payments/${paymentId}/refund`, { reason: 'Customer request' })
        )
      );

      const statuses = responses.map(({ status }) => status).sort();
      expect(statuses[0]).toBe(200);
      // The loser is told that a refund is in progress, or that it is done already
      expect([400, 409]).toContain(statuses[1]);
      expect(gatewayCalls('POST', /\/refund\/$/)).toHaveLength(1);
      expect(await loadPayment(paymentId)).toMatchObject({ status: 'refunded', refundAmount: 9 });
      expect((await reload(user)).plan.type).toBe('free');

      const stats = await call(admins[0], 'get', '/payments/stats');
      expect(stats.body.data.stats).toMatchObject({ totalRevenue: 0, refundedPayments: 1 });
    });
  });

  describe('subscription changes', () => {
    it('cancels immediately with a grace period, and reactivates the full period', async () => {
      const user = await createUser();
      await buy(user);
      const { endDate } = (await reload(user)).plan;

      const cancelled = await call(user, 'post', '/subscriptions/cancel', {
        reason: 'Too expensive',
        immediate: true,
      });
      expect(cancelled.status).toBe(200);
      expect(cancelled.body.data.gracePeriodDays).toBe(7);
      expect(gatewayCalls('DELETE', /\/renewal\/$/)).toHaveLength(1);
      const afterCancel = await reload(user);
      expect(afterCancel.plan).toMatchObject({ type: 'pro', autoRenew: false });
      expect(afterCancel.plan.endDate!.getTime()).toBeLessThan(endDate!.getTime());

      const reactivated = await call(user, 'post', '/subscriptions/reactivate');
      expect(reactivated.status).toBe(200);
      expect(gatewayCalls('POST', /\/renewal\/$/)).toHaveLength(1);
      const afterReactivate = await reload(user);
      expect(afterReactivate.plan.autoRenew).toBe(true);
      expect(afterReactivate.plan.endDate).toEqual(endDate);
    });

    it('charges the previewed amount for an upgrade and then replaces the old plan', async () => {
      const user = await createUser();
      await buy(user);

      const preview = await call(user, 'get', '/subscriptions/proration?targetTier=business');
      const { totalDue } = preview.body.data.proration;
      expect(totalDue).toBeLessThan(29);

      const upgrade = await call(user, 'post', '/subscriptions/upgrade', { targetTier: 'business' });
      expect(upgrade.status).toBe(200);
      expect(upgrade.body.data).toMatchObject({ requiresPayment: true, amount: totalDue });
      // Asking for an upgrade is not enough to get it
      expect((await reload(user)).plan.type).toBe('pro');

      await sendIpn(sign(ipnFields(upgrade.body.data, { REFNO: '77778888' })));
      const { plan, quota } = await reload(user);
      expect(plan.type).toBe('business');
      expect(quota).toMatchObject({ linksLimit: 10000, domainsLimit: 10 });
      expect(gatewayCalls('DELETE', /\/renewal\/$/)).toHaveLength(1);
    });

    it('keeps the plan until the end of the period after a downgrade', async () => {
      const user = await createUser();
      await buy(user, 'business');

      const response = await call(user, 'post', '/subscriptions/downgrade', { targetTier: 'free' });
      expect(response.status).toBe(200);

      const current = await call(user, 'get', '/subscriptions/current');
      expect(current.body.data.subscription).toMatchObject({
        plan: 'business',
        isActive: true,
        autoRenew: false,
        scheduledPlan: 'free',
      });

      await User.updateOne({ _id: user.id }, { 'plan.endDate': new Date(Date.now() - DAY_MS) });
      expect(await paymentService.checkExpiredSubscriptions()).toBe(1);
      const after = await call(user, 'get', '/subscriptions/current');
      expect(after.body.data.subscription).toMatchObject({ plan: 'free', scheduledPlan: null });
    });

    it('rejects changes that make no sense for the current plan', async () => {
      const user = await createUser();
      const cancel = await call(user, 'post', '/subscriptions/cancel', {});
      const reactivate = await call(user, 'post', '/subscriptions/reactivate');
      const downgrade = await call(user, 'post', '/subscriptions/downgrade', { targetTier: 'pro' });
      expect([cancel.status, reactivate.status, downgrade.status]).toEqual([400, 400, 400]);
    });
  });
});
