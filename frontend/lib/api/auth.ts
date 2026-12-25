import { api } from '@/lib/axios';
import type { ApiResponse, User } from '@/types';

export interface LoginRequest {
  email: string;
  password: string;
}

export interface LoginResponse {
  user: User;
  accessToken: string;
}

export interface RegisterRequest {
  name: string;
  email: string;
  password: string;
}

export interface RegisterResponse {
  user: User;
  accessToken: string;
}

export interface ForgotPasswordRequest {
  email: string;
}

export interface ResetPasswordRequest {
  token: string;
  password: string;
  confirmPassword: string;
}

export interface VerifyEmailRequest {
  token: string;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export interface RefreshTokenResponse {
  accessToken: string;
}

/** React Query key of the signed-in user (see hooks/useCurrentUser) */
export const currentUserKey = ['auth', 'me'] as const;

/**
 * Auth API service
 */
export const authApi = {
  /**
   * Login with email and password
   */
  async login(
    credentials: LoginRequest
  ): Promise<ApiResponse<LoginResponse>> {
    const response = await api.post<ApiResponse<LoginResponse>>(
      '/auth/login',
      credentials
    );
    return response.data;
  },

  /**
   * Register a new user
   */
  async register(
    userData: RegisterRequest
  ): Promise<ApiResponse<RegisterResponse>> {
    const response = await api.post<ApiResponse<RegisterResponse>>(
      '/auth/register',
      userData
    );
    return response.data;
  },

  /**
   * Logout the current user
   */
  async logout(token?: string | null): Promise<ApiResponse<void>> {
    // The token is passed in because the caller clears storage straight away
    const response = await api.post<ApiResponse<void>>(
      '/auth/logout',
      undefined,
      token ? { headers: { Authorization: `Bearer ${token}` } } : undefined
    );
    return response.data;
  },

  /**
   * Request password reset email
   */
  async forgotPassword(
    data: ForgotPasswordRequest
  ): Promise<ApiResponse<{ message: string }>> {
    const response = await api.post<ApiResponse<{ message: string }>>(
      '/auth/forgot-password',
      data
    );
    return response.data;
  },

  /**
   * Reset password with token
   */
  async resetPassword(
    data: ResetPasswordRequest
  ): Promise<ApiResponse<{ message: string }>> {
    const response = await api.post<ApiResponse<{ message: string }>>(
      '/auth/reset-password',
      data
    );
    return response.data;
  },

  /**
   * Verify email with token
   */
  async verifyEmail(
    data: VerifyEmailRequest
  ): Promise<ApiResponse<{ message: string }>> {
    const response = await api.get<ApiResponse<{ message: string }>>(
      `/auth/verify-email/${data.token}`
    );
    return response.data;
  },

  /**
   * Resend verification email
   */
  async resendVerification(email: string): Promise<ApiResponse<{ message: string }>> {
    const response = await api.post<ApiResponse<{ message: string }>>(
      '/auth/resend-verification',
      { email }
    );
    return response.data;
  },

  /**
   * Get current user
   */
  async getCurrentUser(): Promise<ApiResponse<{ user: User }>> {
    const response = await api.get<ApiResponse<{ user: User }>>('/auth/me');
    return response.data;
  },

  /**
   * Change password
   */
  async changePassword(
    data: ChangePasswordRequest
  ): Promise<ApiResponse<{ message: string }>> {
    const response = await api.put<ApiResponse<{ message: string }>>(
      '/auth/change-password',
      data
    );
    return response.data;
  },

  /**
   * OAuth login (Google, GitHub)
   * Backend routes: GET /api/auth/google, GET /api/auth/github
   */
  getOAuthUrl(provider: 'google' | 'github'): string {
    return `${api.defaults.baseURL}/auth/${provider}`;
  },
};
