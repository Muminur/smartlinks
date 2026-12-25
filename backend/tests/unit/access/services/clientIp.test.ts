import express from 'express';
import request from 'supertest';
import * as redis from '../../../../src/config/redis';
import { isLegitimateClick } from '../../../../src/middleware/clickTracking.middleware';
import { getClientIp } from '../../../../src/utils/analytics.utils';
import { logger } from '../../../../src/utils/logger';
import { createFakeRedis, createReq } from '../../hardening/helpers';

describe('client address', () => {
  const app = (trustProxy: number | boolean) =>
    express()
      .set('trust proxy', trustProxy)
      .get('/', (req, res) => void res.send(getClientIp(req)));
  const ask = async (trustProxy: number | boolean) =>
    (
      await request(app(trustProxy))
        .get('/')
        .set('X-Forwarded-For', '1.1.1.1, 198.51.100.7')
        .set('X-Real-IP', '2.2.2.2')
    ).text;

  it('is what the trusted proxy reports, not what the visitor claims', async () => {
    expect(await ask(1)).toBe('198.51.100.7');
  });

  it('ignores forwarding headers without a trusted proxy', async () => {
    expect(await ask(false)).toMatch(/127\.0\.0\.1$/);
  });

  it('keeps the click limit when the visitor changes the header, and logs no raw IP', async () => {
    const counts = new Map<string, number>();
    jest.mocked(redis.getRedisClient).mockReturnValue({
      ...createFakeRedis(),
      incr: async (key: string) => {
        counts.set(key, (counts.get(key) ?? 0) + 1);
        return counts.get(key);
      },
    } as never);
    const results: boolean[] = [];
    for (let i = 0; i < 11; i++) {
      const headers = { 'user-agent': 'x', 'x-forwarded-for': `10.9.8.${i}` };
      results.push(await isLegitimateClick(createReq({ ip: '203.0.113.5', headers }), 'slug'));
    }
    expect(results).toEqual([...Array(10).fill(true), false]);
    const logged = JSON.stringify(
      [logger.warn, logger.info, logger.debug, logger.error].map((log) => jest.mocked(log).mock.calls)
    );
    expect(logged).toContain('Suspicious click activity');
    expect(logged).not.toMatch(/203\.0\.113\.5|10\.9\.8/);
  });
});
