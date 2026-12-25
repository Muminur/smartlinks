import crypto from 'crypto';
import mongoose from 'mongoose';
import { Webhook, WebhookDelivery, IWebhookDocument } from '../../../../src/models/webhook.model';
import { webhookService } from '../../../../src/services/webhook.service';
import { LITERAL_URLS, NON_PUBLIC_ADDRESSES, PUBLIC_IP, SandboxNetwork } from '../network';

const network = new SandboxNetwork();
const userId = new mongoose.Types.ObjectId().toString();

const input = (url: string) => ({ name: 'hook', url, events: ['link.clicked' as const] });

/** Store a webhook directly, bypassing write-time checks, as an old record would be */
const storeRaw = async (url: string, extra: Record<string, unknown> = {}): Promise<IWebhookDocument> => {
  const { insertedId } = await Webhook.collection.insertOne({
    userId: new mongoose.Types.ObjectId(userId),
    name: 'stored',
    url,
    secret: 'stored-secret',
    events: ['link.clicked'],
    isActive: true,
    headers: {},
    retryCount: 0,
    maxRetries: 0,
    failureCount: 0,
    ...extra,
  } as any);
  return (await Webhook.findById(insertedId))!;
};

beforeAll(() => network.start());
afterAll(() => network.stop());
beforeEach(async () => {
  network.install();
  await Webhook.deleteMany({});
  await WebhookDelivery.deleteMany({});
});

describe('webhook creation', () => {
  it('creates a webhook with an unpredictable generated secret', async () => {
    const first = await webhookService.createWebhook(userId, input('https://public.test/hook'));
    const second = await webhookService.createWebhook(userId, input('https://public.test/hook'));

    expect(first.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(second.secret).not.toBe(first.secret);
    expect((await Webhook.findById(first._id))!.secret).toBe(first.secret);
  });

  it('does not replace the secret of a document loaded without it', async () => {
    const { _id } = await storeRaw('https://public.test/hook');
    const partial = (await Webhook.findById(_id).select('-secret'))!;
    partial.name = 'renamed';
    await partial.save();
    expect((await Webhook.findById(_id))!.secret).toBe('stored-secret');
  });

  it('accepts a custom port, and a host whose DNS does not answer yet', async () => {
    await expect(webhookService.createWebhook(userId, input('http://public.test:8080/'))).resolves.toBeTruthy();
    await expect(webhookService.createWebhook(userId, input('https://not-yet.test/'))).resolves.toBeTruthy();
  });
});

const REJECTED_URLS = [
  'file:///etc/passwd',
  'gopher://public.test/_x',
  'ftp://public.test/x',
  'http://user:pass@public.test/',
  'http://internal.test/',
  'not-a-url',
  ...LITERAL_URLS,
];

describe('write-time URL validation', () => {
  beforeEach(() => {
    network.hosts['internal.test'] = [[PUBLIC_IP, '10.0.0.5']];
  });

  it.each(REJECTED_URLS)('rejects %s on create', async (url) => {
    await expect(webhookService.createWebhook(userId, input(url))).rejects.toMatchObject({ statusCode: 400 });
    expect(await Webhook.countDocuments()).toBe(0);
  });

  it.each(REJECTED_URLS)('rejects %s on update', async (url) => {
    const { _id } = await storeRaw('https://public.test/hook');
    await expect(webhookService.updateWebhook(String(_id), userId, { url })).rejects.toMatchObject({
      statusCode: 400,
    });
    expect((await Webhook.findById(_id))!.url).toBe('https://public.test/hook');
  });

  it('rejects a bad scheme at the model level on save and on findOneAndUpdate', async () => {
    const { _id } = await storeRaw('https://public.test/hook');
    await expect(new Webhook({ userId, ...input('file:///etc/passwd') }).save()).rejects.toThrow(/URL/);
    await expect(
      Webhook.findOneAndUpdate({ _id }, { $set: { url: 'file:///etc/passwd' } })
    ).rejects.toThrow(/URL/);
  });

  it('leaves fields that were not supplied untouched on a partial update', async () => {
    const { _id } = await storeRaw('https://public.test/hook');
    // The controller always passes every key, undefined when absent from the body
    const updated = await webhookService.updateWebhook(String(_id), userId, {
      name: 'renamed',
      url: undefined,
      events: undefined,
    });
    expect(updated).toMatchObject({ name: 'renamed', url: 'https://public.test/hook' });
    expect([...updated!.events]).toEqual(['link.clicked']);
  });
});

describe('request-time protection', () => {
  it.each(NON_PUBLIC_ADDRESSES)('does not contact a host resolving to %s (%s)', async (_label, address) => {
    network.hosts['internal.test'] = [[address]];
    const webhook = await storeRaw('http://internal.test/admin');

    const result = await webhookService.testWebhook(webhook);

    expect(network.connections).toEqual([]);
    expect(result).toMatchObject({ success: false, error: expect.stringMatching(/non-public/) });
  });

  it.each(LITERAL_URLS)('does not contact %s', async (url) => {
    const webhook = await storeRaw(url);
    expect((await webhookService.testWebhook(webhook)).success).toBe(false);
    expect(network.connections).toEqual([]);
  });

  it('refuses when any one of several addresses is private', async () => {
    network.hosts['mixed.test'] = [[PUBLIC_IP, '10.0.0.5']];
    expect((await webhookService.testWebhook(await storeRaw('http://mixed.test/'))).success).toBe(false);
    expect(network.connections).toEqual([]);
  });

  it('blocks a host that was public at creation and private at delivery', async () => {
    network.hosts['rebind.test'] = [[PUBLIC_IP], ['127.0.0.1']];
    const webhook = await webhookService.createWebhook(userId, input('http://rebind.test/'));
    await Webhook.updateOne({ _id: webhook._id }, { maxRetries: 0 });

    await webhookService.triggerWebhooks(userId, 'link.clicked', { a: 1 });

    expect(network.connections).toEqual([]);
    const delivery = (await WebhookDelivery.findOne({ webhookId: webhook._id }))!;
    expect(delivery.success).toBe(false);
    expect(delivery.responseBody).toBeUndefined();
    expect((await Webhook.findById(webhook._id))!.failureCount).toBe(1);
  });

  it('resolves once per delivery and connects to that very address', async () => {
    network.hosts['rebind.test'] = [[PUBLIC_IP], ['127.0.0.1']];
    const result = await webhookService.testWebhook(await storeRaw('http://rebind.test/'));
    expect(result.success).toBe(true);
    expect(network.dnsCalls).toEqual(['rebind.test']);
    expect(network.connections).toEqual([{ host: 'rebind.test', address: PUBLIC_IP, port: 80 }]);
  });

  it('does not follow redirects', async () => {
    network.handler = (_req, res) => {
      res.writeHead(302, { Location: 'http://127.0.0.1/admin' }).end();
    };
    const result = await webhookService.testWebhook(await storeRaw('http://public.test/'));
    expect(result).toMatchObject({ success: false, statusCode: 302 });
    expect(network.requests).toHaveLength(1);
  });

  it('still records the failure of an old record whose URL is no longer acceptable', async () => {
    const webhook = await storeRaw('file:///etc/passwd');
    await webhookService.triggerWebhooks(userId, 'link.clicked', { a: 1 });
    expect((await Webhook.findById(webhook._id))!.failureCount).toBe(1);
    expect(await WebhookDelivery.countDocuments({ webhookId: webhook._id, success: false })).toBe(1);
  });
});

describe('delivery', () => {
  it('signs exactly the bytes sent, including the timestamp', async () => {
    const webhook = await webhookService.createWebhook(userId, input('http://public.test/hook'));

    await webhookService.triggerWebhooks(userId, 'link.clicked', { linkId: 'é1' });

    const [request] = network.requests;
    expect(request.method).toBe('POST');
    expect(request.headers['x-webhook-signature']).toBe(
      crypto.createHmac('sha256', webhook.secret).update(request.body).digest('hex')
    );
    const body = JSON.parse(request.body);
    expect(body).toMatchObject({ event: 'link.clicked', data: { linkId: 'é1' } });
    expect(body.timestamp).toBe(request.headers['x-webhook-timestamp']);
    expect(await WebhookDelivery.countDocuments({ webhookId: webhook._id, success: true })).toBe(1);
  });

  it('sends custom headers but not ones that forge the signature or the connection', async () => {
    const webhook = await storeRaw('http://public.test/hook', {
      headers: {
        Authorization: 'Bearer t',
        'x-webhook-signature': 'forged',
        'X-WEBHOOK-TIMESTAMP': 'forged',
        host: 'internal.example',
        'content-length': '1',
      },
    });

    await webhookService.triggerWebhooks(userId, 'link.clicked', { a: 1 });

    const [request] = network.requests;
    expect(request.headers.authorization).toBe('Bearer t');
    expect(request.headers.host).toBe('public.test');
    expect(request.headers['x-webhook-signature']).toBe(webhook.generateSignature(request.body));
    expect(request.headers['x-webhook-timestamp']).not.toBe('forged');
  });

  it('stores only a short excerpt of the response and none of its headers', async () => {
    network.handler = (_req, res) => {
      res.setHeader('Set-Cookie', 'session=topsecret');
      res.end('x'.repeat(5000));
    };
    await storeRaw('http://public.test/hook');
    await webhookService.triggerWebhooks(userId, 'link.clicked', { a: 1 });

    const stored = (await WebhookDelivery.findOne({}))!;
    expect(stored).toMatchObject({ success: true, statusCode: 200 });
    expect(stored.responseBody!.length).toBeLessThanOrEqual(500);
    expect(JSON.stringify(stored)).not.toContain('topsecret');
  });

  it('gives up on an oversize response', async () => {
    network.handler = (_req, res) => {
      res.end(Buffer.alloc(1024 * 1024, 'x'));
    };
    const result = await webhookService.testWebhook(await storeRaw('http://public.test/hook'));
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/maxContentLength/);
  });
});
