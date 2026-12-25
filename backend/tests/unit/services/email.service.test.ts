import { inspect } from 'util';
import { IUserDocument } from '../../../src/models/user.model';

// Mock nodemailer BEFORE importing the service
const mockTransporter = {
  sendMail: jest.fn().mockResolvedValue({ messageId: 'test-message-id' }),
  verify: jest.fn().mockResolvedValue(true),
};

jest.mock('nodemailer', () => ({
  __esModule: true,
  default: {
    createTransport: jest.fn(() => mockTransporter),
  },
}));

// Mock logger
jest.mock('../../../src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

// Mock config
jest.mock('../../../src/config/env', () => ({
  config: {
    ENABLE_EMAIL: true,
    EMAIL_HOST: 'smtp.example.com',
    EMAIL_PORT: 587,
    EMAIL_USER: 'test@example.com',
    EMAIL_PASSWORD: 'test-password',
    EMAIL_FROM: 'noreply@example.com',
    FRONTEND_URL: 'http://localhost:3000',
    NODE_ENV: 'test',
  },
}));

// Import after mocks
import { emailService } from '../../../src/services/email.service';
import { config } from '../../../src/config/env';
import { logger } from '../../../src/utils/logger';

describe('EmailService', () => {
  let mockUser: IUserDocument;

  beforeEach(() => {
    // Reset all mocks
    jest.clearAllMocks();
    mockTransporter.sendMail.mockResolvedValue({ messageId: 'test-message-id' });
    mockTransporter.verify.mockResolvedValue(true);

    // Create mock user
    mockUser = {
      _id: '123456789',
      email: 'test@example.com',
      name: 'Test User',
      emailVerified: false,
    } as unknown as IUserDocument;

    // Re-enable email for tests
    (config as any).ENABLE_EMAIL = true;
    (config as any).NODE_ENV = 'test';
  });

  describe('sendVerificationEmail', () => {
    it('should send verification email with token', async () => {
      const token = 'test-verification-token';

      await emailService.sendVerificationEmail(mockUser, token);

      expect(mockTransporter.sendMail).toHaveBeenCalledTimes(1);
      expect(mockTransporter.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          from: expect.stringContaining(config.EMAIL_FROM),
          to: mockUser.email,
          subject: 'Verify Your Email Address',
          html: expect.stringContaining(token),
          text: expect.stringContaining(token),
        })
      );
    });

    it('should use correct template with verification URL', async () => {
      const token = 'test-token-123';
      const expectedUrl = `${config.FRONTEND_URL}/verify-email/${token}`;

      await emailService.sendVerificationEmail(mockUser, token);

      const callArgs = mockTransporter.sendMail.mock.calls[0][0];
      expect(callArgs.html).toContain(expectedUrl);
      expect(callArgs.text).toContain(expectedUrl);
      expect(callArgs.html).toContain(mockUser.name);
    });

    it('should handle send failures in production', async () => {
      (config as any).NODE_ENV = 'production';
      const token = 'test-token';
      mockTransporter.sendMail.mockRejectedValueOnce(new Error('SMTP connection failed'));

      await expect(emailService.sendVerificationEmail(mockUser, token)).rejects.toThrow(
        'Failed to send verification email'
      );

      expect(logger.error).toHaveBeenCalled();
    });

    it('should handle send failures in development by logging', async () => {
      (config as any).NODE_ENV = 'development';
      const token = 'test-token';
      mockTransporter.sendMail.mockRejectedValueOnce(new Error('SMTP connection failed'));

      await expect(emailService.sendVerificationEmail(mockUser, token)).resolves.not.toThrow();

      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('DEVELOPMENT ONLY'));
    });

    it('should log email to console when email is disabled', async () => {
      const token = 'test-token';

      // Temporarily disable email
      (emailService as any).transporter = null;
      (emailService as any).emailEnabled = false;

      await emailService.sendVerificationEmail(mockUser, token);

      expect(mockTransporter.sendMail).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledTimes(1);
      expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('not sent: e-mail disabled'));

      // Restore
      (emailService as any).transporter = mockTransporter;
      (emailService as any).emailEnabled = true;
    });
  });

  describe('sendPasswordResetEmail', () => {
    it('should send reset email with token', async () => {
      const token = 'reset-token-123';

      await emailService.sendPasswordResetEmail(mockUser, token);

      expect(mockTransporter.sendMail).toHaveBeenCalledTimes(1);
      expect(mockTransporter.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          from: expect.stringContaining(config.EMAIL_FROM),
          to: mockUser.email,
          subject: 'Password Reset Request',
        })
      );
    });

    it('should set correct expiration info in email', async () => {
      const token = 'reset-token';
      const expectedUrl = `${config.FRONTEND_URL}/reset-password/${token}`;

      await emailService.sendPasswordResetEmail(mockUser, token);

      const callArgs = mockTransporter.sendMail.mock.calls[0][0];
      expect(callArgs.html).toContain(expectedUrl);
      expect(callArgs.html).toContain('1 hour');
      expect(callArgs.text).toContain('1 hour');
    });

    it('should include security warning', async () => {
      const token = 'reset-token';

      await emailService.sendPasswordResetEmail(mockUser, token);

      const callArgs = mockTransporter.sendMail.mock.calls[0][0];
      expect(callArgs.html).toContain("didn't request");
      expect(callArgs.text).toContain("didn't request");
    });

    it('should handle failures gracefully in development', async () => {
      (config as any).NODE_ENV = 'development';
      const token = 'test-token';
      mockTransporter.sendMail.mockRejectedValueOnce(new Error('Connection timeout'));

      await expect(emailService.sendPasswordResetEmail(mockUser, token)).resolves.not.toThrow();

      expect(logger.warn).toHaveBeenCalled();
    });
  });

  describe('sendWelcomeEmail', () => {
    it('should send welcome email to new user', async () => {
      await emailService.sendWelcomeEmail(mockUser);

      expect(mockTransporter.sendMail).toHaveBeenCalledTimes(1);
      expect(mockTransporter.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          from: expect.stringContaining(config.EMAIL_FROM),
          to: mockUser.email,
          subject: 'Welcome to Shortlinks!',
        })
      );
    });

    it('should include getting started info', async () => {
      await emailService.sendWelcomeEmail(mockUser);

      const callArgs = mockTransporter.sendMail.mock.calls[0][0];
      expect(callArgs.html).toContain('Create short, memorable links');
      expect(callArgs.html).toContain('Track clicks and analytics');
      expect(callArgs.html).toContain('Customize your short URLs');
      expect(callArgs.html).toContain('Go to Dashboard');
    });

    it('should include dashboard link', async () => {
      const expectedUrl = `${config.FRONTEND_URL}/dashboard`;

      await emailService.sendWelcomeEmail(mockUser);

      const callArgs = mockTransporter.sendMail.mock.calls[0][0];
      expect(callArgs.html).toContain(expectedUrl);
    });

    it('should not throw on failure (non-critical)', async () => {
      mockTransporter.sendMail.mockRejectedValueOnce(new Error('Email service down'));

      await expect(emailService.sendWelcomeEmail(mockUser)).resolves.not.toThrow();

      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.warn).not.toHaveBeenCalled();
    });
  });

  describe('sendPasswordChangedEmail', () => {
    it('should send password changed notification', async () => {
      await emailService.sendPasswordChangedEmail(mockUser);

      expect(mockTransporter.sendMail).toHaveBeenCalledTimes(1);
      expect(mockTransporter.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: mockUser.email,
          subject: 'Your Password Has Been Changed',
        })
      );
    });

    it('should include security tips', async () => {
      await emailService.sendPasswordChangedEmail(mockUser);

      const callArgs = mockTransporter.sendMail.mock.calls[0][0];
      expect(callArgs.html).toContain('Security Tip');
      expect(callArgs.html).toContain('Never share your password');
    });

    it('should not throw on failure (non-critical)', async () => {
      mockTransporter.sendMail.mockRejectedValueOnce(new Error('Failed to send'));

      await expect(emailService.sendPasswordChangedEmail(mockUser)).resolves.not.toThrow();

      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.warn).not.toHaveBeenCalled();
    });
  });

  describe('sendSubscriptionUpgradeEmail', () => {
    it('should send upgrade confirmation', async () => {
      const plan = { name: 'Pro Plan', price: 9.99 };

      await emailService.sendSubscriptionUpgradeEmail(mockUser, plan);

      expect(mockTransporter.sendMail).toHaveBeenCalledTimes(1);
      expect(mockTransporter.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: mockUser.email,
          subject: 'Welcome to Pro Plan!',
        })
      );
    });

    it('should include plan details', async () => {
      const plan = { name: 'Business Plan', price: 29.99 };

      await emailService.sendSubscriptionUpgradeEmail(mockUser, plan);

      const callArgs = mockTransporter.sendMail.mock.calls[0][0];
      expect(callArgs.html).toContain('Business Plan');
      expect(callArgs.html).toContain('premium features');
    });
  });

  describe('sendSubscriptionDowngradeEmail', () => {
    it('should send downgrade notification', async () => {
      const targetTier = 'Free';
      const effectiveDate = new Date('2024-01-01');

      await emailService.sendSubscriptionDowngradeEmail(mockUser, targetTier, effectiveDate);

      expect(mockTransporter.sendMail).toHaveBeenCalledTimes(1);
      expect(mockTransporter.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: mockUser.email,
          subject: 'Your Plan Change is Scheduled',
        })
      );
    });

    it('should include effective date', async () => {
      const targetTier = 'Free';
      const effectiveDate = new Date('2024-12-31');

      await emailService.sendSubscriptionDowngradeEmail(mockUser, targetTier, effectiveDate);

      const callArgs = mockTransporter.sendMail.mock.calls[0][0];
      expect(callArgs.html).toContain(effectiveDate.toDateString());
      expect(callArgs.text).toContain(effectiveDate.toDateString());
    });
  });

  describe('sendPaymentFailedEmail', () => {
    it('should send payment failure notification', async () => {
      const reason = 'Insufficient funds';
      const retryDate = new Date('2024-01-15');

      await emailService.sendPaymentFailedEmail(mockUser, reason, retryDate);

      expect(mockTransporter.sendMail).toHaveBeenCalledTimes(1);
      expect(mockTransporter.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: mockUser.email,
          subject: 'Payment Failed - Action Required',
        })
      );
    });

    it('should include failure reason and retry date', async () => {
      const reason = 'Card expired';
      const retryDate = new Date('2024-02-01');

      await emailService.sendPaymentFailedEmail(mockUser, reason, retryDate);

      const callArgs = mockTransporter.sendMail.mock.calls[0][0];
      expect(callArgs.html).toContain(reason);
      expect(callArgs.html).toContain(retryDate.toDateString());
      expect(callArgs.html).toContain('update your payment method');
    });
  });

  describe('sendQuotaWarningEmail', () => {
    it('should send warning level quota email', async () => {
      const usage = {
        links: { used: 80, limit: 100 },
        clicks: { used: 8000, limit: 10000 },
      };

      await emailService.sendQuotaWarningEmail(mockUser, 'warning', usage);

      expect(mockTransporter.sendMail).toHaveBeenCalledTimes(1);
      expect(mockTransporter.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: 'Quota Approaching - Upgrade Your Plan',
        })
      );
    });

    it('should send critical level quota email', async () => {
      const usage = {
        links: { used: 95, limit: 100 },
        clicks: { used: 9500, limit: 10000 },
      };

      await emailService.sendQuotaWarningEmail(mockUser, 'critical', usage);

      const callArgs = mockTransporter.sendMail.mock.calls[0][0];
      expect(callArgs.subject).toContain('Critical');
      expect(callArgs.html).toContain('critical');
    });

    it('should send exceeded quota email', async () => {
      const usage = {
        links: { used: 100, limit: 100 },
        clicks: { used: 10500, limit: 10000 },
      };

      await emailService.sendQuotaWarningEmail(mockUser, 'exceeded', usage);

      const callArgs = mockTransporter.sendMail.mock.calls[0][0];
      expect(callArgs.subject).toContain('Exceeded');
      expect(callArgs.html).toContain('exceeded');
    });

    it('should include usage statistics', async () => {
      const usage = {
        links: { used: 75, limit: 100 },
        clicks: { used: 7500, limit: 10000 },
      };

      await emailService.sendQuotaWarningEmail(mockUser, 'warning', usage);

      const callArgs = mockTransporter.sendMail.mock.calls[0][0];
      expect(callArgs.html).toContain('75');
      expect(callArgs.html).toContain('100');
      expect(callArgs.html).toContain('7500');
      expect(callArgs.html).toContain('10000');
    });
  });

  describe('sendRenewalReminderEmail', () => {
    it('should send renewal reminder', async () => {
      await emailService.sendRenewalReminderEmail(mockUser);

      expect(mockTransporter.sendMail).toHaveBeenCalledTimes(1);
      expect(mockTransporter.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: mockUser.email,
          subject: 'Your Subscription is Expiring Soon',
        })
      );
    });

    it('should include expiration timeframe', async () => {
      await emailService.sendRenewalReminderEmail(mockUser);

      const callArgs = mockTransporter.sendMail.mock.calls[0][0];
      expect(callArgs.html).toContain('7 days');
      expect(callArgs.text).toContain('7 days');
    });
  });

  describe('sendTrialStartedEmail', () => {
    it('should send trial started notification', async () => {
      const plan = { name: 'Pro Plan' };
      const trialEndDate = new Date('2024-01-15');

      await emailService.sendTrialStartedEmail(mockUser, plan, trialEndDate);

      expect(mockTransporter.sendMail).toHaveBeenCalledTimes(1);
      expect(mockTransporter.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: 'Your Pro Plan Trial Has Started!',
        })
      );
    });

    it('should include trial end date', async () => {
      const plan = { name: 'Business Plan' };
      const trialEndDate = new Date('2024-02-01');

      await emailService.sendTrialStartedEmail(mockUser, plan, trialEndDate);

      const callArgs = mockTransporter.sendMail.mock.calls[0][0];
      expect(callArgs.html).toContain(trialEndDate.toDateString());
      expect(callArgs.html).toContain('14-day trial');
    });
  });

  describe('sendTrialEndingEmail', () => {
    it('should send trial ending warning', async () => {
      await emailService.sendTrialEndingEmail(mockUser);

      expect(mockTransporter.sendMail).toHaveBeenCalledTimes(1);
      expect(mockTransporter.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: mockUser.email,
          subject: 'Your Trial is Ending Soon',
        })
      );
    });

    it('should include call to action', async () => {
      await emailService.sendTrialEndingEmail(mockUser);

      const callArgs = mockTransporter.sendMail.mock.calls[0][0];
      expect(callArgs.html).toContain('3 days');
      expect(callArgs.html).toContain('Upgrade now');
    });
  });

  describe('sendSubscriptionCancelledEmail', () => {
    it('should send cancellation confirmation', async () => {
      const accessUntil = new Date('2024-01-31');

      await emailService.sendSubscriptionCancelledEmail(mockUser, accessUntil);

      expect(mockTransporter.sendMail).toHaveBeenCalledTimes(1);
      expect(mockTransporter.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: 'Your Subscription Has Been Cancelled',
        })
      );
    });

    it('should include access end date and reactivation option', async () => {
      const accessUntil = new Date('2024-03-01');

      await emailService.sendSubscriptionCancelledEmail(mockUser, accessUntil);

      const callArgs = mockTransporter.sendMail.mock.calls[0][0];
      expect(callArgs.html).toContain(accessUntil.toDateString());
      expect(callArgs.html).toContain('reactivate');
    });
  });

  describe('Email disabled mode', () => {
    it('should log email to console when transporter is null', async () => {
      // Mock the private transporter as null (simulate disabled email)
      const token = 'test-token';

      // Replace the isEmailEnabled check by setting transporter to null
      (emailService as any).transporter = null;
      (emailService as any).emailEnabled = false;

      await emailService.sendVerificationEmail(mockUser, token);

      expect(mockTransporter.sendMail).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledTimes(1);
      expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('not sent: e-mail disabled'));

      // Restore for other tests
      (emailService as any).transporter = mockTransporter;
      (emailService as any).emailEnabled = true;
    });

    it('should handle all email types in mock mode', async () => {
      // Disable email service for this test
      (emailService as any).transporter = null;
      (emailService as any).emailEnabled = false;

      await emailService.sendVerificationEmail(mockUser, 'token');
      await emailService.sendPasswordResetEmail(mockUser, 'token');
      await emailService.sendWelcomeEmail(mockUser);

      expect(mockTransporter.sendMail).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledTimes(3);

      // Restore
      (emailService as any).transporter = mockTransporter;
      (emailService as any).emailEnabled = true;
    });
  });

  describe('what is logged', () => {
    const TOKEN = 'super-secret-token-value';
    const PLAN = { name: 'Pro Plan', price: 9.99 };
    const DATE = new Date('2026-01-01');
    const USAGE = { links: { used: 1, limit: 2 }, clicks: { used: 3, limit: 4 } };
    const templates: Array<[string, () => Promise<void>]> = [
      ['verification', () => emailService.sendVerificationEmail(mockUser, TOKEN)],
      ['password-reset', () => emailService.sendPasswordResetEmail(mockUser, TOKEN)],
      ['welcome', () => emailService.sendWelcomeEmail(mockUser)],
      ['password-changed', () => emailService.sendPasswordChangedEmail(mockUser)],
      ['subscription-upgrade', () => emailService.sendSubscriptionUpgradeEmail(mockUser, PLAN)],
      ['subscription-downgrade', () => emailService.sendSubscriptionDowngradeEmail(mockUser, 'Free', DATE)],
      ['subscription-cancelled', () => emailService.sendSubscriptionCancelledEmail(mockUser, DATE)],
      ['trial-started', () => emailService.sendTrialStartedEmail(mockUser, PLAN, DATE)],
      ['trial-ending', () => emailService.sendTrialEndingEmail(mockUser)],
      ['payment-failed', () => emailService.sendPaymentFailedEmail(mockUser, 'Card 4242 expired', DATE)],
      ['quota-warning', () => emailService.sendQuotaWarningEmail(mockUser, 'warning', USAGE)],
      ['renewal-reminder', () => emailService.sendRenewalReminderEmail(mockUser)],
    ];
    const withLink = templates.slice(0, 2);
    const LEVELS = ['error', 'warn', 'info', 'debug'] as const;
    const logged = () =>
      LEVELS.flatMap((level) =>
        (logger[level] as unknown as jest.Mock).mock.calls.map((args) => ({
          level,
          args,
          text: inspect(args, { depth: 10 }),
        }))
      );
    const setEnabled = (isEnabled: boolean) => {
      (emailService as any).transporter = isEnabled ? mockTransporter : null;
      (emailService as any).emailEnabled = isEnabled;
    };

    beforeEach(() => {
      mockUser.email = 'jane.doe@example.com';
      setEnabled(false);
    });
    afterEach(() => setEnabled(true));

    describe.each(['production', 'test', 'staging'])('with e-mail disabled in %s', (environment) => {
      it.each(templates)('is one line without content for %s', async (template, send) => {
        (config as any).NODE_ENV = environment;
        await send();

        expect(logged()).toHaveLength(1);
        const [{ level, args, text }] = logged();
        expect(level).toBe('info');
        expect(args).toHaveLength(1);
        expect(args[0]).toContain(template);
        expect(args[0]).toContain('not sent: e-mail disabled');
        expect(args[0]).toContain('@example.com');
        expect(text).not.toMatch(/super-secret|jane\.doe|http|Test User|4242|Subject/i);
      });
    });

    it.each(withLink)('includes the marked action link in development for %s', async (_template, send) => {
      (config as any).NODE_ENV = 'development';
      await send();

      const links = logged().filter(({ text }) => text.includes(TOKEN));
      expect(links).toHaveLength(1);
      expect(links[0].args[0]).toMatch(/DEVELOPMENT ONLY.*http:\/\/localhost:3000\/\S+super-secret-token-value$/);
      expect(logged().map(({ text }) => text).join()).not.toContain('jane.doe');
    });

    it.each(templates)('is one error with the provider code when sending fails for %s', async (template, send) => {
      setEnabled(true);
      (config as any).NODE_ENV = 'production';
      mockTransporter.sendMail.mockRejectedValueOnce(
        Object.assign(new Error('550 <jane.doe@example.com> rejected'), {
          code: 'EENVELOPE',
          responseCode: 550,
          response: '550 <jane.doe@example.com> rejected',
          mail: { text: TOKEN },
        })
      );
      const outcome = await send().catch((error: Error) => error);

      expect(logged()).toHaveLength(1);
      const [{ level, args, text }] = logged();
      expect(level).toBe('error');
      expect(args[0]).toContain(template);
      expect(args[0]).toContain('EENVELOPE 550');
      expect(text).not.toMatch(/super-secret|jane\.doe|http|rejected/);
      // Whatever reaches a caller says nothing about the recipient or the provider
      expect(inspect(outcome, { depth: 10 })).not.toMatch(/super-secret|jane|EENVELOPE|550/);
    });

    it.each(templates)('masks the recipient when %s is sent', async (_template, send) => {
      setEnabled(true);
      (config as any).NODE_ENV = 'production';
      await send();

      expect(mockTransporter.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'jane.doe@example.com' })
      );
      expect(logged()).toHaveLength(1);
      expect(logged()[0].text).not.toMatch(/super-secret|jane\.doe/);
    });

    it('is one error without credentials when the SMTP server cannot be reached', async () => {
      setEnabled(true);
      mockTransporter.verify.mockRejectedValueOnce(
        Object.assign(new Error('Invalid login: test@example.com'), { code: 'EAUTH', responseCode: 535 })
      );
      await (emailService as any).verifyConnection();

      expect(logged()).toHaveLength(1);
      expect(logged()[0].level).toBe('error');
      expect(logged()[0].text).toContain('EAUTH 535');
      expect(logged()[0].text).not.toContain('test@example.com');
    });
  });
});
