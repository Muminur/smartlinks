import cron from 'node-cron';
import { scheduleLinkExpiry, stopLinkExpiry, sweepExpiredLinks } from '../../../../src/jobs/linkExpiry.job';
import { linkService } from '../../../../src/services/link.service';
import { logger } from '../../../../src/utils/logger';

describe('link expiry job (item Q)', () => {
  it('sweeps at once and is scheduled only once, without keeping the process alive', () => {
    const release = jest.spyOn(linkService, 'releaseExpiredLinks').mockResolvedValue(0);
    const schedule = jest.spyOn(cron, 'schedule').mockReturnValue({ destroy: jest.fn() } as any);
    scheduleLinkExpiry();
    scheduleLinkExpiry();
    expect(release).toHaveBeenCalledTimes(1);
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(schedule.mock.calls[0][2]).toMatchObject({ noOverlap: true, unref: true });
    stopLinkExpiry();
  });

  it('never throws', async () => {
    jest.spyOn(linkService, 'releaseExpiredLinks').mockRejectedValue(new Error('database is down'));
    await expect(sweepExpiredLinks()).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalled();
  });
});
