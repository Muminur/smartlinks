import { inspect } from 'util';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import axios from 'axios';
import User from '../../../../src/models/user.model';
import { oauthService } from '../../../../src/services/oauth.service';
import { authService } from '../../../../src/services/auth.service';
import { websocketService } from '../../../../src/services/websocket.service';
import { logger } from '../../../../src/utils/logger';
import { systemSettings } from '../../../../src/services/systemSettings.service';
import {
  googleAuthController,
  googleCallbackController,
  githubAuthController,
  githubCallbackController,
  getOAuthUrlsController,
} from '../../../../src/controllers/oauth.controller';

const app = express();
app.use(cookieParser());
app.get('/api/auth/google', googleAuthController);
app.get('/api/auth/google/callback', googleCallbackController);
app.get('/api/auth/github', githubAuthController);
app.get('/api/auth/github/callback', githubCallbackController);
app.get('/api/auth/oauth/urls', getOAuthUrlsController);

const CALLBACK = 'http://localhost:3000/auth/callback';
const FAILED = `${CALLBACK}?error=invalid_state`;

const mockGoogle = () => {
  const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: { access_token: 'provider-token' } });
  jest.spyOn(axios, 'get').mockResolvedValue({
    data: { id: '1', email: 'oauth@example.com', name: 'O Auth', verified_email: true },
  });
  return post;
};

const cookieOf = (response: request.Response) =>
  (response.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('oauth_state='))!;

describe('OAuth login', () => {
  beforeEach(async () => {
    await User.deleteMany({});
  });

  describe.each(['google', 'github'] as const)('%s state parameter', (provider) => {
    it('is random and bound to the browser with a short-lived httpOnly cookie', async () => {
      const first = await request(app).get(`/api/auth/${provider}`).expect(302);
      const second = await request(app).get(`/api/auth/${provider}`).expect(302);
      const state = new URL(first.headers.location).searchParams.get('state');

      expect(state).toMatch(/^[\w-]{32,}$/);
      expect(new URL(second.headers.location).searchParams.get('state')).not.toBe(state);
      const cookie = cookieOf(first);
      expect(cookie).toContain(`oauth_state=${state}`);
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Lax');
      expect(cookie).toMatch(/Max-Age=600\b/);
    });

    it('must match the cookie before the code is exchanged', async () => {
      const post = mockGoogle();
      const start = await request(app).get(`/api/auth/${provider}`);
      const cookie = cookieOf(start).split(';')[0];
      const callback = `/api/auth/${provider}/callback?code=attacker-code`;

      const attempts = [
        request(app).get(callback),
        request(app).get(`${callback}&state=guess`),
        request(app).get(callback).set('Cookie', cookie),
        request(app).get(`${callback}&state=guess`).set('Cookie', cookie),
        request(app).get(`${callback}&state=`).set('Cookie', 'oauth_state='),
      ];
      for (const attempt of attempts) {
        const response = await attempt;
        expect(response.headers.location).toBe(FAILED);
        expect(String(response.headers['set-cookie'] ?? '')).not.toContain('refreshToken');
      }
      expect(post).not.toHaveBeenCalled();
    });
  });

  it('completes when the state matches, and clears the cookie', async () => {
    mockGoogle();
    const start = await request(app).get('/api/auth/google');
    const state = new URL(start.headers.location).searchParams.get('state');
    const response = await request(app)
      .get(`/api/auth/google/callback?code=ok&state=${state}`)
      .set('Cookie', cookieOf(start).split(';')[0])
      .expect(302);

    expect(response.headers.location).toBe(`${CALLBACK}?status=success`);
    const refreshCookie = (response.headers['set-cookie'] as unknown as string[]).find((cookie) =>
      cookie.startsWith('refreshToken=')
    )!;
    // The same policy as after a password login
    expect(refreshCookie).toMatch(/HttpOnly/);
    expect(refreshCookie).toMatch(/SameSite=Strict/);
    expect(refreshCookie).toMatch(/Path=\/api\/auth/);
    const { accessToken } = await authService.refreshToken(refreshCookie.split(';')[0].split('=')[1]);
    expect(authService.verifyAccessToken(accessToken).email).toBe('oauth@example.com');
    expect(cookieOf(response)).toMatch(/^oauth_state=;/);
  });

  it('gives /oauth/urls callers a state bound to the same cookie', async () => {
    const response = await request(app).get('/api/auth/oauth/urls').expect(200);
    const state = new URL(response.body.data.google).searchParams.get('state');
    expect(state).toBeTruthy();
    expect(new URL(response.body.data.github).searchParams.get('state')).toBe(state);
    expect(cookieOf(response)).toContain(`oauth_state=${state}`);
  });

  it('refuses banned users', async () => {
    mockGoogle();
    await User.create({
      email: 'oauth@example.com',
      password: 'Password123',
      name: 'Banned',
      isBanned: true,
    });
    await expect(oauthService.handleGoogleCallback('code')).rejects.toMatchObject({
      statusCode: 403,
      code: 'ACCOUNT_BANNED',
    });
  });

  describe('error codes', () => {
    const callback = async (provider: 'google' | 'github', query: string) => {
      const start = await request(app).get(`/api/auth/${provider}`);
      const state = new URL(start.headers.location).searchParams.get('state');
      const response = await request(app)
        .get(`/api/auth/${provider}/callback?${query}&state=${state}`)
        .set('Cookie', cookieOf(start).split(';')[0]);
      expect(String(response.headers['set-cookie'])).not.toContain('refreshToken');
      return response.headers.location;
    };

    it.each(['google', 'github'] as const)('are stable for %s', async (provider) => {
      expect(await callback(provider, 'error=access_denied')).toBe(`${CALLBACK}?error=oauth_denied`);
      expect(await callback(provider, 'x=1')).toBe(`${CALLBACK}?error=no_code`);
      jest.spyOn(axios, 'post').mockRejectedValue(new Error('boom'));
      expect(await callback(provider, 'code=c')).toBe(`${CALLBACK}?error=oauth_failed`);
    });

    it('name a banned account and a missing verified email', async () => {
      mockGoogle();
      const user = { email: 'oauth@example.com', password: 'Password123', name: 'Banned', isBanned: true };
      await User.create(user);
      expect(await callback('google', 'code=c')).toBe(`${CALLBACK}?error=account_banned`);
      jest.spyOn(axios, 'get').mockResolvedValue({
        data: { id: '1', email: 'x@example.com', name: 'X', verified_email: false },
      });
      expect(await callback('google', 'code=c')).toBe(`${CALLBACK}?error=email_not_verified`);
    });

    it('name closed registration, so the sign-in page can say why no account was created', async () => {
      mockGoogle();
      const settings = await systemSettings.get();
      jest.spyOn(systemSettings, 'get').mockResolvedValue({ ...settings, registrationEnabled: false });

      expect(await callback('google', 'code=c')).toBe(`${CALLBACK}?error=registration_closed`);
      expect(await User.countDocuments({})).toBe(0);
    });
  });

  describe('GitHub addresses', () => {
    const mockGitHub = (emails: unknown) => {
      jest.spyOn(axios, 'post').mockResolvedValue({ data: { access_token: 't' } });
      jest.spyOn(axios, 'get').mockImplementation(async (url) =>
        url.endsWith('/emails')
          ? { data: emails }
          : { data: { id: 1, login: 'hub', name: 'Hub', email: 'profile@example.com', avatar_url: '' } }
      );
    };

    it('uses the primary verified address, not the profile one', async () => {
      mockGitHub([
        { email: 'profile@example.com', primary: false, verified: false },
        { email: 'primary@example.com', primary: true, verified: true },
      ]);
      const { user } = await oauthService.handleGitHubCallback('code');
      expect(user.email).toBe('primary@example.com');
    });

    it('refuses the sign-in without one', async () => {
      mockGitHub([
        { email: 'profile@example.com', primary: true, verified: false },
        { email: 'other@example.com', primary: false, verified: true },
      ]);
      await expect(oauthService.handleGitHubCallback('code')).rejects.toMatchObject({ statusCode: 401 });
      expect(await User.countDocuments()).toBe(0);
    });
  });

  describe('linking to an existing password account', () => {
    const credentials = { email: 'oauth@example.com', password: 'Password123' };

    it('shuts out whoever registered an unverified address first', async () => {
      const attacker = await authService.register({ ...credentials, name: 'Attacker' });
      mockGoogle();
      const owner = await oauthService.handleGoogleCallback('code');

      await expect(authService.login(credentials)).rejects.toMatchObject({ statusCode: 401 });
      await expect(authService.refreshToken(attacker.tokens.refreshToken)).rejects.toMatchObject({
        statusCode: 401,
      });
      const stored = await User.findOne({ email: credentials.email }).select('+sessions');
      expect(stored!.sessions).toHaveLength(1);
      await expect(authService.refreshToken(owner.tokens.refreshToken)).resolves.toBeTruthy();
    });

    it('closes live sockets of an unverified account', async () => {
      const { user } = await authService.register({ ...credentials, name: 'Attacker' });
      const disconnect = jest.spyOn(websocketService, 'disconnectUser');
      mockGoogle();
      await oauthService.handleGoogleCallback('code');
      expect(disconnect.mock.calls.map(([id]) => id)).toEqual([String(user._id)]);
    });

    it('keeps password and sessions of a verified account', async () => {
      const before = await authService.register({ ...credentials, name: 'Owner' });
      await User.updateOne({ email: credentials.email }, { emailVerified: true });
      mockGoogle();
      await oauthService.handleGoogleCallback('code');
      await expect(authService.login(credentials)).resolves.toBeTruthy();
      await expect(authService.refreshToken(before.tokens.refreshToken)).resolves.toBeTruthy();
    });
  });

  it('does not derive the placeholder password from Math.random', async () => {
    mockGoogle();
    const random = jest.spyOn(Math, 'random').mockReturnValue(0);
    await oauthService.handleGoogleCallback('code');
    random.mockRestore();
    const user = await User.findOne({ email: 'oauth@example.com' }).select('+password');
    expect(await user!.comparePassword('A'.repeat(32))).toBe(false);
  });

  it('keeps the client secret, code and provider token out of the logs', async () => {
    const failure = Object.assign(new Error('Request failed with status code 400'), {
      isAxiosError: true,
      config: { data: '{"client_secret":"TOP-SECRET","code":"THE-CODE"}' },
      response: { status: 400, data: { access_token: 'PROVIDER-TOKEN' } },
    });
    jest.spyOn(axios, 'post').mockRejectedValue(failure);
    for (const provider of ['google', 'github']) {
      const start = await request(app).get(`/api/auth/${provider}`);
      const state = new URL(start.headers.location).searchParams.get('state');
      await request(app)
        .get(`/api/auth/${provider}/callback?code=THE-CODE&state=${state}`)
        .set('Cookie', (cookieOf(start) ?? '').split(';')[0]);
    }
    // Unlike JSON, inspect shows an Error's message as well as its properties
    const logged = inspect((logger.error as jest.Mock).mock.calls, { depth: 10 });
    expect(logged).toContain('status code 400');
    expect(logged).not.toMatch(/TOP-SECRET|THE-CODE|PROVIDER-TOKEN/);
  });
});
