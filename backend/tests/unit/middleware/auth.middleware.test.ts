import { Response, NextFunction } from 'express';
import {
  authenticateToken,
  authorizeRoles,
  requireEmailVerification,
  optionalAuth,
  requireOwnershipOrAdmin,
  extractUserId,
  AuthRequest,
} from '../../../src/middleware/auth.middleware';
import { authService } from '../../../src/services/auth.service';
import { CacheService } from '../../../src/services/cache.service';
import { UnauthorizedError, ForbiddenError } from '../../../src/utils/errorHandler';
import { UserRole } from '../../../src/types';

// Mock dependencies
jest.mock('../../../src/services/auth.service');
jest.mock('../../../src/services/cache.service');
jest.mock('../../../src/utils/logger');

// Mock request/response helpers
const mockRequest = (overrides: Partial<AuthRequest> = {}): AuthRequest => {
  return {
    headers: {},
    cookies: {},
    user: undefined,
    ...overrides,
  } as AuthRequest;
};

const mockResponse = (): Response => {
  const res = {} as Response;
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  res.setHeader = jest.fn().mockReturnValue(res);
  return res;
};

const mockNext = jest.fn() as jest.MockedFunction<NextFunction>;

describe('Auth Middleware', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('authenticateToken', () => {
    it('should pass with valid JWT in Authorization header', async () => {
      const mockUser = {
        id: 'user123',
        email: 'test@example.com',
        role: 'user',
      };

      const req = mockRequest({
        headers: { authorization: 'Bearer valid-token' },
      });
      const res = mockResponse();

      (CacheService.get as jest.Mock).mockResolvedValue(null);
      (authService.verifyAccessToken as jest.Mock).mockReturnValue({
        id: 'user123',
        email: 'test@example.com',
        role: 'user',
      });
      (authService.getUserById as jest.Mock).mockResolvedValue({
        id: 'user123',
        email: 'test@example.com',
        role: 'user',
        emailVerified: true,
      });
      (CacheService.set as jest.Mock).mockResolvedValue(undefined);

      await authenticateToken(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
      expect(req.user).toEqual(mockUser);
      expect(authService.verifyAccessToken).toHaveBeenCalledWith('valid-token');
      expect(CacheService.set).toHaveBeenCalled();
    });

    it('should use cached user data when available', async () => {
      const mockUser = {
        id: 'user123',
        email: 'test@example.com',
        role: 'user',
      };

      const req = mockRequest({
        headers: { authorization: 'Bearer cached-token' },
      });
      const res = mockResponse();

      (CacheService.get as jest.Mock).mockResolvedValue(mockUser);
      (authService.verifyAccessToken as jest.Mock).mockReturnValue(mockUser);

      await authenticateToken(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
      expect(req.user).toEqual(mockUser);
      expect(authService.verifyAccessToken).toHaveBeenCalledWith('cached-token');
      expect(authService.getUserById).not.toHaveBeenCalled();
    });

    it('should reject missing token with 401', async () => {
      const req = mockRequest({
        headers: {},
      });
      const res = mockResponse();

      await authenticateToken(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(UnauthorizedError));
      const error = mockNext.mock.calls[0][0] as unknown as UnauthorizedError;
      expect(error.message).toBe('No token provided');
    });

    it('should reject invalid Authorization header format', async () => {
      const req = mockRequest({
        headers: { authorization: 'InvalidFormat token' },
      });
      const res = mockResponse();

      await authenticateToken(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(UnauthorizedError));
    });

    it('should reject expired token with 401', async () => {
      const req = mockRequest({
        headers: { authorization: 'Bearer expired-token' },
      });
      const res = mockResponse();

      (CacheService.get as jest.Mock).mockResolvedValue(null);
      (authService.verifyAccessToken as jest.Mock).mockImplementation(() => {
        throw new Error('Token expired');
      });

      await authenticateToken(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
    });

    it('should reject invalid token signature', async () => {
      const req = mockRequest({
        headers: { authorization: 'Bearer invalid-signature-token' },
      });
      const res = mockResponse();

      (CacheService.get as jest.Mock).mockResolvedValue(null);
      (authService.verifyAccessToken as jest.Mock).mockImplementation(() => {
        throw new Error('Invalid signature');
      });

      await authenticateToken(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(Error));
    });

    it('should handle missing Bearer prefix', async () => {
      const req = mockRequest({
        headers: { authorization: 'token-without-bearer' },
      });
      const res = mockResponse();

      await authenticateToken(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(UnauthorizedError));
      const error = mockNext.mock.calls[0][0] as unknown as UnauthorizedError;
      expect(error.message).toBe('No token provided');
    });

    it('should handle empty token after Bearer', async () => {
      const req = mockRequest({
        headers: { authorization: 'Bearer ' },
      });
      const res = mockResponse();

      await authenticateToken(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(UnauthorizedError));
      const error = mockNext.mock.calls[0][0] as unknown as UnauthorizedError;
      expect(error.message).toBe('Invalid token format');
    });
  });

  describe('authorizeRoles', () => {
    it('should pass for user with required role', () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: UserRole.ADMIN };
      const res = mockResponse();

      const middleware = authorizeRoles(UserRole.ADMIN);
      middleware(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
    });

    it('should reject user without required role with 403', () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: UserRole.USER };
      const res = mockResponse();

      const middleware = authorizeRoles(UserRole.ADMIN);
      middleware(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(ForbiddenError));
    });

    it('should handle multiple allowed roles', () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: UserRole.MODERATOR };
      const res = mockResponse();

      const middleware = authorizeRoles(UserRole.ADMIN, UserRole.MODERATOR);
      middleware(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
    });

    it('should reject unauthenticated user', () => {
      const req = mockRequest();
      const res = mockResponse();

      const middleware = authorizeRoles(UserRole.USER);
      middleware(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(UnauthorizedError));
      const error = mockNext.mock.calls[0][0] as unknown as UnauthorizedError;
      expect(error.message).toBe('User not authenticated');
    });
  });

  describe('requireEmailVerification', () => {
    it('should pass for verified user', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      (authService.getUserById as jest.Mock).mockResolvedValue({
        id: 'user123',
        email: 'test@example.com',
        emailVerified: true,
      });

      await requireEmailVerification(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
    });

    it('should reject unverified user with 403', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: 'user' };
      const res = mockResponse();

      (authService.getUserById as jest.Mock).mockResolvedValue({
        id: 'user123',
        email: 'test@example.com',
        emailVerified: false,
      });

      await requireEmailVerification(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(ForbiddenError));
      const error = mockNext.mock.calls[0][0] as unknown as ForbiddenError;
      expect(error.message).toContain('Email verification required');
    });

    it('should reject unauthenticated user', async () => {
      const req = mockRequest();
      const res = mockResponse();

      await requireEmailVerification(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(UnauthorizedError));
    });
  });

  describe('optionalAuth', () => {
    it('should attach user if valid token present', async () => {
      const req = mockRequest({
        headers: { authorization: 'Bearer valid-token' },
      });
      const res = mockResponse();

      (authService.verifyAccessToken as jest.Mock).mockReturnValue({
        id: 'user123',
        email: 'test@example.com',
        role: 'user',
      });

      await optionalAuth(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
      expect(req.user).toEqual({
        id: 'user123',
        email: 'test@example.com',
        role: 'user',
      });
    });

    it('should proceed without user if no token', async () => {
      const req = mockRequest({
        headers: {},
      });
      const res = mockResponse();

      await optionalAuth(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
      expect(req.user).toBeUndefined();
    });

    it('should not error on invalid token', async () => {
      const req = mockRequest({
        headers: { authorization: 'Bearer invalid-token' },
      });
      const res = mockResponse();

      (authService.verifyAccessToken as jest.Mock).mockImplementation(() => {
        throw new Error('Invalid token');
      });

      await optionalAuth(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
      expect(req.user).toBeUndefined();
    });

    it('should handle malformed authorization header', async () => {
      const req = mockRequest({
        headers: { authorization: 'InvalidFormat' },
      });
      const res = mockResponse();

      await optionalAuth(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
      expect(req.user).toBeUndefined();
    });
  });

  describe('requireOwnershipOrAdmin', () => {
    it('should pass if user owns resource', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: UserRole.USER };
      const res = mockResponse();

      const getUserId = (_req: AuthRequest) => 'user123';
      const middleware = requireOwnershipOrAdmin(getUserId);

      await middleware(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
    });

    it('should reject if user does not own resource', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'user123', email: 'test@example.com', role: UserRole.USER };
      const res = mockResponse();

      const getUserId = (_req: AuthRequest) => 'other-user-id';
      const middleware = requireOwnershipOrAdmin(getUserId);

      await middleware(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(ForbiddenError));
    });

    it('should allow admin to access any resource', async () => {
      const req = mockRequest();
      (req as any).user = { id: 'admin123', email: 'admin@example.com', role: UserRole.ADMIN };
      const res = mockResponse();

      const getUserId = (_req: AuthRequest) => 'other-user-id';
      const middleware = requireOwnershipOrAdmin(getUserId);

      await middleware(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
    });

    it('should reject unauthenticated user', async () => {
      const req = mockRequest();
      const res = mockResponse();

      const getUserId = (_req: AuthRequest) => 'user123';
      const middleware = requireOwnershipOrAdmin(getUserId);

      await middleware(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(UnauthorizedError));
    });
  });

  describe('extractUserId', () => {
    it('should extract user ID from valid token', async () => {
      const req = mockRequest({
        headers: { authorization: 'Bearer valid-token' },
      });
      const res = mockResponse();

      (authService.verifyAccessToken as jest.Mock).mockReturnValue({
        id: 'user123',
        email: 'test@example.com',
        role: 'user',
      });

      await extractUserId(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith();
      expect(req.user).toEqual({
        id: 'user123',
        email: 'test@example.com',
        role: 'user',
      });
    });

    it('should not verify user exists in DB', async () => {
      const req = mockRequest({
        headers: { authorization: 'Bearer valid-token' },
      });
      const res = mockResponse();

      (authService.verifyAccessToken as jest.Mock).mockReturnValue({
        id: 'user123',
        email: 'test@example.com',
        role: 'user',
      });

      await extractUserId(req, res, mockNext);

      expect(authService.getUserById).not.toHaveBeenCalled();
    });

    it('should reject missing token', async () => {
      const req = mockRequest({
        headers: {},
      });
      const res = mockResponse();

      await extractUserId(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(UnauthorizedError));
    });

    it('should reject invalid token format', async () => {
      const req = mockRequest({
        headers: { authorization: 'InvalidFormat' },
      });
      const res = mockResponse();

      await extractUserId(req, res, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(UnauthorizedError));
    });
  });
});
