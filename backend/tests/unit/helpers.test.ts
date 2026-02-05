import mongoose from 'mongoose';
import { generateTestToken, generateAdminToken, generateExpiredToken } from '../helpers/auth.helper';
import * as jwt from 'jsonwebtoken';

describe('Test Helpers', () => {
  describe('Auth Helpers', () => {
    const userId = new mongoose.Types.ObjectId();
    const JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

    describe('generateTestToken', () => {
      it('should generate a valid JWT token', () => {
        const token = generateTestToken(userId);
        expect(token).toBeDefined();
        expect(typeof token).toBe('string');
        expect(token.split('.')).toHaveLength(3); // JWT has 3 parts
      });

      it('should include userId in token payload', () => {
        const token = generateTestToken(userId);
        const decoded = jwt.verify(token, JWT_SECRET) as any;
        expect(decoded.userId).toBe(userId.toString());
      });

      it('should include email in token payload', () => {
        const token = generateTestToken(userId);
        const decoded = jwt.verify(token, JWT_SECRET) as any;
        expect(decoded.email).toBe('test@example.com');
      });

      it('should default to user role', () => {
        const token = generateTestToken(userId);
        const decoded = jwt.verify(token, JWT_SECRET) as any;
        expect(decoded.role).toBe('user');
      });

      it('should accept custom role', () => {
        const token = generateTestToken(userId, 'admin');
        const decoded = jwt.verify(token, JWT_SECRET) as any;
        expect(decoded.role).toBe('admin');
      });

      it('should set expiration to 1 hour', () => {
        const token = generateTestToken(userId);
        const decoded = jwt.verify(token, JWT_SECRET) as any;
        const now = Math.floor(Date.now() / 1000);
        const expectedExpiry = now + 3600; // 1 hour
        expect(decoded.exp).toBeGreaterThan(now);
        expect(decoded.exp).toBeLessThanOrEqual(expectedExpiry + 10); // Allow 10 seconds tolerance
      });
    });

    describe('generateAdminToken', () => {
      it('should generate a token with admin role', () => {
        const token = generateAdminToken(userId);
        const decoded = jwt.verify(token, JWT_SECRET) as any;
        expect(decoded.role).toBe('admin');
      });

      it('should include userId', () => {
        const token = generateAdminToken(userId);
        const decoded = jwt.verify(token, JWT_SECRET) as any;
        expect(decoded.userId).toBe(userId.toString());
      });
    });

    describe('generateExpiredToken', () => {
      it('should generate an expired token', () => {
        const token = generateExpiredToken(userId);
        expect(() => {
          jwt.verify(token, JWT_SECRET);
        }).toThrow('jwt expired');
      });

      it('should still be decodable without verification', () => {
        const token = generateExpiredToken(userId);
        const decoded = jwt.decode(token) as any;
        expect(decoded.userId).toBe(userId.toString());
      });
    });

    describe('Token with ObjectId', () => {
      it('should accept ObjectId as userId', () => {
        const objectId = new mongoose.Types.ObjectId();
        const token = generateTestToken(objectId);
        const decoded = jwt.verify(token, JWT_SECRET) as any;
        expect(decoded.userId).toBe(objectId.toString());
      });

      it('should accept string as userId', () => {
        const stringId = userId.toString();
        const token = generateTestToken(stringId);
        const decoded = jwt.verify(token, JWT_SECRET) as any;
        expect(decoded.userId).toBe(stringId);
      });
    });
  });
});
