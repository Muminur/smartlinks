import { Types } from 'mongoose';
import { AdminService } from '../src/services/admin.service';
import User, { IUserDocument } from '../src/models/user.model';
import Link, { ILinkDocument } from '../src/models/link.model';
import Payment from '../src/models/payment.model';
import AuditLog, { IAuditLogDocument } from '../src/models/auditLog.model';
import Ticket from '../src/models/ticket.model';
import SystemConfig from '../src/models/systemConfig.model';
import { ForbiddenError, NotFoundError, ValidationError } from '../src/utils/errorHandler';

describe('AdminService', () => {
  let adminService: AdminService;
  let adminUserId: string;
  let regularUserId: string;
  let testLinkId: string;

  beforeAll(() => {
    adminService = new AdminService();
  });

  // Settings apply to the whole site: a value left behind would steer the suites that run later
  afterAll(async () => {
    await SystemConfig.deleteMany({});
  });

  beforeEach(async () => {
    // Clear all collections
    await User.deleteMany({});
    await Link.deleteMany({});
    await Payment.deleteMany({});
    await AuditLog.deleteMany({});
    await Ticket.deleteMany({});
    await SystemConfig.deleteMany({});

    // Create admin user
    const adminUser = await User.create({
      email: 'admin@test.com',
      password: 'Admin123!@#',
      name: 'Admin User',
      role: 'admin',
      emailVerified: true,
      plan: { type: 'enterprise' },
      quota: { linksCreated: 0, linksLimit: 10000, clicksTracked: 0, clicksLimit: 1000000, domainsUsed: 0, domainsLimit: 100 },
    }) as IUserDocument;
    adminUserId = (adminUser._id as Types.ObjectId).toString();

    // Create regular user
    const regularUser = await User.create({
      email: 'user@test.com',
      password: 'User123!@#',
      name: 'Regular User',
      role: 'user',
      emailVerified: true,
      plan: { type: 'free' },
      quota: { linksCreated: 5, linksLimit: 50, clicksTracked: 100, clicksLimit: 1000, domainsUsed: 0, domainsLimit: 0 },
    }) as IUserDocument;
    regularUserId = (regularUser._id as Types.ObjectId).toString();

    // Create test link
    const testLink = await Link.create({
      slug: 'test-link',
      originalUrl: 'https://example.com',
      shortUrl: 'http://localhost:5000/test-link',
      userId: new Types.ObjectId(regularUserId),
      domain: 'localhost:5000',
      clicks: 50,
      isActive: true,
    }) as ILinkDocument;
    testLinkId = (testLink._id as Types.ObjectId).toString();

    // Create system config
    await SystemConfig.create({
      key: 'maintenance_mode',
      value: false,
      type: 'boolean',
      description: 'Enable maintenance mode',
      category: 'system',
    });
  });

  describe('User Management', () => {
    describe('getAllUsers', () => {
      it('should return paginated list of users', async () => {
        const result = await adminService.getAllUsers(adminUserId, { page: 1, limit: 10 });

        expect(result.data).toHaveLength(2);
        expect(result.pagination.totalItems).toBe(2);
        expect(result.pagination.currentPage).toBe(1);
      });

      it('should filter users by search query', async () => {
        const result = await adminService.getAllUsers(adminUserId, {
          page: 1,
          limit: 10,
          search: 'admin',
        });

        expect(result.data).toHaveLength(1);
        expect(result.data[0].email).toBe('admin@test.com');
      });

      it('should filter users by role', async () => {
        const result = await adminService.getAllUsers(adminUserId, {
          page: 1,
          limit: 10,
          role: 'user',
        });

        expect(result.data).toHaveLength(1);
        expect(result.data[0].role).toBe('user');
      });

      it('should filter users by plan type', async () => {
        const result = await adminService.getAllUsers(adminUserId, {
          page: 1,
          limit: 10,
          planType: 'enterprise',
        });

        expect(result.data).toHaveLength(1);
        expect(result.data[0].plan.type).toBe('enterprise');
      });
    });

    describe('banUser', () => {
      it('should ban a user', async () => {
        const result = await adminService.banUser(adminUserId, regularUserId, 'Violation of terms');

        expect(result.isBanned).toBe(true);
        expect(result.banReason).toBe('Violation of terms');

        // Verify audit log was created
        const auditLog = await AuditLog.findOne({
          event: 'USER_BANNED',
          targetId: regularUserId,
        });
        expect(auditLog).not.toBeNull();
        expect(auditLog?.performedBy.toString()).toBe(adminUserId);
      });

      it('should throw error when banning self', async () => {
        await expect(
          adminService.banUser(adminUserId, adminUserId, 'Self ban')
        ).rejects.toThrow(ForbiddenError);
      });

      it('should throw error when banning non-existent user', async () => {
        const fakeId = new Types.ObjectId().toString();
        await expect(
          adminService.banUser(adminUserId, fakeId, 'Ban reason')
        ).rejects.toThrow(NotFoundError);
      });
    });

    describe('unbanUser', () => {
      it('should unban a banned user', async () => {
        // First ban the user
        await adminService.banUser(adminUserId, regularUserId, 'Violation');

        // Then unban
        const result = await adminService.unbanUser(adminUserId, regularUserId);

        expect(result.isBanned).toBe(false);
        expect(result.banReason).toBeUndefined();

        // Verify audit log
        const auditLog = await AuditLog.findOne({
          event: 'USER_UNBANNED',
          targetId: regularUserId,
        });
        expect(auditLog).not.toBeNull();
      });
    });

    describe('deleteUser', () => {
      it('should delete a user and their links', async () => {
        await adminService.deleteUser(adminUserId, regularUserId);

        const deletedUser = await User.findById(regularUserId);
        expect(deletedUser).toBeNull();

        // Verify links were also deleted
        const userLinks = await Link.find({ userId: new Types.ObjectId(regularUserId) });
        expect(userLinks).toHaveLength(0);

        // Verify audit log
        const auditLog = await AuditLog.findOne({
          event: 'USER_DELETED',
          targetId: regularUserId,
        });
        expect(auditLog).not.toBeNull();
      });

      it('should throw error when deleting admin user', async () => {
        await expect(
          adminService.deleteUser(adminUserId, adminUserId)
        ).rejects.toThrow(ForbiddenError);
      });
    });
  });

  describe('System Statistics', () => {
    describe('getSystemStats', () => {
      beforeEach(async () => {
        // Add more test data for stats
        await User.create({
          email: 'user2@test.com',
          password: 'User123!@#',
          name: 'User Two',
          role: 'user',
          emailVerified: true,
          plan: { type: 'pro' },
          quota: { linksCreated: 10, linksLimit: 1000, clicksTracked: 500, clicksLimit: 50000, domainsUsed: 0, domainsLimit: 0 },
        });

        await Link.create({
          slug: 'test-link-2',
          originalUrl: 'https://example2.com',
          shortUrl: 'http://localhost:5000/test-link-2',
          domain: 'localhost:5000',
          clicks: 100,
          isActive: true,
        });
      });

      it('should return comprehensive system statistics', async () => {
        const stats = await adminService.getSystemStats(adminUserId);

        expect(stats).toHaveProperty('users');
        expect(stats).toHaveProperty('links');
        expect(stats).toHaveProperty('clicks');

        expect(stats.users.total).toBe(3);
        expect(stats.links.total).toBe(2);
        expect(stats.clicks.total).toBeGreaterThanOrEqual(150);
      });

      it('should return user breakdown by plan type', async () => {
        const stats = await adminService.getSystemStats(adminUserId);

        expect(stats.users.byPlan).toBeDefined();
        expect(stats.users.byPlan.free).toBe(1);
        expect(stats.users.byPlan.pro).toBe(1);
        expect(stats.users.byPlan.enterprise).toBe(1);
      });
    });

    describe('getRevenueStats', () => {
      beforeEach(async () => {
        // Create test payments
        const planId = new Types.ObjectId();
        await Payment.create([
          {
            userId: new Types.ObjectId(regularUserId),
            planId,
            transactionId: 'TXN-001',
            amount: 9.99,
            currency: 'USD',
            status: 'completed',
            paymentMethod: 'credit_card',
            paymentGateway: 'stripe',
          },
          {
            userId: new Types.ObjectId(regularUserId),
            planId,
            transactionId: 'TXN-002',
            amount: 29.99,
            currency: 'USD',
            status: 'completed',
            paymentMethod: 'credit_card',
            paymentGateway: 'stripe',
          },
          {
            userId: new Types.ObjectId(regularUserId),
            planId,
            transactionId: 'TXN-003',
            amount: 9.99,
            currency: 'USD',
            status: 'failed',
            paymentMethod: 'credit_card',
            paymentGateway: 'stripe',
          },
        ]);
      });

      it('should return revenue statistics', async () => {
        const stats = await adminService.getRevenueStats(adminUserId);

        expect(stats.totalRevenue).toBe(39.98);
        expect(stats.transactionCount).toBe(2); // Only completed
        expect(stats.currency).toBe('USD');
      });

      it('should filter revenue by date range', async () => {
        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);

        const stats = await adminService.getRevenueStats(adminUserId, {
          startDate: yesterday,
          endDate: new Date(),
        });

        expect(stats.totalRevenue).toBe(39.98);
      });
    });
  });

  describe('Content Moderation', () => {
    describe('getAllLinks', () => {
      it('should return all links for moderation', async () => {
        const result = await adminService.getAllLinks(adminUserId, { page: 1, limit: 10 });

        expect(result.data.length).toBeGreaterThanOrEqual(1);
        expect(result.pagination).toBeDefined();
      });

      it('should filter links by flagged status', async () => {
        // Flag a link first
        await adminService.flagLink(adminUserId, testLinkId, 'spam', 'Suspicious content');

        const result = await adminService.getAllLinks(adminUserId, {
          page: 1,
          limit: 10,
          isFlagged: true,
        });

        expect(result.data).toHaveLength(1);
        expect(result.data[0].moderation?.isFlagged).toBe(true);
      });
    });

    describe('flagLink', () => {
      it('should flag a link as malicious', async () => {
        const result = await adminService.flagLink(
          adminUserId,
          testLinkId,
          'malware',
          'Contains malicious redirect'
        );

        expect(result.moderation?.isFlagged).toBe(true);
        expect(result.moderation?.flagReason).toBe('malware');
        expect(result.moderation?.flaggedBy?.toString()).toBe(adminUserId);

        // Verify audit log
        const auditLog = await AuditLog.findOne({
          event: 'LINK_FLAGGED',
          targetId: testLinkId,
        });
        expect(auditLog).not.toBeNull();
      });

      it('should throw error for invalid flag reason', async () => {
        await expect(
          adminService.flagLink(adminUserId, testLinkId, 'invalid-reason' as never, 'Note')
        ).rejects.toThrow(ValidationError);
      });
    });

    describe('unflagLink', () => {
      it('should unflag a previously flagged link', async () => {
        await adminService.flagLink(adminUserId, testLinkId, 'spam', 'Suspicious');
        const result = await adminService.unflagLink(adminUserId, testLinkId);

        expect(result.moderation?.isFlagged).toBe(false);
      });
    });

    describe('deleteLink', () => {
      it('should permanently delete a link', async () => {
        await adminService.deleteLink(adminUserId, testLinkId);

        const deletedLink = await Link.findById(testLinkId);
        expect(deletedLink).toBeNull();

        // Verify audit log
        const auditLog = await AuditLog.findOne({
          event: 'LINK_DELETED',
          targetId: testLinkId,
        });
        expect(auditLog).not.toBeNull();
      });
    });
  });

  describe('Audit Log', () => {
    beforeEach(async () => {
      // Create some audit logs
      await AuditLog.create([
        {
          event: 'USER_BANNED',
          performedBy: new Types.ObjectId(adminUserId),
          targetId: regularUserId,
          targetType: 'user',
          details: { reason: 'Violation' },
          ipAddress: '127.0.0.1',
        },
        {
          event: 'CONFIG_UPDATED',
          performedBy: new Types.ObjectId(adminUserId),
          targetId: 'maintenance_mode',
          targetType: 'config',
          details: { oldValue: false, newValue: true },
          ipAddress: '127.0.0.1',
        },
      ]);
    });

    describe('getAuditLogs', () => {
      it('should return paginated audit logs', async () => {
        const result = await adminService.getAuditLogs(adminUserId, { page: 1, limit: 10 });

        expect(result.data.length).toBeGreaterThanOrEqual(2);
        expect(result.pagination).toBeDefined();
      });

      it('should filter audit logs by event type', async () => {
        const result = await adminService.getAuditLogs(adminUserId, {
          page: 1,
          limit: 10,
          event: 'USER_BANNED',
        });

        expect(result.data).toHaveLength(1);
        expect((result.data[0] as unknown as IAuditLogDocument).event).toBe('USER_BANNED');
      });

      it('should filter audit logs by performer', async () => {
        const result = await adminService.getAuditLogs(adminUserId, {
          page: 1,
          limit: 10,
          performedBy: adminUserId,
        });

        expect(result.data.length).toBeGreaterThanOrEqual(2);
      });
    });
  });

  describe('System Configuration', () => {
    describe('getSystemConfig', () => {
      it('should return all system configurations', async () => {
        const configs = await adminService.getSystemConfig(adminUserId);

        expect(configs.length).toBeGreaterThanOrEqual(1);
        expect(configs.find(c => c.key === 'maintenance_mode')).toBeDefined();
      });

      it('should filter configs by category', async () => {
        const configs = await adminService.getSystemConfig(adminUserId, 'system');

        configs.forEach(config => {
          expect(config.category).toBe('system');
        });
      });
    });

    describe('updateSystemConfig', () => {
      it('should update a system configuration', async () => {
        const result = await adminService.updateSystemConfig(
          adminUserId,
          'maintenance_mode',
          true
        );

        expect(result.value).toBe(true);

        // Verify audit log
        const auditLog = await AuditLog.findOne({
          event: 'CONFIG_UPDATED',
          targetId: 'maintenance_mode',
        });
        expect(auditLog).not.toBeNull();
      });

      it('should store a setting that has no stored value yet', async () => {
        const result = await adminService.updateSystemConfig(
          adminUserId,
          'registration_enabled',
          false,
          { type: 'boolean' }
        );

        expect(result).toMatchObject({ key: 'registration_enabled', value: false, applied: true });
        expect(await AuditLog.findOne({ event: 'CONFIG_CREATED' })).not.toBeNull();
      });

      it('should refuse a setting the server does not apply', async () => {
        await expect(
          adminService.updateSystemConfig(adminUserId, 'new_feature_flag', true, { type: 'boolean' })
        ).rejects.toMatchObject({ statusCode: 400, code: 'UNKNOWN_SETTING' });
        expect(await SystemConfig.getByKey('new_feature_flag')).toBeNull();
      });

      it('should refuse a value the setting cannot have', async () => {
        await expect(
          adminService.updateSystemConfig(adminUserId, 'maintenance_mode', 'on')
        ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_SETTING_VALUE' });
        expect((await SystemConfig.getByKey('maintenance_mode'))?.value).toBe(false);
      });
    });
  });

  describe('Support Tickets', () => {
    let ticketId: string;

    beforeEach(async () => {
      const ticket = await Ticket.create({
        userId: new Types.ObjectId(regularUserId),
        subject: 'Cannot create links',
        description: 'I am getting an error when trying to create short links',
        status: 'open',
        priority: 'medium',
        category: 'technical',
      });
      ticketId = ticket._id.toString();
    });

    describe('getTickets', () => {
      it('should return all tickets', async () => {
        const result = await adminService.getTickets(adminUserId, { page: 1, limit: 10 });

        expect(result.data).toHaveLength(1);
        expect(result.pagination).toBeDefined();
      });

      it('should filter tickets by status', async () => {
        const result = await adminService.getTickets(adminUserId, {
          page: 1,
          limit: 10,
          status: 'open',
        });

        expect(result.data).toHaveLength(1);
        expect(result.data[0].status).toBe('open');
      });

      it('should filter tickets by priority', async () => {
        const result = await adminService.getTickets(adminUserId, {
          page: 1,
          limit: 10,
          priority: 'medium',
        });

        expect(result.data).toHaveLength(1);
        expect(result.data[0].priority).toBe('medium');
      });
    });

    describe('updateTicket', () => {
      it('should update ticket status', async () => {
        const result = await adminService.updateTicket(adminUserId, ticketId, {
          status: 'in_progress',
        });

        expect(result.status).toBe('in_progress');
        expect(result.assignedTo?.toString()).toBe(adminUserId);
      });

      it('should add admin response to ticket', async () => {
        const result = await adminService.updateTicket(adminUserId, ticketId, {
          status: 'resolved',
          adminResponse: 'This issue has been fixed. Please try again.',
        });

        expect(result.status).toBe('resolved');
        expect(result.responses).toHaveLength(1);
        expect(result.responses[0].message).toBe('This issue has been fixed. Please try again.');
      });
    });

    describe('getTicketById', () => {
      it('should return a specific ticket with user info', async () => {
        const ticket = await adminService.getTicketById(adminUserId, ticketId);

        expect(ticket).toBeDefined();
        expect(ticket.subject).toBe('Cannot create links');
      });

      it('should throw error for non-existent ticket', async () => {
        const fakeId = new Types.ObjectId().toString();
        await expect(
          adminService.getTicketById(adminUserId, fakeId)
        ).rejects.toThrow(NotFoundError);
      });
    });
  });

  describe('Bulk Operations', () => {
    describe('bulkBanUsers', () => {
      let user2Id: string;
      let user3Id: string;

      beforeEach(async () => {
        const user2 = await User.create({
          email: 'user2@test.com',
          password: 'User123!@#',
          name: 'User Two',
          role: 'user',
          emailVerified: true,
          plan: { type: 'free' },
          quota: { linksCreated: 0, linksLimit: 50, clicksTracked: 0, clicksLimit: 1000, domainsUsed: 0, domainsLimit: 0 },
        }) as IUserDocument;
        user2Id = (user2._id as Types.ObjectId).toString();

        const user3 = await User.create({
          email: 'user3@test.com',
          password: 'User123!@#',
          name: 'User Three',
          role: 'user',
          emailVerified: true,
          plan: { type: 'free' },
          quota: { linksCreated: 0, linksLimit: 50, clicksTracked: 0, clicksLimit: 1000, domainsUsed: 0, domainsLimit: 0 },
        }) as IUserDocument;
        user3Id = (user3._id as Types.ObjectId).toString();
      });

      it('should ban multiple users', async () => {
        const result = await adminService.bulkBanUsers(
          adminUserId,
          [regularUserId, user2Id, user3Id],
          'Mass violation'
        );

        expect(result.successCount).toBe(3);
        expect(result.failedCount).toBe(0);

        // Verify all users are banned
        const users = await User.find({
          _id: { $in: [regularUserId, user2Id, user3Id].map(id => new Types.ObjectId(id)) },
        });
        users.forEach(user => {
          expect(user.isBanned).toBe(true);
        });
      });

      it('should skip admin users in bulk ban', async () => {
        const result = await adminService.bulkBanUsers(
          adminUserId,
          [regularUserId, adminUserId],
          'Mass violation'
        );

        expect(result.successCount).toBe(1);
        expect(result.failedCount).toBe(1);
      });
    });
  });

  describe('Backup Operations', () => {
    describe('createBackup', () => {
      it('should create a backup metadata record', async () => {
        const result = await adminService.createBackup(adminUserId, 'Full system backup');

        expect(result).toHaveProperty('backupId');
        expect(result).toHaveProperty('status', 'completed');
        expect(result).toHaveProperty('collections');

        // Verify audit log
        const auditLog = await AuditLog.findOne({
          event: 'BACKUP_CREATED',
        });
        expect(auditLog).not.toBeNull();
      });
    });
  });
});
