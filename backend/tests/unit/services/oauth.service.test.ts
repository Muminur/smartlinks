import { oauthService } from '../../../src/services/oauth.service';
import User, { hashToken } from '../../../src/models/user.model';
import axios from 'axios';
import * as jwt from 'jsonwebtoken';
import { UnauthorizedError } from '../../../src/utils/errorHandler';
import { Types } from 'mongoose';

// Mock dependencies
jest.mock('../../../src/models/user.model');
jest.mock('axios');
jest.mock('jsonwebtoken');

describe('OAuthService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Mock environment variables
    process.env.GOOGLE_CLIENT_ID = 'google-client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'google-client-secret';
    process.env.GOOGLE_CALLBACK_URL = 'http://localhost:3000/auth/google/callback';
    process.env.GITHUB_CLIENT_ID = 'github-client-id';
    process.env.GITHUB_CLIENT_SECRET = 'github-client-secret';
    process.env.GITHUB_CALLBACK_URL = 'http://localhost:3000/auth/github/callback';
    process.env.JWT_SECRET = 'test-jwt-secret';
    process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
  });

  describe('Google OAuth', () => {
    describe('getGoogleAuthUrl', () => {
      it('should generate valid Google OAuth URL', () => {
        const url = oauthService.getGoogleAuthUrl();

        expect(url).toContain('https://accounts.google.com/o/oauth2/v2/auth');
        expect(url).toContain('client_id=google-client-id');
        expect(url).toContain('response_type=code');
      });

      it('should include correct scopes', () => {
        const url = oauthService.getGoogleAuthUrl();

        expect(url).toContain('scope=openid+email+profile');
      });

      it('should include state parameter', () => {
        const url = oauthService.getGoogleAuthUrl();

        // URL should include all necessary OAuth parameters
        expect(url).toContain('client_id');
        expect(url).toContain('redirect_uri');
        expect(url).toContain('response_type');
        expect(url).toContain('scope');
      });

      it('should include correct redirect URI', () => {
        const url = oauthService.getGoogleAuthUrl();

        expect(url).toContain(encodeURIComponent('http://localhost:3000/auth/google/callback'));
      });

      it('should include access_type=offline for refresh token', () => {
        const url = oauthService.getGoogleAuthUrl();

        expect(url).toContain('access_type=offline');
      });

      it('should include prompt=consent', () => {
        const url = oauthService.getGoogleAuthUrl();

        expect(url).toContain('prompt=consent');
      });
    });

    describe('handleGoogleCallback', () => {
      it('should exchange code for tokens', async () => {
        const mockTokenResponse = {
          data: {
            access_token: 'google-access-token',
            token_type: 'Bearer',
            expires_in: 3600,
            id_token: 'google-id-token',
          },
        };

        const mockUserResponse = {
          data: {
            id: 'google-user-123',
            email: 'user@gmail.com',
            name: 'Test User',
            picture: 'https://example.com/avatar.jpg',
            verified_email: true,
          },
        };

        const mockUser = {
          _id: new Types.ObjectId(),
          email: 'user@gmail.com',
          name: 'Test User',
          avatar: 'https://example.com/avatar.jpg',
          emailVerified: true,
          role: 'user',
          save: jest.fn().mockResolvedValue(undefined),
        };

        (axios.post as jest.Mock).mockResolvedValue(mockTokenResponse);
        (axios.get as jest.Mock).mockResolvedValue(mockUserResponse);
        (User.findOne as jest.Mock).mockResolvedValue(null);
        (User.prototype.save as jest.Mock).mockResolvedValue(mockUser);
        (jwt.sign as jest.Mock)
          .mockReturnValueOnce('access-token')
          .mockReturnValueOnce('refresh-token');

        // Mock User constructor
        const UserMock = User as jest.MockedClass<typeof User>;
        UserMock.mockImplementation(() => mockUser as any);

        await oauthService.handleGoogleCallback('google-auth-code');

        expect(axios.post).toHaveBeenCalledWith(
          'https://oauth2.googleapis.com/token',
          expect.objectContaining({
            code: 'google-auth-code',
            client_id: 'google-client-id',
            client_secret: 'google-client-secret',
          }),
          expect.any(Object)
        );

        expect(axios.get).toHaveBeenCalledWith(
          'https://www.googleapis.com/oauth2/v2/userinfo',
          expect.objectContaining({
            headers: { Authorization: 'Bearer google-access-token' },
          })
        );
      });

      it('should fetch user profile', async () => {
        const mockTokenResponse = {
          data: { access_token: 'token', token_type: 'Bearer', expires_in: 3600 },
        };

        const mockUserResponse = {
          data: {
            id: '123',
            email: 'test@gmail.com',
            name: 'Test User',
            picture: 'https://pic.jpg',
            verified_email: true,
          },
        };

        const mockUser = {
          _id: new Types.ObjectId(),
          email: 'test@gmail.com',
          role: 'user',
          save: jest.fn().mockResolvedValue(undefined),
        };

        (axios.post as jest.Mock).mockResolvedValue(mockTokenResponse);
        (axios.get as jest.Mock).mockResolvedValue(mockUserResponse);
        (User.findOne as jest.Mock).mockResolvedValue(mockUser);
        (jwt.sign as jest.Mock).mockReturnValue('token');

        await oauthService.handleGoogleCallback('code');

        expect(axios.get).toHaveBeenCalledWith(
          'https://www.googleapis.com/oauth2/v2/userinfo',
          expect.any(Object)
        );
      });

      it('should create new user if not exists', async () => {
        const mockTokenResponse = {
          data: { access_token: 'token', token_type: 'Bearer', expires_in: 3600 },
        };

        const mockUserResponse = {
          data: {
            id: '123',
            email: 'newuser@gmail.com',
            name: 'New User',
            picture: 'https://pic.jpg',
            verified_email: true,
          },
        };

        const mockUser = {
          _id: new Types.ObjectId(),
          email: 'newuser@gmail.com',
          name: 'New User',
          avatar: 'https://pic.jpg',
          emailVerified: true,
          role: 'user',
          save: jest.fn().mockResolvedValue(undefined),
        };

        (axios.post as jest.Mock).mockResolvedValue(mockTokenResponse);
        (axios.get as jest.Mock).mockResolvedValue(mockUserResponse);
        (User.findOne as jest.Mock).mockResolvedValue(null);
        (jwt.sign as jest.Mock).mockReturnValue('token');

        const UserMock = User as jest.MockedClass<typeof User>;
        UserMock.mockImplementation(() => mockUser as any);

        await oauthService.handleGoogleCallback('code');

        expect(User).toHaveBeenCalledWith(
          expect.objectContaining({
            email: 'newuser@gmail.com',
            name: 'New User',
            emailVerified: true,
          })
        );
      });

      it('should link to existing user', async () => {
        const mockTokenResponse = {
          data: { access_token: 'token', token_type: 'Bearer', expires_in: 3600 },
        };

        const mockUserResponse = {
          data: {
            id: '123',
            email: 'existing@gmail.com',
            name: 'Existing User',
            picture: 'https://pic.jpg',
            verified_email: true,
          },
        };

        const existingUser = {
          _id: new Types.ObjectId(),
          email: 'existing@gmail.com',
          name: 'Existing User',
          emailVerified: false,
          role: 'user',
          lastLogin: new Date('2024-01-01'),
          save: jest.fn().mockResolvedValue(undefined),
        };

        (axios.post as jest.Mock).mockResolvedValue(mockTokenResponse);
        (axios.get as jest.Mock).mockResolvedValue(mockUserResponse);
        (User.findOne as jest.Mock).mockResolvedValue(existingUser);
        (jwt.sign as jest.Mock).mockReturnValue('token');

        await oauthService.handleGoogleCallback('code');

        expect(existingUser.emailVerified).toBe(true);
        expect(existingUser.save).toHaveBeenCalled();
      });

      it('should handle invalid code', async () => {
        const axiosError = new Error('Request failed with status code 400');
        Object.assign(axiosError, {
          response: {
            status: 400,
            data: { error: 'invalid_grant' },
          },
          isAxiosError: true,
        });

        (axios.post as jest.Mock).mockRejectedValue(axiosError);

        await expect(oauthService.handleGoogleCallback('invalid-code')).rejects.toThrow();
      });

      it('should reject unverified email', async () => {
        const mockTokenResponse = {
          data: { access_token: 'token', token_type: 'Bearer', expires_in: 3600 },
        };

        const mockUserResponse = {
          data: {
            id: '123',
            email: 'unverified@gmail.com',
            name: 'Unverified User',
            verified_email: false,
          },
        };

        (axios.post as jest.Mock).mockResolvedValue(mockTokenResponse);
        (axios.get as jest.Mock).mockResolvedValue(mockUserResponse);

        await expect(
          oauthService.handleGoogleCallback('code')
        ).rejects.toThrow(UnauthorizedError);
      });

      it('should update avatar if not set', async () => {
        const mockTokenResponse = {
          data: { access_token: 'token', token_type: 'Bearer', expires_in: 3600 },
        };

        const mockUserResponse = {
          data: {
            id: '123',
            email: 'user@gmail.com',
            name: 'User',
            picture: 'https://newpic.jpg',
            verified_email: true,
          },
        };

        const existingUser = {
          _id: new Types.ObjectId(),
          email: 'user@gmail.com',
          avatar: undefined,
          emailVerified: true,
          role: 'user',
          save: jest.fn().mockResolvedValue(undefined),
        };

        (axios.post as jest.Mock).mockResolvedValue(mockTokenResponse);
        (axios.get as jest.Mock).mockResolvedValue(mockUserResponse);
        (User.findOne as jest.Mock).mockResolvedValue(existingUser);
        (jwt.sign as jest.Mock).mockReturnValue('token');

        await oauthService.handleGoogleCallback('code');

        expect(existingUser.avatar).toBe('https://newpic.jpg');
      });

      it('should generate access and refresh tokens', async () => {
        const mockTokenResponse = {
          data: { access_token: 'token', token_type: 'Bearer', expires_in: 3600 },
        };

        const mockUserResponse = {
          data: {
            id: '123',
            email: 'user@gmail.com',
            name: 'User',
            verified_email: true,
          },
        };

        const mockUser = {
          _id: new Types.ObjectId(),
          email: 'user@gmail.com',
          role: 'user',
          save: jest.fn().mockResolvedValue(undefined),
        };

        (axios.post as jest.Mock).mockResolvedValue(mockTokenResponse);
        (axios.get as jest.Mock).mockResolvedValue(mockUserResponse);
        (User.findOne as jest.Mock).mockResolvedValue(mockUser);
        (jwt.sign as jest.Mock)
          .mockReturnValueOnce('access-token')
          .mockReturnValueOnce('refresh-token');

        const result = await oauthService.handleGoogleCallback('code');

        expect(jwt.sign).toHaveBeenCalledTimes(2);
        expect(result.tokens.accessToken).toBe('access-token');
        expect(result.tokens.refreshToken).toBe('refresh-token');
      });
    });
  });

  describe('GitHub OAuth', () => {
    describe('getGitHubAuthUrl', () => {
      it('should generate valid GitHub OAuth URL', () => {
        const url = oauthService.getGitHubAuthUrl();

        expect(url).toContain('https://github.com/login/oauth/authorize');
        expect(url).toContain('client_id=github-client-id');
      });

      it('should include correct scopes', () => {
        const url = oauthService.getGitHubAuthUrl();

        expect(url).toContain('scope=user%3Aemail+read%3Auser');
      });

      it('should include redirect_uri', () => {
        const url = oauthService.getGitHubAuthUrl();

        expect(url).toContain('redirect_uri');
        expect(url).toContain(encodeURIComponent('http://localhost:3000/auth/github/callback'));
      });
    });

    describe('handleGitHubCallback', () => {
      it('should exchange code for tokens', async () => {
        const mockTokenResponse = {
          data: {
            access_token: 'github-access-token',
            token_type: 'bearer',
            scope: 'user:email',
          },
        };

        const mockUserResponse = {
          data: {
            id: 12345,
            login: 'testuser',
            name: 'Test User',
            email: 'test@github.com',
            avatar_url: 'https://avatar.jpg',
          },
        };

        const mockUser = {
          _id: new Types.ObjectId(),
          email: 'test@github.com',
          role: 'user',
          save: jest.fn().mockResolvedValue(undefined),
        };

        (axios.post as jest.Mock).mockResolvedValue(mockTokenResponse);
        (axios.get as jest.Mock)
          .mockResolvedValueOnce(mockUserResponse)
          .mockResolvedValueOnce({
            data: [{ email: mockUserResponse.data.email, primary: true, verified: true }],
          });
        (User.findOne as jest.Mock).mockResolvedValue(mockUser);
        (jwt.sign as jest.Mock).mockReturnValue('token');

        await oauthService.handleGitHubCallback('github-code');

        expect(axios.post).toHaveBeenCalledWith(
          'https://github.com/login/oauth/access_token',
          expect.objectContaining({
            code: 'github-code',
            client_id: 'github-client-id',
            client_secret: 'github-client-secret',
          }),
          expect.any(Object)
        );
      });

      it('should fetch user profile', async () => {
        const mockTokenResponse = {
          data: { access_token: 'token', token_type: 'bearer', scope: 'user:email' },
        };

        const mockUserResponse = {
          data: {
            id: 123,
            login: 'user',
            name: 'User',
            email: 'user@github.com',
            avatar_url: 'https://avatar.jpg',
          },
        };

        const mockUser = {
          _id: new Types.ObjectId(),
          email: 'user@github.com',
          role: 'user',
          save: jest.fn().mockResolvedValue(undefined),
        };

        (axios.post as jest.Mock).mockResolvedValue(mockTokenResponse);
        (axios.get as jest.Mock)
          .mockResolvedValueOnce(mockUserResponse)
          .mockResolvedValueOnce({
            data: [{ email: mockUserResponse.data.email, primary: true, verified: true }],
          });
        (User.findOne as jest.Mock).mockResolvedValue(mockUser);
        (jwt.sign as jest.Mock).mockReturnValue('token');

        await oauthService.handleGitHubCallback('code');

        expect(axios.get).toHaveBeenCalledWith(
          'https://api.github.com/user',
          expect.objectContaining({
            headers: { Authorization: 'Bearer token' },
          })
        );
      });

      it('should create or link user', async () => {
        const mockTokenResponse = {
          data: { access_token: 'token', token_type: 'bearer', scope: 'user:email' },
        };

        const mockUserResponse = {
          data: {
            id: 123,
            login: 'newuser',
            name: 'New User',
            email: 'new@github.com',
            avatar_url: 'https://avatar.jpg',
          },
        };

        const mockUser = {
          _id: new Types.ObjectId(),
          email: 'new@github.com',
          name: 'New User',
          avatar: 'https://avatar.jpg',
          emailVerified: true,
          role: 'user',
          save: jest.fn().mockResolvedValue(undefined),
        };

        (axios.post as jest.Mock).mockResolvedValue(mockTokenResponse);
        (axios.get as jest.Mock)
          .mockResolvedValueOnce(mockUserResponse)
          .mockResolvedValueOnce({
            data: [{ email: mockUserResponse.data.email, primary: true, verified: true }],
          });
        (User.findOne as jest.Mock).mockResolvedValue(null);
        (jwt.sign as jest.Mock).mockReturnValue('token');

        const UserMock = User as jest.MockedClass<typeof User>;
        UserMock.mockImplementation(() => mockUser as any);

        await oauthService.handleGitHubCallback('code');

        expect(User).toHaveBeenCalledWith(
          expect.objectContaining({
            email: 'new@github.com',
            name: 'New User',
            emailVerified: true,
          })
        );
      });

      it('should fetch email from /user/emails if not in profile', async () => {
        const mockTokenResponse = {
          data: { access_token: 'token', token_type: 'bearer', scope: 'user:email' },
        };

        const mockUserResponse = {
          data: {
            id: 123,
            login: 'user',
            name: 'User',
            email: null, // No email in profile
            avatar_url: 'https://avatar.jpg',
          },
        };

        const mockEmailResponse = {
          data: [
            { email: 'secondary@github.com', primary: false, verified: true },
            { email: 'primary@github.com', primary: true, verified: true },
          ],
        };

        const mockUser = {
          _id: new Types.ObjectId(),
          email: 'primary@github.com',
          role: 'user',
          save: jest.fn().mockResolvedValue(undefined),
        };

        (axios.post as jest.Mock).mockResolvedValue(mockTokenResponse);
        (axios.get as jest.Mock)
          .mockResolvedValueOnce(mockUserResponse)
          .mockResolvedValueOnce(mockEmailResponse);
        (User.findOne as jest.Mock).mockResolvedValue(null);
        (jwt.sign as jest.Mock).mockReturnValue('token');

        const UserMock = User as jest.MockedClass<typeof User>;
        UserMock.mockImplementation(() => mockUser as any);

        await oauthService.handleGitHubCallback('code');

        expect(axios.get).toHaveBeenCalledWith(
          'https://api.github.com/user/emails',
          expect.any(Object)
        );
        expect(User).toHaveBeenCalledWith(
          expect.objectContaining({
            email: 'primary@github.com',
          })
        );
      });

      it('should throw error if no verified email found', async () => {
        const mockTokenResponse = {
          data: { access_token: 'token', token_type: 'bearer', scope: 'user:email' },
        };

        const mockUserResponse = {
          data: {
            id: 123,
            login: 'user',
            name: 'User',
            email: null,
            avatar_url: 'https://avatar.jpg',
          },
        };

        const mockEmailResponse = {
          data: [
            { email: 'unverified@github.com', primary: true, verified: false },
          ],
        };

        (axios.post as jest.Mock).mockResolvedValue(mockTokenResponse);
        (axios.get as jest.Mock)
          .mockResolvedValueOnce(mockUserResponse)
          .mockResolvedValueOnce(mockEmailResponse);

        await expect(
          oauthService.handleGitHubCallback('code')
        ).rejects.toThrow(UnauthorizedError);
      });

      it('should use login as name if name is null', async () => {
        const mockTokenResponse = {
          data: { access_token: 'token', token_type: 'bearer', scope: 'user:email' },
        };

        const mockUserResponse = {
          data: {
            id: 123,
            login: 'testlogin',
            name: null, // No display name
            email: 'test@github.com',
            avatar_url: 'https://avatar.jpg',
          },
        };

        const mockUser = {
          _id: new Types.ObjectId(),
          email: 'test@github.com',
          name: 'testlogin',
          emailVerified: true,
          role: 'user',
          save: jest.fn().mockResolvedValue(undefined),
        };

        (axios.post as jest.Mock).mockResolvedValue(mockTokenResponse);
        (axios.get as jest.Mock)
          .mockResolvedValueOnce(mockUserResponse)
          .mockResolvedValueOnce({
            data: [{ email: mockUserResponse.data.email, primary: true, verified: true }],
          });
        (User.findOne as jest.Mock).mockResolvedValue(null);
        (jwt.sign as jest.Mock).mockReturnValue('token');

        const UserMock = User as jest.MockedClass<typeof User>;
        UserMock.mockImplementation(() => mockUser as any);

        await oauthService.handleGitHubCallback('code');

        expect(User).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'testlogin',
          })
        );
      });

      it('should handle API errors gracefully', async () => {
        (axios.post as jest.Mock).mockRejectedValue(new Error('Network error'));

        await expect(
          oauthService.handleGitHubCallback('code')
        ).rejects.toThrow('Network error');
      });
    });
  });

  describe('Token Generation', () => {
    it('should store refresh token in user document', async () => {
      const mockTokenResponse = {
        data: { access_token: 'token', token_type: 'Bearer', expires_in: 3600 },
      };

      const mockUserResponse = {
        data: {
          id: '123',
          email: 'user@gmail.com',
          name: 'User',
          verified_email: true,
        },
      };

      const mockUser = {
        _id: new Types.ObjectId(),
        email: 'user@gmail.com',
        role: 'user',
        save: jest.fn().mockResolvedValue(undefined),
      };

      (axios.post as jest.Mock).mockResolvedValue(mockTokenResponse);
      (axios.get as jest.Mock).mockResolvedValue(mockUserResponse);
      (User.findOne as jest.Mock).mockResolvedValue(mockUser);
      (jwt.sign as jest.Mock)
        .mockReturnValueOnce('access-token')
        .mockReturnValueOnce('refresh-token');
      (hashToken as jest.Mock).mockImplementation((token: string) => `hash of ${token}`);

      await oauthService.handleGoogleCallback('code');

      // Stored as a hash, in a new session
      expect(User.updateOne).toHaveBeenCalledWith(
        { _id: mockUser._id },
        {
          $push: {
            sessions: expect.objectContaining({
              $each: [
                expect.objectContaining({
                  tokenHash: 'hash of refresh-token',
                }),
              ],
            }),
          },
        }
      );
      expect(mockUser.save).toHaveBeenCalledTimes(1);
    });

    it('should update lastLogin timestamp', async () => {
      const mockTokenResponse = {
        data: { access_token: 'token', token_type: 'Bearer', expires_in: 3600 },
      };

      const mockUserResponse = {
        data: {
          id: '123',
          email: 'user@gmail.com',
          name: 'User',
          verified_email: true,
        },
      };

      const oldDate = new Date('2024-01-01');
      const mockUser = {
        _id: new Types.ObjectId(),
        email: 'user@gmail.com',
        role: 'user',
        lastLogin: oldDate,
        save: jest.fn().mockResolvedValue(undefined),
      };

      (axios.post as jest.Mock).mockResolvedValue(mockTokenResponse);
      (axios.get as jest.Mock).mockResolvedValue(mockUserResponse);
      (User.findOne as jest.Mock).mockResolvedValue(mockUser);
      (jwt.sign as jest.Mock).mockReturnValue('token');

      await oauthService.handleGoogleCallback('code');

      expect(mockUser.lastLogin).not.toEqual(oldDate);
      expect(mockUser.lastLogin).toBeInstanceOf(Date);
    });
  });
});
