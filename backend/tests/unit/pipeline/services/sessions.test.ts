import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import User, { hashToken } from '../../../../src/models/user.model';
import { config } from '../../../../src/config/env';
import { authService } from '../../../../src/services/auth.service';
import { emailService } from '../../../../src/services/email.service';
import { authenticateToken } from '../../../../src/middleware/auth.middleware';
import { errorHandler } from '../../../../src/middleware/errorMiddleware';
import {
  registerController,
  loginController,
  resetPasswordController,
  forgotPasswordController,
  refreshTokenController,
  changePasswordController,
  currentUserController,
  verifyEmailController,
} from '../../../../src/controllers/auth.controller';

jest.mock('../../../../src/services/email.service', () => ({
  emailService: {
    sendVerificationEmail: jest.fn(),
    sendPasswordResetEmail: jest.fn(),
    sendWelcomeEmail: jest.fn(),
    sendPasswordChangedEmail: jest.fn(),
  },
}));

const app = express();
app.use(express.json());
app.use(cookieParser());
app.post('/register', registerController);
app.post('/login', loginController);
app.post('/reset', resetPasswordController);
app.post('/forgot', forgotPasswordController);
app.post('/refresh', refreshTokenController);
app.get('/verify/:token', verifyEmailController);
app.get('/me', authenticateToken, currentUserController);
app.put('/change', authenticateToken, changePasswordController);
app.use(errorHandler);

const credentials = { email: 'user@example.com', password: 'Password123' };

describe('sessions', () => {
  beforeEach(async () => {
    await User.deleteMany({});
    await authService.register({ ...credentials, name: 'Some User' });
  });

  describe('banned users', () => {
    const ban = () => User.updateOne({ email: credentials.email }, { isBanned: true });

    it('cannot log in, and only learn of the ban with the right password', async () => {
      await ban();
      const response = await request(app).post('/login').send(credentials).expect(403);
      expect(response.body.error.code).toBe('ACCOUNT_BANNED');
      expect(response.headers['set-cookie']).toBeUndefined();

      const wrong = { ...credentials, password: 'Wrong12345' };
      const banned = await request(app).post('/login').send(wrong).expect(401);
      const unknown = await request(app)
        .post('/login')
        .send({ ...wrong, email: 'nobody@example.com' })
        .expect(401);
      expect(banned.body).toEqual(unknown.body);
    });

    it('cannot refresh a session', async () => {
      const { tokens } = await authService.login(credentials);
      await ban();
      const response = await request(app)
        .post('/refresh')
        .send({ refreshToken: tokens.refreshToken })
        .expect(403);
      expect(response.body.error.code).toBe('ACCOUNT_BANNED');
    });
  });

  describe('refresh tokens', () => {
    it('are accepted only with the pinned algorithm, and malformed ones give 401', async () => {
      const user = await User.findOne({ email: credentials.email }).select('+sessions');
      const [{ sid }] = user!.sessions!;
      const hs512 = jwt.sign({ id: user!.id, sid }, config.JWT_REFRESH_SECRET, { algorithm: 'HS512' });
      await User.updateOne({ _id: user!._id }, { 'sessions.0.tokenHash': hashToken(hs512) });

      const header = Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url');
      const notJson = `${header}.${Buffer.from('not json').toString('base64url')}.c2ln`;
      for (const refreshToken of [hs512, notJson, 'garbage', { $ne: null }]) {
        await request(app).post('/refresh').send({ refreshToken }).expect(401);
      }
    });

    it('answer 401, not 500, when the request has neither cookie nor body', async () => {
      const response = await request(app).post('/refresh').expect(401);
      expect(response.body.error.code).toBe('NO_REFRESH_TOKEN');
    });

    it('stop working after logout, password change and password reset', async () => {
      const revokers: Array<(accessToken: string) => Promise<unknown>> = [
        async (accessToken) => authService.logout(authService.verifyAccessToken(accessToken).id),
        async (accessToken) =>
          request(app)
            .put('/change')
            .set('Authorization', `Bearer ${accessToken}`)
            .send({ currentPassword: credentials.password, newPassword: credentials.password })
            .expect(200),
        async () => {
          await authService.forgotPassword(credentials.email);
          const token = (emailService.sendPasswordResetEmail as jest.Mock).mock.calls[0][1];
          await authService.resetPassword(token, credentials.password);
          // Single use
          await expect(authService.resetPassword(token, 'Another123')).rejects.toThrow(
            'Invalid or expired'
          );
        },
      ];
      for (const revoke of revokers) {
        const { tokens } = await authService.login(credentials);
        await revoke(tokens.accessToken);
        await request(app)
          .post('/refresh')
          .send({ refreshToken: tokens.refreshToken })
          .expect(401);
      }
    });
  });

  it('compares a password hash even when the email is unknown', async () => {
    const compare = jest.spyOn(bcrypt, 'compare');
    await request(app)
      .post('/login')
      .send({ email: 'nobody@example.com', password: 'Password123' })
      .expect(401);
    expect(compare).toHaveBeenCalledTimes(1);
    // A real cost-10 hash, otherwise bcrypt returns early
    expect(bcrypt.getRounds(compare.mock.calls[0][1])).toBe(10);
  });

  it('answers forgot-password alike when sending to an existing account fails', async () => {
    (emailService.sendPasswordResetEmail as jest.Mock).mockRejectedValue(new Error('smtp down'));
    const known = await request(app).post('/forgot').send({ email: credentials.email });
    const unknown = await request(app).post('/forgot').send({ email: 'nobody@example.com' });
    expect(known.status).toBe(200);
    expect(known.body).toEqual(unknown.body);
  });

  it('never returns stored secrets, and delivers the refresh token only as a cookie', async () => {
    const secrets =
      /password|refreshToken|emailVerificationToken|emailVerificationExpires|twoFactorSecret|adminPermissions|__v|\$2[aby]\$/i;
    const registered = await request(app)
      .post('/register')
      .send({ email: 'new@example.com', password: 'Password123', name: 'New User' })
      .expect(201);
    const loggedIn = await request(app).post('/login').send(credentials).expect(200);

    for (const { body, headers, text } of [registered, loggedIn]) {
      const [cookie] = headers['set-cookie'] as unknown as string[];
      const refreshToken = /^refreshToken=([^;]+)/.exec(cookie)?.[1];
      expect(refreshToken).toBeTruthy();
      expect(cookie).toContain('HttpOnly');
      expect(text).not.toContain(refreshToken);
      expect(Object.keys(body.data).sort()).toEqual(['accessToken', 'user']);
    }

    const me = await request(app)
      .get('/me')
      .set('Authorization', `Bearer ${loggedIn.body.data.accessToken}`)
      .expect(200);
    const [[, emailVerificationToken]] = (emailService.sendVerificationEmail as jest.Mock).mock.calls.filter(
      ([user]) => user.email === 'new@example.com'
    );
    const verified = await request(app).get(`/verify/${emailVerificationToken}`).expect(200);
    await User.updateOne(
      { email: credentials.email },
      { resetPasswordToken: hashToken('reset'), resetPasswordExpires: new Date(Date.now() + 60000) }
    );
    const reset = await request(app)
      .post('/reset')
      .send({ token: 'reset', password: 'Password123' })
      .expect(200);

    for (const { body } of [registered, loggedIn, me, verified, reset]) {
      expect(body.data.user).toMatchObject({ email: expect.any(String), _id: expect.any(String) });
      expect(JSON.stringify(body.data.user)).not.toMatch(secrets);
    }
  });
});
