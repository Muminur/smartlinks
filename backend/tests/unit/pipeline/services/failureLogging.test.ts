import express, { NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { inspect } from 'util';
import axios from 'axios';
import User from '../../../../src/models/user.model';
import authRoutes from '../../../../src/routes/auth.routes';
import { config } from '../../../../src/config/env';
import { authService } from '../../../../src/services/auth.service';
import { emailService } from '../../../../src/services/email.service';
import {
  authenticateToken,
  authorizeRoles,
  extractUserId,
} from '../../../../src/middleware/auth.middleware';
import { errorHandler, notFound } from '../../../../src/middleware/errorMiddleware';
import { InternalServerError, ValidationError } from '../../../../src/utils/errorHandler';
import { logger } from '../../../../src/utils/logger';
import { UserRole } from '../../../../src/types';

jest.mock('../../../../src/services/email.service', () => ({
  emailService: {
    sendVerificationEmail: jest.fn(),
    sendPasswordResetEmail: jest.fn(),
    sendWelcomeEmail: jest.fn(),
    sendPasswordChangedEmail: jest.fn(),
  },
}));

let thrown: unknown;
const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use(cookieParser());
app.use('/api/auth', authRoutes);
app.get('/api/extract', extractUserId, (_req, res) => void res.json({}));
app.get('/api/admin', authenticateToken, authorizeRoles(UserRole.ADMIN), (_req, res) => void res.json({}));
app.get('/api/throw', (_req: Request, _res: Response, next: NextFunction) => next(thrown));
app.get('/api/partial', (_req, res) => {
  res.write('partial');
  throw new Error('late');
});
app.use(notFound);
app.use(errorHandler);

const LEVELS = ['error', 'warn', 'info'] as const;
/** Everything logged since the last call, as [level, message, metadata] */
const takeLog = () => {
  const entries = LEVELS.flatMap((level) =>
    (logger[level] as unknown as jest.Mock).mock.calls.map(([message, meta]) => ({
      level,
      message: String(message),
      meta,
    }))
  );
  LEVELS.forEach((level) => (logger[level] as unknown as jest.Mock).mockClear());
  return entries;
};
/** The one entry of an expected client outcome: a single line without a stack */
const takeQuietLine = (level: 'info' | 'warn' = 'info') => {
  const entries = takeLog();
  expect(entries).toHaveLength(1);
  expect(entries[0].level).toBe(level);
  expect(entries[0].message).not.toMatch(/\n/);
  expect(inspect(entries[0], { depth: 10 })).not.toMatch(/stack|\n\s+at |\.ts:\d/);
  return entries[0];
};

let ip = 0;
const send = (method: 'get' | 'post' | 'put', path: string) =>
  request(app)[method](path).set('X-Forwarded-For', `203.0.113.${++ip}`);
const credentials = { email: 'someone@example.com', password: 'Password123' };

describe('failure logging', () => {
  let userId: string;

  beforeEach(async () => {
    await User.deleteMany({});
    userId = String((await User.create({ ...credentials, name: 'Someone' }))._id);
    takeLog();
  });

  describe('expected client outcomes', () => {
    it.each(['/api/auth/me', '/api/extract', '/api/admin'])(
      'are one line for a missing, invalid, expired or ended session at %s',
      async (path) => {
        const { accessToken } = await authService.startSession((await User.findById(userId))!);
        await authService.revokeAllSessions(userId);
        const expired = jwt.sign({ id: userId }, config.JWT_SECRET, { expiresIn: -10 });
        takeLog();

        for (const token of [undefined, 'garbage', expired, accessToken]) {
          const call = send('get', path);
          await (token ? call.set('Authorization', `Bearer ${token}`) : call).expect(401);
          const { message, meta } = takeQuietLine();
          expect(message).toContain(`GET ${path} 401 UnauthorizedError`);
          expect(meta).toMatchObject({ method: 'GET', path, status: 401, code: 'UnauthorizedError' });
          if (token) expect(inspect({ message, meta })).not.toContain(token);
        }
      }
    );

    it('are one line for an invalid refresh', async () => {
      const token = 'not.a.token';
      await send('post', '/api/auth/refresh-token').set('Cookie', `refreshToken=${token}`).expect(401);
      const entry = takeQuietLine();
      expect(entry.message).toContain('POST /api/auth/refresh-token 401 UnauthorizedError');
      expect(inspect(entry)).not.toContain(token);
    });

    it('name the user when known', async () => {
      const { accessToken } = await authService.startSession((await User.findById(userId))!);
      takeLog();
      await send('get', '/api/admin').set('Authorization', `Bearer ${accessToken}`).expect(403);
      const { message, meta } = takeQuietLine();
      expect(message).toContain(`user=${userId}`);
      expect(meta).toMatchObject({ status: 403, code: 'ForbiddenError', userId });
    });

    it('are one line for a wrong password, a taken email, bad input and an unknown route', async () => {
      const wrong = { ...credentials, password: 'Wrong12345' };
      await send('post', '/api/auth/login').send(wrong).expect(401);
      const lines = [takeQuietLine()];
      await send('post', '/api/auth/register').send({ ...credentials, name: 'Someone' }).expect(409);
      lines.push(takeQuietLine());
      await send('post', '/api/auth/login').send({ email: 'nope', password: 'Secret-pw1' }).expect(400);
      lines.push(takeQuietLine());
      await send('get', '/nowhere?token=s3cret&q=someone%40example.com').expect(404);
      lines.push(takeQuietLine());
      expect(inspect(lines, { depth: 10 })).not.toMatch(
        /Wrong12345|Password123|Secret-pw1|s3cret|someone(@|%40)/
      );
    });

    it('do not repeat submitted values', async () => {
      thrown = new ValidationError(
        '"password" with value "hunter2" fails to match\nFAKE LINE, Path `pin` (`1234`) is too short, a@example.com'
      );
      await send('get', '/api/throw').expect(400);
      expect(inspect(takeQuietLine())).not.toMatch(/hunter2|1234|a@example/);
    });

    it('of a resend request are not errors either', async () => {
      await send('post', '/api/auth/resend-verification').send({ email: 'nobody@example.com' }).expect(200);
      await new Promise((resolve) => setTimeout(resolve, 100));
      takeQuietLine();
    });
  });

  describe('security events', () => {
    it('refresh token reuse is one warning naming event and user', async () => {
      const { refreshToken } = await authService.startSession((await User.findById(userId))!);
      await authService.refreshToken(refreshToken);
      const later = Date.now() + 31000;
      jest.spyOn(Date, 'now').mockReturnValue(later);
      takeLog();
      await send('post', '/api/auth/refresh-token').set('Cookie', `refreshToken=${refreshToken}`).expect(401);
      const { message, meta } = takeQuietLine('warn');
      expect(message).toContain('event=refresh_token_reuse');
      expect(meta).toMatchObject({ event: 'refresh_token_reuse', userId, status: 401 });
    });

    it.each(['google', 'github'])('a wrong OAuth state (%s) is one warning', async (provider) => {
      await send('get', `/api/auth/${provider}/callback?code=s3cret&state=forged`).expect(302);
      const entry = takeQuietLine('warn');
      expect(entry.message).toContain('event=oauth_state_mismatch');
      expect(entry.meta).toMatchObject({ event: 'oauth_state_mismatch' });
      expect(inspect(entry)).not.toMatch(/s3cret|forged/);
    });

    it.each(['google', 'github'])('a sign-in refused at %s is not one', async (provider) => {
      await send('get', `/api/auth/${provider}/callback?error=access_denied%0AFAKE`).expect(302);
      expect(takeQuietLine().message).toContain('access_denied');
    });
  });

  describe('real failures', () => {
    const takeError = () => {
      const entries = takeLog().filter(({ level }) => level === 'error');
      expect(entries).toHaveLength(1);
      expect(entries[0].meta.stack).toMatch(/\n\s+at /);
      return entries[0];
    };

    it.each([new TypeError('x is not a function'), new InternalServerError('broken')])(
      'are one error with a stack (%s)',
      async (error) => {
        thrown = error;
        await send('get', '/api/throw?pwd=hunter2').expect(500);
        const entry = takeError();
        expect(entry.message).toContain('GET /api/throw?pwd=[REDACTED] 500');
        expect(entry.message).toContain((error as Error).message);
      }
    );

    it('in the authentication, a service or a controller are logged once too', async () => {
      const token = jwt.sign({ id: userId }, config.JWT_SECRET, { expiresIn: '15m' });
      jest.spyOn(User, 'findById').mockImplementation(() => {
        throw new Error('database down');
      });
      await send('get', '/api/auth/me').set('Authorization', `Bearer ${token}`).expect(500);
      takeError();
      jest.spyOn(User, 'findOne').mockImplementation(() => {
        throw new Error('database down for someone@example.com');
      });
      await send('post', '/api/auth/login').send(credentials).expect(500);
      expect(inspect(takeError())).not.toContain('someone@');
    });

    it('after the response has started are logged once', async () => {
      const console = jest.spyOn(global.console, 'error').mockImplementation(() => undefined);
      app.set('env', 'production'); // Express itself only stays silent in "test"
      try {
        await expect(send('get', '/api/partial')).rejects.toThrow();
      } finally {
        app.set('env', 'test');
      }
      takeError();
      expect(console).not.toHaveBeenCalled();
    });

    it.each([
      ['forgot-password', 'sendPasswordResetEmail'],
      ['resend-verification', 'sendVerificationEmail'],
    ] as const)('to send an email are left to the email service (%s)', async (path, method) => {
      // The real service logs the failure, and then throws
      (emailService[method] as jest.Mock).mockImplementation(async () => {
        logger.error('Email not sent');
        throw new Error('smtp down');
      });
      const answer = (email: string) => send('post', `/api/auth/${path}`).send({ email }).expect(200);
      const known = await answer(credentials.email);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(takeLog().map(({ message }) => message)).toEqual(['Email not sent']);
      expect(known.body).toEqual((await answer('nobody@example.com')).body);
    });

    it.each(['forgot-password', 'resend-verification'])('of the database are still logged by %s', async (path) => {
      jest.spyOn(User, 'findOne').mockImplementation(() => {
        throw new Error('database down');
      });
      await send('post', `/api/auth/${path}`).send({ email: `${path}@example.com` }).expect(200);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(takeError().meta.status).toBe(500);
    });

    it('of an OAuth provider are logged once, without the request', async () => {
      const start = await send('get', '/api/auth/google');
      const state = new URL(start.headers.location).searchParams.get('state');
      const failure = new axios.AxiosError('Request failed', 'ERR', { data: 's3cret' } as never);
      jest.spyOn(axios, 'post').mockRejectedValue(failure);
      await send('get', `/api/auth/google/callback?code=s3cret&state=${state}`)
        .set('Cookie', String(start.headers['set-cookie']).split(';')[0])
        .expect(302);
      expect(inspect(takeError(), { depth: 10 })).not.toContain('s3cret');
    });
  });

  describe('causes', () => {
    const chain = (depth: number): Error =>
      new Error(`level ${depth}`, depth > 0 ? { cause: chain(depth - 1) } : undefined);

    it('of an unexpected error are logged down to the innermost stack, redacted', async () => {
      const root = new RangeError('"pin" with value "1234" for someone@example.com');
      thrown = new Error('outer', { cause: new TypeError('middle', { cause: root }) });
      await send('get', '/api/throw').expect(500);
      const [{ level, meta }, ...others] = takeLog();
      expect(others).toEqual([]);
      expect(level).toBe('error');
      const [outer, middle, inner] = meta.stack.split('\nCaused by: ');
      expect(outer).toMatch(/^Error: outer\n\s+at /);
      expect(middle).toBe('TypeError: middle');
      expect(inner).toMatch(/^RangeError: "pin" with value \[REDACTED\].*\n\s+at /);
      expect(meta.stack).not.toMatch(/1234|someone@/);
    });

    it('are limited to three, also when circular', async () => {
      thrown = chain(6);
      await send('get', '/api/throw').expect(500);
      const [{ meta }] = takeLog();
      expect(meta.stack.match(/Caused by: .*/g)).toEqual([5, 4, 3].map((n) => `Caused by: Error: level ${n}`));

      const loop: Error & { cause?: unknown } = new Error('loop');
      loop.cause = loop;
      thrown = loop;
      await send('get', '/api/throw').expect(500);
      expect(takeLog()).toHaveLength(1);
    });

    it('that are not errors do not reveal their contents', async () => {
      thrown = new Error('outer', { cause: { token: 's3cret' } });
      await send('get', '/api/throw').expect(500);
      expect(inspect(takeLog(), { depth: 10 })).not.toContain('s3cret');
    });

    it('of an expected outcome add only name and code to the line', async () => {
      const cause = Object.assign(new TypeError('private detail'), { code: 'ERR_X' });
      thrown = Object.assign(new ValidationError('Bad file'), { cause });
      await send('get', '/api/throw').expect(400);
      const entry = takeQuietLine();
      expect(entry.message).toBe('GET /api/throw 400 ValidationError - Bad file (cause: TypeError ERR_X)');
      expect(inspect(entry)).not.toContain('private detail');
    });
  });

  it('keeps email addresses out of the log of a normal session', async () => {
    const registered = { ...credentials, email: 'newcomer@example.com', name: 'New' };
    await send('post', '/api/auth/register').send(registered).expect(201);
    const response = await send('post', '/api/auth/login').send(credentials).expect(200);
    const [cookie] = String(response.headers['set-cookie']).split(';');
    await send('post', '/api/auth/refresh-token').set('Cookie', cookie).expect(200);
    await authService.forgotPassword(credentials.email);
    await authService.forgotPassword('nobody@example.com');
    await authService.resendVerificationEmail(credentials.email);
    await send('post', '/api/auth/logout').set('Cookie', cookie).expect(200);
    const entries = takeLog();
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.filter(({ level }) => level !== 'info')).toEqual([]);
    expect(inspect(entries, { depth: 10 })).not.toMatch(/\w@example\.com/);
  });
});
