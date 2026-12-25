import { PassThrough } from 'stream';
import { Response } from 'express';
import mongoose from 'mongoose';
import * as analytics from '../../../../src/services/analytics.service';
import Link from '../../../../src/models/link.model';

const owner = String(new mongoose.Types.ObjectId());
const other = String(new mongoose.Types.ObjectId());

/** A response the exports can stream to. */
const sink = () =>
  Object.assign(new PassThrough().resume(), {
    setHeader: () => undefined,
    send: () => undefined,
    append: () => undefined,
  }) as unknown as Response;

const report = (userId: string, linkIds: string[]) =>
  analytics.generateCustomReport(userId, { linkIds });

const operations: Array<[string, (linkId: string, userId: string) => Promise<unknown>]> = [
  ['getAnalyticsByLink', (id, user) => analytics.getAnalyticsByLink(id, user)],
  ['getAnalyticsSummary', (id, user) => analytics.getAnalyticsSummary(id, user)],
  ['getGeographicStats', (id, user) => analytics.getGeographicStats(id, user)],
  ['getDeviceStats', (id, user) => analytics.getDeviceStats(id, user)],
  ['getReferrerStats', (id, user) => analytics.getReferrerStats(id, user)],
  ['getTimelineStats', (id, user) => analytics.getTimelineStats(id, user, 'day')],
  ['exportAnalyticsCSV', (id, user) => analytics.exportAnalyticsCSV(id, user, sink())],
  ['exportAnalyticsJSON', (id, user) => analytics.exportAnalyticsJSON(id, user, sink())],
  ['getPerformanceMetrics', (id, user) => analytics.getPerformanceMetrics(id, user)],
  ['compareLinks', (id, user) => analytics.compareLinks([id], user)],
  ['generateCustomReport', (id, user) => report(user, [id])],
];

const createLink = async (userId?: string) =>
  String(
    (
      await Link.create({
        slug: `a-${new mongoose.Types.ObjectId()}`,
        originalUrl: 'https://example.com',
        shortUrl: 'https://short.test/x',
        userId,
      })
    )._id
  );

const forbidden = { statusCode: 403, message: expect.stringMatching(/permission/) };

describe('analytics ownership (item H)', () => {
  it.each(operations)('%s refuses an ownerless link', async (_name, operation) => {
    await expect(operation(await createLink(), other)).rejects.toMatchObject(forbidden);
  });

  it.each(operations)("%s refuses another user's link", async (_name, operation) => {
    await expect(operation(await createLink(owner), other)).rejects.toMatchObject(forbidden);
  });

  it.each(operations)('%s serves the owner', async (_name, operation) => {
    await expect(operation(await createLink(owner), owner)).resolves.not.toThrow();
  });
});
