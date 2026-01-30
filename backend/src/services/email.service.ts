import nodemailer, { Transporter } from 'nodemailer';
import { config } from '../config/env';
import { logger } from '../utils/logger';
import { IUserDocument } from '../models/user.model';

class EmailService {
  private transporter: Transporter | null = null;
  private emailEnabled: boolean;

  constructor() {
    this.emailEnabled = config.ENABLE_EMAIL;

    if (this.emailEnabled) {
      // Only create transporter if email is enabled
      this.transporter = nodemailer.createTransport({
        host: config.EMAIL_HOST,
        port: config.EMAIL_PORT,
        secure: config.EMAIL_PORT === 465, // true for 465, false for other ports
        auth: {
          user: config.EMAIL_USER,
          pass: config.EMAIL_PASSWORD,
        },
      });

      // Verify connection configuration
      this.verifyConnection();
    } else {
      logger.warn('Email service is DISABLED. Email notifications will be logged but not sent.');
      logger.info('To enable email service, set ENABLE_EMAIL=true in your .env file');
    }
  }

  private async verifyConnection(): Promise<void> {
    if (!this.transporter) {
      return;
    }

    try {
      await this.transporter.verify();
      logger.info('Email service is ready to send messages');
    } catch (error) {
      logger.error('Email service configuration error:', error);
      logger.warn('Email service will continue in mock mode. Emails will be logged but not sent.');
      // Don't throw error - allow app to continue
      this.emailEnabled = false;
      this.transporter = null;
    }
  }

  private isEmailEnabled(): boolean {
    return this.emailEnabled && this.transporter !== null;
  }

  private logEmailToConsole(mailOptions: { from: string; to: string; subject: string; text: string }): void {
    logger.info('='.repeat(80));
    logger.info('EMAIL MOCK MODE - Email not sent (ENABLE_EMAIL is disabled)');
    logger.info('='.repeat(80));
    logger.info(`From: ${mailOptions.from}`);
    logger.info(`To: ${mailOptions.to}`);
    logger.info(`Subject: ${mailOptions.subject}`);
    logger.info('-'.repeat(80));
    logger.info('Plain Text Content:');
    logger.info(mailOptions.text);
    logger.info('='.repeat(80));
  }

  async sendVerificationEmail(user: IUserDocument, token: string): Promise<void> {
    const verificationUrl = `${config.FRONTEND_URL}/verify-email/${token}`;

    const mailOptions = {
      from: `"Shortlinks" <${config.EMAIL_FROM}>`,
      to: user.email,
      subject: 'Verify Your Email Address',
      html: `
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Verify Your Email</title>
          </head>
          <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
            <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
              <h1 style="color: white; margin: 0;">Welcome to Shortlinks!</h1>
            </div>
            <div style="background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px;">
              <h2 style="color: #667eea;">Hello ${user.name},</h2>
              <p>Thank you for signing up! Please verify your email address to activate your account.</p>
              <div style="text-align: center; margin: 30px 0;">
                <a href="${verificationUrl}" style="background: #667eea; color: white; padding: 14px 30px; text-decoration: none; border-radius: 5px; display: inline-block; font-weight: bold;">Verify Email Address</a>
              </div>
              <p style="color: #666; font-size: 14px;">Or copy and paste this link in your browser:</p>
              <p style="color: #667eea; word-break: break-all; font-size: 14px;">${verificationUrl}</p>
              <p style="color: #999; font-size: 12px; margin-top: 30px;">This link will expire in 24 hours. If you didn't create an account, please ignore this email.</p>
            </div>
            <div style="text-align: center; padding: 20px; color: #999; font-size: 12px;">
              <p>&copy; ${new Date().getFullYear()} Shortlinks. All rights reserved.</p>
            </div>
          </body>
        </html>
      `,
      text: `
        Welcome to Shortlinks!

        Hello ${user.name},

        Thank you for signing up! Please verify your email address by clicking the link below:

        ${verificationUrl}

        This link will expire in 24 hours. If you didn't create an account, please ignore this email.

        Best regards,
        Shortlinks Team
      `,
    };

    try {
      if (this.isEmailEnabled()) {
        await this.transporter!.sendMail(mailOptions);
        logger.info(`Verification email sent to ${user.email}`);
      } else {
        // Mock mode - log email to console instead of sending
        this.logEmailToConsole(mailOptions);
        logger.info(`Verification email logged for ${user.email} (not sent - email service disabled)`);
      }
    } catch (error) {
      logger.error(`Error sending verification email to ${user.email}:`, error);
      // In development, log error but don't crash the app
      if (config.NODE_ENV === 'development') {
        logger.warn('Email sending failed in development mode. Continuing...');
        this.logEmailToConsole(mailOptions);
      } else {
        // In production, throw error
        throw new Error('Failed to send verification email');
      }
    }
  }

  async sendPasswordResetEmail(user: IUserDocument, token: string): Promise<void> {
    const resetUrl = `${config.FRONTEND_URL}/reset-password/${token}`;

    const mailOptions = {
      from: `"Shortlinks" <${config.EMAIL_FROM}>`,
      to: user.email,
      subject: 'Password Reset Request',
      html: `
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Reset Your Password</title>
          </head>
          <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
            <div style="background: linear-gradient(135deg, #f093fb 0%, #f5576c 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
              <h1 style="color: white; margin: 0;">Password Reset Request</h1>
            </div>
            <div style="background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px;">
              <h2 style="color: #f5576c;">Hello ${user.name},</h2>
              <p>You requested to reset your password. Click the button below to create a new password:</p>
              <div style="text-align: center; margin: 30px 0;">
                <a href="${resetUrl}" style="background: #f5576c; color: white; padding: 14px 30px; text-decoration: none; border-radius: 5px; display: inline-block; font-weight: bold;">Reset Password</a>
              </div>
              <p style="color: #666; font-size: 14px;">Or copy and paste this link in your browser:</p>
              <p style="color: #f5576c; word-break: break-all; font-size: 14px;">${resetUrl}</p>
              <p style="color: #999; font-size: 12px; margin-top: 30px;">This link will expire in 1 hour. If you didn't request a password reset, please ignore this email or contact support if you have concerns.</p>
            </div>
            <div style="text-align: center; padding: 20px; color: #999; font-size: 12px;">
              <p>&copy; ${new Date().getFullYear()} Shortlinks. All rights reserved.</p>
            </div>
          </body>
        </html>
      `,
      text: `
        Password Reset Request

        Hello ${user.name},

        You requested to reset your password. Click the link below to create a new password:

        ${resetUrl}

        This link will expire in 1 hour. If you didn't request a password reset, please ignore this email.

        Best regards,
        Shortlinks Team
      `,
    };

    try {
      if (this.isEmailEnabled()) {
        await this.transporter!.sendMail(mailOptions);
        logger.info(`Password reset email sent to ${user.email}`);
      } else {
        // Mock mode - log email to console instead of sending
        this.logEmailToConsole(mailOptions);
        logger.info(`Password reset email logged for ${user.email} (not sent - email service disabled)`);
      }
    } catch (error) {
      logger.error(`Error sending password reset email to ${user.email}:`, error);
      // In development, log error but don't crash the app
      if (config.NODE_ENV === 'development') {
        logger.warn('Email sending failed in development mode. Continuing...');
        this.logEmailToConsole(mailOptions);
      } else {
        // In production, throw error
        throw new Error('Failed to send password reset email');
      }
    }
  }

  async sendWelcomeEmail(user: IUserDocument): Promise<void> {
    const dashboardUrl = `${config.FRONTEND_URL}/dashboard`;

    const mailOptions = {
      from: `"Shortlinks" <${config.EMAIL_FROM}>`,
      to: user.email,
      subject: 'Welcome to Shortlinks!',
      html: `
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Welcome!</title>
          </head>
          <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
            <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
              <h1 style="color: white; margin: 0;">Welcome Aboard! 🎉</h1>
            </div>
            <div style="background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px;">
              <h2 style="color: #667eea;">Hello ${user.name},</h2>
              <p>Your email has been verified successfully! You're all set to start shortening URLs.</p>
              <h3 style="color: #667eea; margin-top: 30px;">What you can do now:</h3>
              <ul style="line-height: 2;">
                <li>Create short, memorable links</li>
                <li>Track clicks and analytics</li>
                <li>Customize your short URLs</li>
                <li>Share links across platforms</li>
              </ul>
              <div style="text-align: center; margin: 30px 0;">
                <a href="${dashboardUrl}" style="background: #667eea; color: white; padding: 14px 30px; text-decoration: none; border-radius: 5px; display: inline-block; font-weight: bold;">Go to Dashboard</a>
              </div>
              <p style="color: #666; font-size: 14px; margin-top: 30px;">Need help? Check out our documentation or contact our support team.</p>
            </div>
            <div style="text-align: center; padding: 20px; color: #999; font-size: 12px;">
              <p>&copy; ${new Date().getFullYear()} Shortlinks. All rights reserved.</p>
            </div>
          </body>
        </html>
      `,
      text: `
        Welcome to Shortlinks!

        Hello ${user.name},

        Your email has been verified successfully! You're all set to start shortening URLs.

        What you can do now:
        - Create short, memorable links
        - Track clicks and analytics
        - Customize your short URLs
        - Share links across platforms

        Visit your dashboard: ${dashboardUrl}

        Need help? Check out our documentation or contact our support team.

        Best regards,
        Shortlinks Team
      `,
    };

    try {
      if (this.isEmailEnabled()) {
        await this.transporter!.sendMail(mailOptions);
        logger.info(`Welcome email sent to ${user.email}`);
      } else {
        // Mock mode - log email to console instead of sending
        this.logEmailToConsole(mailOptions);
        logger.info(`Welcome email logged for ${user.email} (not sent - email service disabled)`);
      }
    } catch (error) {
      logger.error(`Error sending welcome email to ${user.email}:`, error);
      // Don't throw error for welcome email - it's not critical
      logger.warn('Welcome email failed but continuing (non-critical)');
    }
  }

  async sendPasswordChangedEmail(user: IUserDocument): Promise<void> {
    const mailOptions = {
      from: `"Shortlinks" <${config.EMAIL_FROM}>`,
      to: user.email,
      subject: 'Your Password Has Been Changed',
      html: `
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Password Changed</title>
          </head>
          <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
            <div style="background: linear-gradient(135deg, #11998e 0%, #38ef7d 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
              <h1 style="color: white; margin: 0;">Password Changed</h1>
            </div>
            <div style="background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px;">
              <h2 style="color: #11998e;">Hello ${user.name},</h2>
              <p>Your password has been successfully changed.</p>
              <p style="color: #666; margin-top: 20px;">If you did not make this change, please contact our support team immediately.</p>
              <div style="background: #fff3cd; border-left: 4px solid #ffc107; padding: 15px; margin: 20px 0; border-radius: 4px;">
                <p style="margin: 0; color: #856404;"><strong>Security Tip:</strong> Never share your password with anyone and use a unique, strong password for your account.</p>
              </div>
            </div>
            <div style="text-align: center; padding: 20px; color: #999; font-size: 12px;">
              <p>&copy; ${new Date().getFullYear()} Shortlinks. All rights reserved.</p>
            </div>
          </body>
        </html>
      `,
      text: `
        Password Changed

        Hello ${user.name},

        Your password has been successfully changed.

        If you did not make this change, please contact our support team immediately.

        Security Tip: Never share your password with anyone and use a unique, strong password for your account.

        Best regards,
        Shortlinks Team
      `,
    };

    try {
      if (this.isEmailEnabled()) {
        await this.transporter!.sendMail(mailOptions);
        logger.info(`Password changed notification sent to ${user.email}`);
      } else {
        // Mock mode - log email to console instead of sending
        this.logEmailToConsole(mailOptions);
        logger.info(`Password changed notification logged for ${user.email} (not sent - email service disabled)`);
      }
    } catch (error) {
      logger.error(`Error sending password changed email to ${user.email}:`, error);
      // Don't throw error - it's not critical
      logger.warn('Password changed notification failed but continuing (non-critical)');
    }
  }

  async sendSubscriptionUpgradeEmail(user: IUserDocument, plan: { name: string; price: number }): Promise<void> {
    const dashboardUrl = `${config.FRONTEND_URL}/dashboard/billing`;

    const mailOptions = {
      from: `"Shortlinks" <${config.EMAIL_FROM}>`,
      to: user.email,
      subject: `Welcome to ${plan.name}!`,
      html: `
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Subscription Upgraded</title>
          </head>
          <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
            <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
              <h1 style="color: white; margin: 0;">Welcome to ${plan.name}!</h1>
            </div>
            <div style="background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px;">
              <h2 style="color: #667eea;">Hello ${user.name},</h2>
              <p>Your subscription has been upgraded to <strong>${plan.name}</strong>. You now have access to all premium features!</p>
              <div style="text-align: center; margin: 30px 0;">
                <a href="${dashboardUrl}" style="background: #667eea; color: white; padding: 14px 30px; text-decoration: none; border-radius: 5px; display: inline-block; font-weight: bold;">View Your Subscription</a>
              </div>
            </div>
          </body>
        </html>
      `,
      text: `Welcome to ${plan.name}!\n\nHello ${user.name},\n\nYour subscription has been upgraded. Visit ${dashboardUrl} to view your subscription details.`,
    };

    try {
      if (this.isEmailEnabled()) {
        await this.transporter!.sendMail(mailOptions);
        logger.info(`Upgrade email sent to ${user.email}`);
      } else {
        this.logEmailToConsole(mailOptions);
      }
    } catch (error) {
      logger.error(`Error sending upgrade email to ${user.email}:`, error);
    }
  }

  async sendSubscriptionDowngradeEmail(user: IUserDocument, targetTier: string, effectiveDate: Date): Promise<void> {
    const mailOptions = {
      from: `"Shortlinks" <${config.EMAIL_FROM}>`,
      to: user.email,
      subject: 'Your Plan Change is Scheduled',
      html: `
        <!DOCTYPE html>
        <html>
          <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
            <h2>Hello ${user.name},</h2>
            <p>Your plan change to <strong>${targetTier}</strong> has been scheduled for ${effectiveDate.toDateString()}.</p>
            <p>You will continue to have access to your current features until then.</p>
          </body>
        </html>
      `,
      text: `Your plan change to ${targetTier} has been scheduled for ${effectiveDate.toDateString()}.`,
    };

    try {
      if (this.isEmailEnabled()) {
        await this.transporter!.sendMail(mailOptions);
      } else {
        this.logEmailToConsole(mailOptions);
      }
    } catch (error) {
      logger.error(`Error sending downgrade email to ${user.email}:`, error);
    }
  }

  async sendSubscriptionCancelledEmail(user: IUserDocument, accessUntil: Date): Promise<void> {
    const mailOptions = {
      from: `"Shortlinks" <${config.EMAIL_FROM}>`,
      to: user.email,
      subject: 'Your Subscription Has Been Cancelled',
      html: `
        <!DOCTYPE html>
        <html>
          <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
            <h2>Hello ${user.name},</h2>
            <p>Your subscription has been cancelled. You will have access to your current features until ${accessUntil.toDateString()}.</p>
            <p>We're sorry to see you go. If you change your mind, you can reactivate your subscription at any time.</p>
          </body>
        </html>
      `,
      text: `Your subscription has been cancelled. Access until ${accessUntil.toDateString()}.`,
    };

    try {
      if (this.isEmailEnabled()) {
        await this.transporter!.sendMail(mailOptions);
      } else {
        this.logEmailToConsole(mailOptions);
      }
    } catch (error) {
      logger.error(`Error sending cancellation email to ${user.email}:`, error);
    }
  }

  async sendTrialStartedEmail(user: IUserDocument, plan: { name: string }, trialEndDate: Date): Promise<void> {
    const mailOptions = {
      from: `"Shortlinks" <${config.EMAIL_FROM}>`,
      to: user.email,
      subject: `Your ${plan.name} Trial Has Started!`,
      html: `
        <!DOCTYPE html>
        <html>
          <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
            <h2>Hello ${user.name},</h2>
            <p>Your 14-day trial of <strong>${plan.name}</strong> has started! Enjoy all premium features until ${trialEndDate.toDateString()}.</p>
          </body>
        </html>
      `,
      text: `Your 14-day trial of ${plan.name} has started! Enjoy until ${trialEndDate.toDateString()}.`,
    };

    try {
      if (this.isEmailEnabled()) {
        await this.transporter!.sendMail(mailOptions);
      } else {
        this.logEmailToConsole(mailOptions);
      }
    } catch (error) {
      logger.error(`Error sending trial started email to ${user.email}:`, error);
    }
  }

  async sendTrialEndingEmail(user: IUserDocument): Promise<void> {
    const mailOptions = {
      from: `"Shortlinks" <${config.EMAIL_FROM}>`,
      to: user.email,
      subject: 'Your Trial is Ending Soon',
      html: `
        <!DOCTYPE html>
        <html>
          <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
            <h2>Hello ${user.name},</h2>
            <p>Your trial is ending in 3 days. Upgrade now to keep access to all premium features!</p>
          </body>
        </html>
      `,
      text: 'Your trial is ending in 3 days. Upgrade now to keep access to all premium features!',
    };

    try {
      if (this.isEmailEnabled()) {
        await this.transporter!.sendMail(mailOptions);
      } else {
        this.logEmailToConsole(mailOptions);
      }
    } catch (error) {
      logger.error(`Error sending trial ending email to ${user.email}:`, error);
    }
  }

  async sendPaymentFailedEmail(user: IUserDocument, reason: string, retryDate: Date): Promise<void> {
    const mailOptions = {
      from: `"Shortlinks" <${config.EMAIL_FROM}>`,
      to: user.email,
      subject: 'Payment Failed - Action Required',
      html: `
        <!DOCTYPE html>
        <html>
          <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
            <h2>Hello ${user.name},</h2>
            <p>Your payment could not be processed: ${reason}</p>
            <p>Please update your payment method. We will retry on ${retryDate.toDateString()}.</p>
          </body>
        </html>
      `,
      text: `Payment failed: ${reason}. Please update your payment method. Retry on ${retryDate.toDateString()}.`,
    };

    try {
      if (this.isEmailEnabled()) {
        await this.transporter!.sendMail(mailOptions);
      } else {
        this.logEmailToConsole(mailOptions);
      }
    } catch (error) {
      logger.error(`Error sending payment failed email to ${user.email}:`, error);
    }
  }

  async sendQuotaWarningEmail(
    user: IUserDocument,
    warningLevel: 'warning' | 'critical' | 'exceeded',
    usage: { links: { used: number; limit: number }; clicks: { used: number; limit: number } }
  ): Promise<void> {
    const levelText = warningLevel === 'exceeded' ? 'exceeded' : warningLevel === 'critical' ? 'critical' : 'approaching';

    const mailOptions = {
      from: `"Shortlinks" <${config.EMAIL_FROM}>`,
      to: user.email,
      subject: `Quota ${levelText.charAt(0).toUpperCase() + levelText.slice(1)} - Upgrade Your Plan`,
      html: `
        <!DOCTYPE html>
        <html>
          <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
            <h2>Hello ${user.name},</h2>
            <p>Your usage is ${levelText} your plan limits:</p>
            <ul>
              <li>Links: ${usage.links.used} / ${usage.links.limit}</li>
              <li>Clicks: ${usage.clicks.used} / ${usage.clicks.limit}</li>
            </ul>
            <p>Consider upgrading to continue using all features.</p>
          </body>
        </html>
      `,
      text: `Your usage is ${levelText} your plan limits. Links: ${usage.links.used}/${usage.links.limit}, Clicks: ${usage.clicks.used}/${usage.clicks.limit}.`,
    };

    try {
      if (this.isEmailEnabled()) {
        await this.transporter!.sendMail(mailOptions);
      } else {
        this.logEmailToConsole(mailOptions);
      }
    } catch (error) {
      logger.error(`Error sending quota warning email to ${user.email}:`, error);
    }
  }

  async sendRenewalReminderEmail(user: IUserDocument): Promise<void> {
    const mailOptions = {
      from: `"Shortlinks" <${config.EMAIL_FROM}>`,
      to: user.email,
      subject: 'Your Subscription is Expiring Soon',
      html: `
        <!DOCTYPE html>
        <html>
          <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
            <h2>Hello ${user.name},</h2>
            <p>Your subscription expires in 7 days. Renew now to keep access to all your premium features.</p>
          </body>
        </html>
      `,
      text: 'Your subscription expires in 7 days. Renew now to keep access to all your premium features.',
    };

    try {
      if (this.isEmailEnabled()) {
        await this.transporter!.sendMail(mailOptions);
      } else {
        this.logEmailToConsole(mailOptions);
      }
    } catch (error) {
      logger.error(`Error sending renewal reminder email to ${user.email}:`, error);
    }
  }
}

export const emailService = new EmailService();
