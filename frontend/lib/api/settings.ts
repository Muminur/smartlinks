import api from '../axios';
import type { ApiResponse } from '@/types';

/** What the interface has to know before anyone signs in */
export interface PublicSettings {
  /** The API answers 503 to everything but signing in and the admin console */
  maintenanceMode: boolean;
  /** Whether new accounts can be created, by email or through Google or GitHub */
  registrationEnabled: boolean;
  /** A message for everyone, in plain text of up to 500 characters; empty for none */
  announcement: string;
}

/** The site-wide settings; answered without a sign-in, and during maintenance */
export async function getPublicSettings(): Promise<PublicSettings> {
  const response = await api.get<ApiResponse<PublicSettings>>('/settings/public');
  if (!response.data.success || !response.data.data) {
    throw new Error(response.data.error?.message || 'Failed to load the site settings');
  }
  return response.data.data;
}
