import mongoose from 'mongoose';
import { Webhook, WebhookDelivery, IWebhookDocument } from '../../../../src/models/webhook.model';
import { webhookService } from '../../../../src/services/webhook.service';
import { loggedLines } from '../logs';
import { SandboxNetwork } from '../network';

const network = new SandboxNetwork();
const userId = new mongoose.Types.ObjectId().toString();
const PRIVATE = /tok3n|hook-path|body-value|reply-value|10\.0\.0\.5|93\.184/;

const create = (host = 'public.test'): Promise<IWebhookDocument> =>
  webhookService.createWebhook(userId, {
    name: 'My hook',
    url: `http://${host}/hook-path?key=tok3n`,
    events: ['link.clicked'],
    headers: { Authorization: 'Bearer tok3n' },
  });

const expectCleanLogs = (webhook: IWebhookDocument): void => {
  const text = loggedLines().join('\n');
  expect(text).not.toMatch(PRIVATE);
  expect(text).not.toContain(webhook.secret);
  for (const { headers } of network.requests) {
    expect(text).not.toContain(headers['x-webhook-signature']);
  }
};

beforeAll(() => network.start());
afterAll(() => network.stop());
beforeEach(async () => {
  network.install();
  await Webhook.deleteMany({});
  await WebhookDelivery.deleteMany({});
});
afterEach(() => {
  webhookService.clearTimers();
});

it('logs successful and rejected deliveries without private data', async () => {
  const webhook = await create();
  await webhookService.triggerWebhooks(userId, 'link.clicked', { value: 'body-value' });
  network.handler = (_req, res) => {
    res.writeHead(500).end('reply-value');
  };
  await webhookService.triggerWebhooks(userId, 'link.clicked', { value: 'body-value' });

  expect(network.requests).toHaveLength(2);
  expect(loggedLines()).toEqual(
    expect.arrayContaining([
      'info: Webhook delivered successfully: My hook (link.clicked)',
      'warn: Webhook delivery failed: My hook reason=HTTP_500 (attempt 1)',
    ])
  );
  expectCleanLogs(webhook);
});

it('logs a blocked delivery by reason and gives the API a generic error', async () => {
  const webhook = await create('late.test'); // does not resolve yet
  network.hosts['late.test'] = [['10.0.0.5']];

  await webhookService.triggerWebhooks(userId, 'link.clicked', { value: 'body-value' });
  expect(loggedLines()).toContain('warn: Webhook delivery failed: My hook reason=BLOCKED_ADDRESS (attempt 1)');
  expectCleanLogs(webhook);

  expect(await webhookService.testWebhook(webhook)).toEqual({
    success: false,
    error: 'URL points to a non-public address',
  });
});

it('does not log error objects', async () => {
  jest.spyOn(Webhook, 'findActiveByEvent').mockRejectedValue(new Error('query tok3n'));
  await webhookService.triggerWebhooks(userId, 'link.clicked', {});
  expect(loggedLines()).toEqual(['error: Error triggering webhooks: Error']);
});

it('schedules retries that do not keep the process alive and can be cancelled', async () => {
  const schedule = jest.spyOn(global, 'setTimeout');
  await create();
  network.handler = (_req, res) => {
    res.writeHead(500).end();
  };
  await webhookService.triggerWebhooks(userId, 'link.clicked', {});

  const index = schedule.mock.calls.findIndex(([, delay]) => delay === 1000);
  const retry = schedule.mock.results[index].value as NodeJS.Timeout;
  expect(retry.hasRef()).toBe(false);

  webhookService.clearTimers();
  await new Promise((resolve) => setTimeout(resolve, 1300));
  expect(network.requests).toHaveLength(1);
});
