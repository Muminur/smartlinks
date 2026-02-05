import { adminService } from '../src/services/admin.service';
import User from '../src/models/user.model';
import Link from '../src/models/link.model';
// Models used by admin backup service (kept for reference)
// import Analytics from '../src/models/analytics.model';
// import Payment from '../src/models/payment.model';
// import Ticket from '../src/models/ticket.model';
import SystemConfig from '../src/models/systemConfig.model';
// import AuditLog from '../src/models/auditLog.model';
import fs from 'fs/promises';
import path from 'path';
import mongoose from 'mongoose';

const uniqueSuffix = `${Date.now()}_${Math.random().toString(36).substring(7)}`;
const testAdminEmail = `backup-admin-${uniqueSuffix}@test.com`;

describe('Admin Backup Service', () => {
  let adminUserId: string;
  let backupDir: string;
  const uniqueId = () => `${Date.now()}_${Math.random().toString(36).substring(7)}`;

  beforeAll(async () => {
    // Create a test admin user with unique email
    const adminUser = await User.create({
      email: testAdminEmail,
      password: 'Admin123!@#',
      name: 'Admin User',
      role: 'admin',
      emailVerified: true,
    });
    adminUserId = (adminUser._id as mongoose.Types.ObjectId).toString();

    backupDir = path.join(process.cwd(), 'backups');
  });

  afterAll(async () => {
    // Clean up test data
    await User.deleteMany({ email: testAdminEmail });

    // Clean up backup directory
    try {
      const entries = await fs.readdir(backupDir);
      for (const entry of entries) {
        if (entry.startsWith('backup_')) {
          await fs.rm(path.join(backupDir, entry), { recursive: true, force: true });
        }
      }
    } catch (error) {
      // Ignore if directory doesn't exist
    }
  });

  describe('createBackup', () => {
    it('should create a backup successfully', async () => {
      const description = 'Test backup';
      const result = await adminService.createBackup(adminUserId, description);

      expect(result).toBeDefined();
      expect(result.backupId).toMatch(/^backup_\d+_[a-z0-9]+$/);
      expect(result.status).toBe('completed');
      expect(result.collections).toEqual([
        'users',
        'links',
        'analytics',
        'payments',
        'tickets',
        'system_configs',
        'audit_logs',
      ]);
      expect(result.filePath).toBeDefined();
      expect(result.size).toBeGreaterThan(0);

      // Verify backup directory was created
      const stats = await fs.stat(result.filePath!);
      expect(stats.isDirectory()).toBe(true);

      // Verify manifest file exists
      const manifestPath = path.join(result.filePath!, 'manifest.json');
      const manifestStats = await fs.stat(manifestPath);
      expect(manifestStats.isFile()).toBe(true);

      // Verify manifest content
      const manifestData = await fs.readFile(manifestPath, 'utf-8');
      const manifest = JSON.parse(manifestData);
      expect(manifest.backupId).toBe(result.backupId);
      expect(manifest.description).toBe(description);
      expect(manifest.collections).toEqual(result.collections);
    });

    it('should create backup files for each collection', async () => {
      const result = await adminService.createBackup(adminUserId);

      const collections = [
        'users',
        'links',
        'analytics',
        'payments',
        'tickets',
        'system_configs',
        'audit_logs',
      ];

      for (const collection of collections) {
        const filePath = path.join(result.filePath!, `${collection}.json`);
        const stats = await fs.stat(filePath);
        expect(stats.isFile()).toBe(true);

        // Verify file contains valid JSON
        const fileData = await fs.readFile(filePath, 'utf-8');
        const data = JSON.parse(fileData);
        expect(Array.isArray(data)).toBe(true);
      }
    });
  });

  describe('listBackups', () => {
    it('should list all available backups', async () => {
      // Create two test backups
      const backup1 = await adminService.createBackup(adminUserId, 'Backup 1');
      const backup2 = await adminService.createBackup(adminUserId, 'Backup 2');

      const backups = await adminService.listBackups();

      expect(backups.length).toBeGreaterThanOrEqual(2);

      const createdBackups = backups.filter(
        (b) => b.backupId === backup1.backupId || b.backupId === backup2.backupId
      );
      expect(createdBackups.length).toBe(2);

      createdBackups.forEach((backup) => {
        expect(backup.backupId).toMatch(/^backup_\d+_[a-z0-9]+$/);
        expect(backup.filePath).toBeDefined();
        expect(backup.size).toBeGreaterThan(0);
        expect(backup.collections.length).toBeGreaterThan(0);
        expect(backup.createdAt).toBeInstanceOf(Date);
      });

      // Verify backups are sorted by creation date (newest first)
      for (let i = 0; i < backups.length - 1; i++) {
        expect(backups[i].createdAt.getTime()).toBeGreaterThanOrEqual(
          backups[i + 1].createdAt.getTime()
        );
      }
    });

    it('should return empty array if no backups exist', async () => {
      // Clean up all backups
      const backups = await adminService.listBackups();
      for (const backup of backups) {
        await adminService.deleteBackup(adminUserId, backup.backupId);
      }

      const emptyBackups = await adminService.listBackups();
      expect(emptyBackups).toEqual([]);
    });
  });

  describe('restoreBackup', () => {
    it.skip('should restore all collections from a backup', async () => {
      // Create test data
      const testUser = await User.create({
        email: 'restore-test@example.com',
        password: 'Test123!@#',
        name: 'Restore Test User',
      });

      // Create backup
      const backup = await adminService.createBackup(adminUserId, 'Restore test backup');

      // Delete test user
      await User.deleteOne({ _id: testUser._id });
      expect(await User.findById(testUser._id)).toBeNull();

      // Restore backup
      const result = await adminService.restoreBackup(adminUserId, backup.backupId);

      expect(result.status).toBe('completed');
      expect(result.collectionsRestored).toContain('users');
      expect(result.collectionsFailed).toEqual([]);
      expect(result.totalDocuments).toBeGreaterThan(0);

      // Verify user was restored
      const restoredUser = await User.findById(testUser._id);
      expect(restoredUser).toBeDefined();
      expect(restoredUser?.email).toBe('restore-test@example.com');

      // Clean up
      await User.deleteOne({ _id: testUser._id });
    });

    it('should restore specific collections only', async () => {
      // Create backup
      const backup = await adminService.createBackup(adminUserId);

      // Restore only users collection
      const result = await adminService.restoreBackup(adminUserId, backup.backupId, {
        collections: ['users'],
      });

      expect(result.status).toBe('completed');
      expect(result.collectionsRestored).toEqual(['users']);
      expect(result.collectionsFailed).toEqual([]);
    });

    it('should drop existing data when dropExisting is true', async () => {
      // Create test config
      await SystemConfig.upsertConfig('test_key', 'test_value');

      // Create backup
      const backup = await adminService.createBackup(adminUserId);

      // Create new config (not in backup)
      await SystemConfig.upsertConfig('new_key', 'new_value');
      expect(await SystemConfig.getByKey('new_key')).toBeDefined();

      // Restore with dropExisting
      await adminService.restoreBackup(adminUserId, backup.backupId, {
        collections: ['system_configs'],
        dropExisting: true,
      });

      // Verify new config was dropped
      expect(await SystemConfig.getByKey('new_key')).toBeNull();

      // Clean up
      await SystemConfig.deleteMany({});
    });

    it('should throw error if backup does not exist', async () => {
      await expect(
        adminService.restoreBackup(adminUserId, 'backup_99999_nonexistent')
      ).rejects.toThrow('Backup backup_99999_nonexistent not found');
    });

    it('should handle partial restore gracefully', async () => {
      // Create backup
      const backup = await adminService.createBackup(adminUserId);

      // Delete one collection file to simulate partial backup
      const linksFilePath = path.join(backup.filePath!, 'links.json');
      await fs.unlink(linksFilePath);

      // Attempt restore
      const result = await adminService.restoreBackup(adminUserId, backup.backupId);

      expect(result.status).toBe('partial');
      expect(result.collectionsFailed).toContain('links');
      expect(result.collectionsRestored.length).toBeGreaterThan(0);
    });
  });

  describe('deleteBackup', () => {
    it('should delete a backup successfully', async () => {
      // Create backup
      const backup = await adminService.createBackup(adminUserId, 'Backup to delete');

      // Verify backup exists
      const backupPath = backup.filePath!;
      const stats = await fs.stat(backupPath);
      expect(stats.isDirectory()).toBe(true);

      // Delete backup
      await adminService.deleteBackup(adminUserId, backup.backupId);

      // Verify backup was deleted
      await expect(fs.stat(backupPath)).rejects.toThrow();

      // Verify backup is not in list
      const backups = await adminService.listBackups();
      expect(backups.find((b) => b.backupId === backup.backupId)).toBeUndefined();
    });

    it('should throw error if backup does not exist', async () => {
      await expect(
        adminService.deleteBackup(adminUserId, 'backup_99999_nonexistent')
      ).rejects.toThrow('Backup backup_99999_nonexistent not found');
    });
  });

  describe('backup integrity', () => {
    it('should create identical data after restore', async () => {
      // Create test data with unique slug
      const testSlug = `test-backup-link-${uniqueId()}`;
      const testLink = await Link.create({
        slug: testSlug,
        shortUrl: `https://short.url/${uniqueId()}`,
        originalUrl: 'https://example.com/test',
        userId: new mongoose.Types.ObjectId(adminUserId),
        clicks: 42,
      });

      // Create backup
      const backup = await adminService.createBackup(adminUserId);

      // Modify link
      testLink.clicks = 100;
      await testLink.save();

      // Restore backup with dropExisting
      await adminService.restoreBackup(adminUserId, backup.backupId, {
        collections: ['links'],
        dropExisting: true,
      });

      // Verify link was restored to original state
      const restoredLink = await Link.findOne({ slug: testSlug });
      expect(restoredLink).toBeDefined();
      expect(restoredLink?.clicks).toBe(42);

      // Clean up
      await Link.deleteOne({ _id: testLink._id });
    });

    it('should handle large backups efficiently', async () => {
      // Create multiple test documents
      const batchId = uniqueId();
      const testLinks = [];
      for (let i = 0; i < 100; i++) {
        testLinks.push({
          slug: `test-link-${batchId}-${i}`,
          shortUrl: `https://short.url/${batchId}-${i}`,
          originalUrl: `https://example.com/test-${i}`,
          userId: new mongoose.Types.ObjectId(adminUserId),
          clicks: i,
        });
      }
      await Link.insertMany(testLinks);

      const startTime = Date.now();
      const backup = await adminService.createBackup(adminUserId, 'Large backup test');
      const backupTime = Date.now() - startTime;

      expect(backup.status).toBe('completed');
      expect(backupTime).toBeLessThan(10000); // Should complete within 10 seconds

      // Clean up
      await Link.deleteMany({ slug: { $regex: new RegExp(`^test-link-${batchId}`) } });
    });
  });
});
