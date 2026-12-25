import type { Response } from 'express';
import type { Types } from 'mongoose';

const NAMES = ['JWT_EXPIRES_IN', 'JWT_REFRESH_EXPIRES_IN'] as const;
const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** What a server started with these settings issues. The modules read them once, at startup. */
const start = async (access: string, refresh: string) => {
  process.env.JWT_EXPIRES_IN = access;
  process.env.JWT_REFRESH_EXPIRES_IN = refresh;
  jest.resetModules();
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { logger } = require('../../../src/utils/logger');
  const { default: User } = require('../../../src/models/user.model');
  const { authService } = require('../../../src/services/auth.service');
  const { setRefreshCookie } = require('../../../src/controllers/auth.controller');
  const jwt = require('jsonwebtoken');
  /* eslint-enable @typescript-eslint/no-require-imports */

  jest.spyOn(User, 'updateOne').mockResolvedValue({ modifiedCount: 1 });
  const user = new User({ email: 'a@example.com', password: 'Password123', name: 'A' });
  const tokens = await authService.startSession(user as { _id: Types.ObjectId });
  const lifetime = (token: string): number => {
    const { iat, exp } = jwt.decode(token);
    return exp - iat;
  };
  const cookie = jest.fn();
  setRefreshCookie({ cookie, req: { secure: true } } as unknown as Response, tokens.refreshToken);

  return {
    access: lifetime(tokens.accessToken),
    refresh: lifetime(tokens.refreshToken),
    cookie: cookie.mock.calls[0][2].maxAge / 1000,
    warnings: (logger.warn as jest.Mock).mock.calls
      .map(([message]) => String(message))
      .filter((message) => message.startsWith('JWT_')),
  };
};

describe('token lifetimes', () => {
  const saved = NAMES.map((name) => process.env[name]);
  afterEach(() => {
    NAMES.forEach((name, i) => {
      if (saved[i] === undefined) delete process.env[name];
      else process.env[name] = saved[i];
    });
  });

  it.each([
    ['15m', '7d', 15 * MINUTE, 7 * DAY],
    ['90s', '12h', 90, 12 * HOUR],
    ['1800', '86400', 30 * MINUTE, DAY], // plain seconds
    [' 1h ', '90d', HOUR, 90 * DAY], // the longest allowed
    ['1m', '60', MINUTE, MINUTE], // the shortest allowed
  ])('issues tokens for %p and %p, with a matching cookie', async (access, refresh, a, r) => {
    expect(await start(access, refresh)).toEqual({ access: a, refresh: r, cookie: r, warnings: [] });
  });

  it.each([
    ['7d', '365d', HOUR, 90 * DAY],
    ['5s', '0', MINUTE, MINUTE],
    ['99999999999999999999d', '99999999999999999999d', HOUR, 90 * DAY],
  ])('clamps %p and %p, warning once for each variable', async (access, refresh, a, r) => {
    const { warnings, ...issued } = await start(access, refresh);
    expect(issued).toEqual({ access: a, refresh: r, cookie: r });
    expect(warnings).toEqual([
      expect.stringMatching(/^JWT_EXPIRES_IN\b/),
      expect.stringMatching(/^JWT_REFRESH_EXPIRES_IN\b/),
    ]);
  });

  it.each(['soon', '15 m', '1.5h', '-15m', '15min', '1h30m', '1w', '15M', '0x10', '1e3'])(
    'falls back to the defaults for %p, warning once for each variable',
    async (value) => {
      const { warnings, ...issued } = await start(value, value);
      expect(issued).toEqual({ access: 15 * MINUTE, refresh: 7 * DAY, cookie: 7 * DAY });
      expect(warnings).toEqual([
        expect.stringMatching(/^JWT_EXPIRES_IN\b/),
        expect.stringMatching(/^JWT_REFRESH_EXPIRES_IN\b/),
      ]);
    }
  );
});
