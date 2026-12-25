import request, { Response } from 'supertest';
import { Types } from 'mongoose';
import app from '../../../src/app';
import Ticket, {
  MAX_TICKET_MESSAGE_LENGTH,
  MAX_TICKET_RESPONSES,
  TICKET_CATEGORIES,
  TICKET_PRIORITIES,
  TicketStatus,
} from '../../../src/models/ticket.model';
import { authService } from '../../../src/services/auth.service';
import User from '../../../src/models/user.model';

type Method = 'get' | 'post' | 'patch';

interface Account {
  id: string;
  token: string;
}

const EMAIL_DOMAIN = 'ticket-api.com';
const VALID = { subject: 'Cannot log in', description: 'The login page shows an error.' };
const TICKET_KEYS = [
  'category',
  'createdAt',
  'description',
  'id',
  'priority',
  'resolvedAt',
  'responses',
  'status',
  'subject',
  'updatedAt',
];

let requestCount = 0;
const call = async (
  method: Method,
  url: string,
  token?: string,
  body?: object
): Promise<Response> => {
  requestCount += 1;
  let req = request(app)
    [method](`/api${url}`)
    .set('X-Forwarded-For', `10.1.${Math.floor(requestCount / 250)}.${(requestCount % 250) + 1}`);
  if (token) req = req.set('Authorization', `Bearer ${token}`);
  return body ? req.send(body) : req;
};

const createAccount = async (name: string, fields: object = {}): Promise<Account> => {
  const user = await User.create({
    email: `${name.toLowerCase()}@${EMAIL_DOMAIN}`,
    password: 'Secret123!',
    name,
    emailVerified: true,
    ...fields,
  });
  const { accessToken } = await authService.startSession(user);
  return { id: String(user._id), token: accessToken };
};

const insertTicket = async (owner: Account, fields: object = {}): Promise<string> => {
  const ticket = await Ticket.create({ userId: new Types.ObjectId(owner.id), ...VALID, ...fields });
  return String(ticket._id);
};

describe('Ticket Controller Integration Tests', () => {
  let alice: Account;
  let bob: Account;
  let admin: Account;

  const clear = async (): Promise<void> => {
    await Ticket.deleteMany({});
    await User.deleteMany({ email: new RegExp(`@${EMAIL_DOMAIN}$`) });
  };

  // New accounts for every test also mean fresh per-user rate limits
  beforeEach(async () => {
    await clear();
    alice = await createAccount('Alice');
    bob = await createAccount('Bob');
    admin = await createAccount('Grace', { role: 'admin' });
  });

  afterAll(clear);

  const reply = (id: string, message = 'Any news?', owner = alice): Promise<Response> =>
    call('post', `/tickets/${id}/responses`, owner.token, { message });

  describe('Access', () => {
    const routes = (id: string): Array<[Method, string, object?]> => [
      ['post', '/tickets', VALID],
      ['get', '/tickets'],
      ['get', `/tickets/${id}`],
      ['post', `/tickets/${id}/responses`, { message: 'Hello' }],
    ];

    it('should refuse anonymous and banned users on every route', async () => {
      const id = await insertTicket(alice);
      for (const [method, url, body] of routes(id)) {
        expect((await call(method, url, undefined, body)).status).toBe(401);
        expect((await call(method, url, `${alice.token}x`, body)).status).toBe(401);
      }

      await User.updateOne({ _id: alice.id }, { isBanned: true });
      for (const [method, url, body] of routes(id)) {
        expect((await call(method, url, alice.token, body)).status).toBe(403);
      }
      expect(await Ticket.countDocuments()).toBe(1);
    });

    it('should hide the tickets of other users on every route', async () => {
      const id = await insertTicket(alice, { subject: 'Private to Alice' });

      // An admin gets no special treatment on the user-facing API either
      for (const stranger of [bob, admin]) {
        const list = await call('get', '/tickets', stranger.token);
        expect(list.body.data).toEqual({
          tickets: [],
          pagination: { page: 1, limit: 10, total: 0, pages: 0 },
        });

        const unknown = await call('get', `/tickets/${new Types.ObjectId()}`, stranger.token);
        const foreign = await call('get', `/tickets/${id}`, stranger.token);
        expect(foreign.status).toBe(404);
        expect(foreign.body).toEqual(unknown.body);

        expect((await reply(id, 'Hi', stranger)).status).toBe(404);
      }

      // A ticket cannot be opened in somebody else's name
      const forged = await call('post', '/tickets', bob.token, { ...VALID, userId: alice.id });
      expect(forged.status).toBe(201);
      expect(await Ticket.countDocuments({ userId: alice.id })).toBe(1);
      expect((await Ticket.findById(id))?.responses).toHaveLength(0);
    });

    it('should answer 400 to a malformed ID', async () => {
      expect((await call('get', '/tickets/nope', alice.token)).status).toBe(400);
      expect((await reply('nope')).status).toBe(400);
    });
  });

  describe('POST /api/tickets', () => {
    it('should open a ticket with the default category and priority', async () => {
      const res = await call('post', '/tickets', alice.token, {
        subject: `  ${VALID.subject}  `,
        description: 'Line one\r\n\tLine two <b>& more</b>',
        status: 'closed',
        assignedTo: bob.id,
      });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      const { ticket } = res.body.data;
      expect(Object.keys(ticket).sort()).toEqual(TICKET_KEYS);
      expect(ticket).toMatchObject({
        subject: VALID.subject,
        description: 'Line one\n\tLine two <b>& more</b>',
        status: 'open',
        priority: 'medium',
        category: 'other',
        resolvedAt: null,
        responses: [],
      });

      const stored = await Ticket.findById(ticket.id);
      expect(String(stored?.userId)).toBe(alice.id);
      expect(stored?.assignedTo).toBeUndefined();
    });

    it('should accept the longest texts and every enum value is known to the model', async () => {
      const res = await call('post', '/tickets', alice.token, {
        subject: 'x'.repeat(200),
        description: 'x'.repeat(MAX_TICKET_MESSAGE_LENGTH),
        category: TICKET_CATEGORIES[1],
        priority: TICKET_PRIORITIES[3],
      });
      expect(res.status).toBe(201);
      expect(res.body.data.ticket).toMatchObject({ category: 'billing', priority: 'urgent' });
    });

    it.each([
      ['no body', undefined],
      ['a short subject', { ...VALID, subject: '  ab  ' }],
      ['a long subject', { ...VALID, subject: 'x'.repeat(201) }],
      ['a short description', { ...VALID, description: 'too short' }],
      ['a long description', { ...VALID, description: 'x'.repeat(MAX_TICKET_MESSAGE_LENGTH + 1) }],
      ['a control character', { ...VALID, description: 'Terminal \u001b[31m escape' }],
      ['a NUL in the subject', { ...VALID, subject: 'Hello\u0000there' }],
      ['an unknown category', { ...VALID, category: 'gossip' }],
      ['an unknown priority', { ...VALID, priority: 'asap' }],
      ['an object as subject', { ...VALID, subject: { $gt: '' } }],
    ])('should answer 400 to %s', async (_label, body) => {
      expect((await call('post', '/tickets', alice.token, body)).status).toBe(400);
      expect(await Ticket.countDocuments()).toBe(0);
    });

    it('should cap the number of unresolved tickets per user', async () => {
      for (let index = 0; index < 9; index++) {
        await insertTicket(alice, { status: index % 2 ? 'open' : 'in_progress' });
      }
      await insertTicket(alice, { status: 'resolved' });
      await insertTicket(alice, { status: 'closed' });
      await insertTicket(bob);

      // Simultaneous requests cannot slip past the cap either
      const responses = await Promise.all(
        [1, 2].map(() => call('post', '/tickets', alice.token, VALID))
      );
      expect(responses.filter(({ status }) => status === 201).length).toBeLessThanOrEqual(1);
      const active = { userId: alice.id, status: { $in: ['open', 'in_progress'] } };
      expect(await Ticket.countDocuments(active)).toBeLessThanOrEqual(10);

      await insertTicket(alice);
      const refused = await call('post', '/tickets', alice.token, VALID);
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toContain('10');
      expect((await call('post', '/tickets', bob.token, VALID)).status).toBe(201);
    });

    it('should limit new tickets to 5 per hour per user', async () => {
      // Rejected input does not use up the allowance
      expect((await call('post', '/tickets', alice.token, {})).status).toBe(400);

      const statuses: number[] = [];
      for (let attempt = 0; attempt < 6; attempt++) {
        statuses.push((await call('post', '/tickets', alice.token, VALID)).status);
      }
      expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
      expect((await call('post', '/tickets', bob.token, VALID)).status).toBe(201);
    });
  });

  describe('GET /api/tickets', () => {
    it('should page through own tickets, newest first', async () => {
      const day = 24 * 60 * 60 * 1000;
      for (const [subject, age] of [['Middle', 2], ['Oldest', 3], ['Newest', 1]] as const) {
        await insertTicket(alice, { subject, createdAt: new Date(Date.now() - age * day) });
      }
      await insertTicket(bob);

      const first = await call('get', '/tickets?page=1&limit=2', alice.token);
      expect(first.status).toBe(200);
      expect(first.body.data.tickets.map((t: { subject: string }) => t.subject)).toEqual([
        'Newest',
        'Middle',
      ]);
      expect(first.body.data.pagination).toEqual({ page: 1, limit: 2, total: 3, pages: 2 });
      expect(Object.keys(first.body.data.tickets[0]).sort()).toEqual(TICKET_KEYS);

      const second = await call('get', '/tickets?page=2&limit=2', alice.token);
      expect(second.body.data.tickets).toHaveLength(1);
    });

    it('should filter by status', async () => {
      await insertTicket(alice);
      await insertTicket(alice, { status: 'closed' });
      const res = await call('get', '/tickets?status=closed', alice.token);
      expect(res.body.data.tickets).toHaveLength(1);
      expect(res.body.data.pagination.total).toBe(1);
    });

    it.each(['limit=51', 'limit=0', 'page=0', 'page=x', 'status=lost', 'status=open&status=closed'])(
      'should answer 400 to %s',
      async (query) => {
        expect((await call('get', `/tickets?${query}`, alice.token)).status).toBe(400);
      }
    );
  });

  describe('Conversation', () => {
    it('should carry replies between the user and the admin API', async () => {
      const created = await call('post', '/tickets', alice.token, VALID);
      const { id } = created.body.data.ticket;

      expect((await reply(id, '$status is not a field')).status).toBe(200);

      const seen = await call('get', `/admin/tickets/${id}`, admin.token);
      expect(seen.body.data.ticket.responses).toMatchObject([
        { message: '$status is not a field', isAdmin: false, respondedBy: { name: 'Alice' } },
      ]);
      const answered = await call('patch', `/admin/tickets/${id}`, admin.token, {
        status: 'in_progress',
        adminResponse: 'We are looking into it.',
      });
      expect(answered.status).toBe(200);

      const res = await call('get', `/tickets/${id}`, alice.token);
      expect(res.status).toBe(200);
      const { ticket } = res.body.data;
      expect(Object.keys(ticket).sort()).toEqual(TICKET_KEYS);
      expect(ticket.status).toBe('in_progress');
      expect(ticket.responses).toEqual([
        {
          message: '$status is not a field',
          isAdmin: false,
          authorName: 'Alice',
          createdAt: expect.any(String),
        },
        {
          message: 'We are looking into it.',
          isAdmin: true,
          authorName: 'Support',
          createdAt: expect.any(String),
        },
      ]);

      // Nothing identifies the admin, here or in the list
      const list = await call('get', '/tickets', alice.token);
      for (const { text } of [res, list]) {
        expect(text).not.toMatch(/Grace|grace@|assignedTo|respondedBy|userId/);
        expect(text).not.toContain(admin.id);
      }
    });

    it.each(['open', 'in_progress'] as TicketStatus[])(
      'should keep the status when replying to a ticket that is %s',
      async (status) => {
        const res = await reply(await insertTicket(alice, { status }));
        expect(res.status).toBe(200);
        expect(res.body.data.ticket.status).toBe(status);
      }
    );

    it('should reopen a resolved ticket when the user replies', async () => {
      const id = await insertTicket(alice);
      await call('patch', `/admin/tickets/${id}`, admin.token, { status: 'resolved' });
      const resolved = await call('get', `/tickets/${id}`, alice.token);
      expect(resolved.body.data.ticket).toMatchObject({
        status: 'resolved',
        resolvedAt: expect.any(String),
      });

      const res = await reply(id, 'It still happens');
      expect(res.status).toBe(200);
      expect(res.body.data.ticket).toMatchObject({ status: 'open', resolvedAt: null });
      expect(res.body.data.ticket.responses).toHaveLength(1);
      expect(res.body.data.ticket.updatedAt > resolved.body.data.ticket.updatedAt).toBe(true);
    });

    it('should refuse replies to a closed ticket', async () => {
      const id = await insertTicket(alice, { status: 'closed' });
      expect((await reply(id)).status).toBe(409);
      expect((await Ticket.findById(id))?.responses).toHaveLength(0);
    });

    it('should refuse replies beyond the response limit', async () => {
      const response = { message: 'x', respondedBy: new Types.ObjectId(alice.id) };
      const id = await insertTicket(alice, {
        responses: Array.from({ length: MAX_TICKET_RESPONSES }, () => response),
      });
      expect((await reply(id)).status).toBe(409);
      expect((await Ticket.findById(id))?.responses).toHaveLength(MAX_TICKET_RESPONSES);
    });

    it('should answer 400 to an invalid message', async () => {
      const id = await insertTicket(alice);
      const url = `/tickets/${id}/responses`;
      const messages = ['', '   ', 'x'.repeat(MAX_TICKET_MESSAGE_LENGTH + 1), 'bell\u0007', 5, null];
      expect((await call('post', url, alice.token)).status).toBe(400);
      for (const message of messages) {
        expect((await call('post', url, alice.token, { message })).status).toBe(400);
      }
    });

    it('should limit replies to 20 per hour per user', async () => {
      const id = await insertTicket(alice);
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 21; attempt++) {
        statuses.push((await reply(id)).status);
      }
      expect(statuses).toEqual([...Array(20).fill(200), 429]);

      const other = await insertTicket(bob);
      expect((await reply(other, 'Hi', bob)).status).toBe(200);
    });
  });
});
