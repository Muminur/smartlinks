import cron from 'node-cron';
import {
  expireSubscriptions,
  startSubscriptionJobs,
  stopSubscriptionJobs,
} from '../../../src/jobs/subscriptionExpiry.job';
import { paymentService } from '../../../src/services/payment.service';
import { logger } from '../../../src/utils/logger';

jest.mock('node-cron', () => ({ __esModule: true, default: { schedule: jest.fn() } }));
jest.mock('../../../src/services/payment.service', () => ({
  paymentService: { checkExpiredSubscriptions: jest.fn() },
}));

const schedule = cron.schedule as unknown as jest.Mock;
const check = paymentService.checkExpiredSubscriptions as jest.Mock;

describe('Subscription expiry job', () => {
  const originalEnv = process.env.NODE_ENV;

  beforeEach(() => {
    jest.useFakeTimers();
    check.mockResolvedValue(0);
  });

  afterEach(async () => {
    await stopSubscriptionJobs();
    process.env.NODE_ENV = originalEnv;
    jest.useRealTimers();
  });

  describe('expireSubscriptions', () => {
    it('repeats the batch until nothing is left', async () => {
      check.mockResolvedValueOnce(500).mockResolvedValueOnce(499).mockResolvedValueOnce(3);
      await expect(expireSubscriptions()).resolves.toBe(1002);
      expect(check).toHaveBeenCalledTimes(4);
    });

    it('stops at an upper bound', async () => {
      check.mockResolvedValue(1);
      await expect(expireSubscriptions()).resolves.toBe(200);
      expect(check).toHaveBeenCalledTimes(200);
      expect(logger.warn).toHaveBeenCalledTimes(1);
    });

    it('logs errors instead of throwing, and can run again', async () => {
      check.mockResolvedValueOnce(500).mockRejectedValueOnce(new Error('database unavailable'));
      await expect(expireSubscriptions()).resolves.toBe(500);
      expect(logger.error).toHaveBeenCalledTimes(1);

      check.mockResolvedValueOnce(2);
      await expect(expireSubscriptions()).resolves.toBe(2);
    });

    it('does not overlap', async () => {
      let finish: (count: number) => void = () => undefined;
      check.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

      const first = expireSubscriptions();
      await expect(expireSubscriptions()).resolves.toBe(0);
      expect(check).toHaveBeenCalledTimes(1);

      finish(0);
      await first;
    });

    it('ends after the current batch when stopped', async () => {
      let finish: (count: number) => void = () => undefined;
      check.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

      const run = expireSubscriptions();
      await stopSubscriptionJobs();
      finish(500);

      await expect(run).resolves.toBe(500);
      expect(check).toHaveBeenCalledTimes(1);
    });
  });

  describe('startSubscriptionJobs', () => {
    it('does nothing in tests', async () => {
      startSubscriptionJobs();
      await jest.advanceTimersByTimeAsync(60 * 60 * 1000);
      expect(schedule).not.toHaveBeenCalled();
      expect(check).not.toHaveBeenCalled();
    });

    it('schedules once, runs daily and shortly after startup', async () => {
      process.env.NODE_ENV = 'production';
      const destroy = jest.fn();
      schedule.mockReturnValue({ destroy });
      const setTimer = jest.spyOn(global, 'setTimeout');

      startSubscriptionJobs();
      startSubscriptionJobs();

      expect(schedule).toHaveBeenCalledTimes(1);
      const [expression, task, options] = schedule.mock.calls[0];
      expect(expression).toBe('30 0 * * *');
      expect(options).toMatchObject({ unref: true, noOverlap: true });
      expect(setTimer).toHaveBeenCalledTimes(1);
      expect((setTimer.mock.results[0].value as NodeJS.Timeout).hasRef()).toBe(false);

      expect(check).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(30 * 1000);
      expect(check).toHaveBeenCalledTimes(1);
      await task();
      expect(check).toHaveBeenCalledTimes(2);

      await stopSubscriptionJobs();
      expect(destroy).toHaveBeenCalledTimes(1);
    });

    it('cancels the startup run when stopped before it', async () => {
      process.env.NODE_ENV = 'production';
      schedule.mockReturnValue({ destroy: jest.fn() });
      startSubscriptionJobs();
      await stopSubscriptionJobs();
      await jest.advanceTimersByTimeAsync(60 * 1000);
      expect(check).not.toHaveBeenCalled();
    });

    it('never throws', () => {
      process.env.NODE_ENV = 'production';
      schedule.mockImplementation(() => {
        throw new Error('invalid schedule');
      });
      expect(() => startSubscriptionJobs()).not.toThrow();
    });
  });
});
