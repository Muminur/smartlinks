import api from '../axios';
import type { ApiResponse, PaginatedResponse, BackendPaginatedResponse } from '@/types';

/**
 * Domain types
 */
export interface Domain {
  _id: string;
  userId: string;
  domain: string;
  status: 'pending' | 'verified' | 'active' | 'inactive' | 'failed';
  verificationMethod: 'dns' | 'file' | 'meta';
  verificationToken: string;
  dnsRecords: {
    type: 'A' | 'CNAME' | 'TXT';
    name: string;
    value: string;
    verified: boolean;
    lastChecked?: string;
  }[];
  sslStatus?: 'pending' | 'active' | 'expired' | 'error';
  sslExpiresAt?: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
  verifiedAt?: string;
}

export interface DomainFilters {
  search?: string;
  status?: Domain['status'] | 'all';
  sortBy?: 'createdAt' | 'domain' | 'status' | 'verifiedAt';
  sortOrder?: 'asc' | 'desc';
}

export interface AddDomainData {
  domain: string;
  verificationMethod: 'dns' | 'file' | 'meta';
}

export interface SSLCertificateInfo {
  issuer: string;
  subject: string;
  validFrom: string;
  validTo: string;
  serialNumber?: string;
  fingerprint?: string;
  alternativeNames: string[];
}

export interface SSLExpirationInfo {
  expiring: boolean;
  hasSSL: boolean;
  daysUntilExpiration?: number;
  expiresAt?: string;
  autoRenewEnabled?: boolean;
  message: string;
}

export interface UpdateDomainData {
  isDefault?: boolean;
  sslEnabled?: boolean;
  isActive?: boolean;
}

/**
 * Get all domains with pagination and filters
 */
export async function getDomains(
  params?: DomainFilters & { page?: number; limit?: number }
): Promise<PaginatedResponse<Domain>> {
  const response = await api.get<ApiResponse<BackendPaginatedResponse<Domain>>>(
    '/domains',
    { params }
  );

  if (!response.data.success || !response.data.data) {
    const errorMessage = response.data.error?.message || 'Failed to fetch domains';
    throw new Error(errorMessage);
  }

  const backendData = response.data.data;

  if (!backendData.pagination) {
    throw new Error('Invalid response format: missing pagination data');
  }

  return {
    data: backendData.data || [],
    total: backendData.pagination.totalItems || 0,
    page: backendData.pagination.currentPage || 1,
    limit: backendData.pagination.itemsPerPage || 20,
    totalPages: backendData.pagination.totalPages || 0,
  };
}

/**
 * Get a single domain by ID
 */
export async function getDomainById(id: string): Promise<Domain> {
  const response = await api.get<ApiResponse<{ domain: Domain }>>(`/domains/${id}`);
  if (!response.data.success || !response.data.data) {
    throw new Error(response.data.error?.message || 'Failed to fetch domain');
  }
  return response.data.data.domain;
}

/**
 * Add a new domain
 */
export async function addDomain(data: AddDomainData): Promise<Domain> {
  const response = await api.post<ApiResponse<{ domain: Domain }>>(
    '/domains',
    data
  );
  if (!response.data.success || !response.data.data) {
    throw new Error(response.data.error?.message || 'Failed to add domain');
  }
  return response.data.data.domain;
}

/**
 * Delete a domain
 */
export async function deleteDomain(id: string): Promise<void> {
  const response = await api.delete<ApiResponse<void>>(`/domains/${id}`);
  if (!response.data.success) {
    throw new Error(response.data.error?.message || 'Failed to delete domain');
  }
}

/**
 * Verify domain DNS records
 */
export async function verifyDomain(id: string): Promise<{
  verified: boolean;
  records: Domain['dnsRecords'];
  message: string;
}> {
  const response = await api.post<
    ApiResponse<{
      verified: boolean;
      records: Domain['dnsRecords'];
      message: string;
    }>
  >(`/domains/${id}/verify`);

  if (!response.data.success || !response.data.data) {
    throw new Error(response.data.error?.message || 'Failed to verify domain');
  }

  return response.data.data;
}

/**
 * Get domain verification status
 */
export async function getDomainStatus(id: string): Promise<{
  status: Domain['status'];
  dnsRecords: Domain['dnsRecords'];
  sslStatus?: Domain['sslStatus'];
  message?: string;
}> {
  const response = await api.get<
    ApiResponse<{
      status: Domain['status'];
      dnsRecords: Domain['dnsRecords'];
      sslStatus?: Domain['sslStatus'];
      message?: string;
    }>
  >(`/domains/${id}/status`);

  if (!response.data.success || !response.data.data) {
    throw new Error(response.data.error?.message || 'Failed to get domain status');
  }

  return response.data.data;
}

/**
 * Set domain as default
 */
export async function setDefaultDomain(id: string): Promise<Domain> {
  const response = await api.patch<ApiResponse<{ domain: Domain }>>(
    `/domains/${id}/default`
  );
  if (!response.data.success || !response.data.data) {
    throw new Error(response.data.error?.message || 'Failed to set default domain');
  }
  return response.data.data.domain;
}

/**
 * Update domain settings
 */
export async function updateDomain(
  id: string,
  data: UpdateDomainData
): Promise<Domain> {
  const response = await api.patch<ApiResponse<{ domain: Domain }>>(
    `/domains/${id}`,
    data
  );
  if (!response.data.success || !response.data.data) {
    throw new Error(response.data.error?.message || 'Failed to update domain');
  }
  return response.data.data.domain;
}

/**
 * Domain Analytics Types
 */
export interface DomainAnalytics {
  totalClicks: number;
  uniqueVisitors: number;
  topLinks: Array<{
    linkId: string;
    clicks: number;
    slug: string;
  }>;
  clickTrend: Array<{
    date: string;
    count: number;
  }>;
  referrers?: Array<{
    source: string;
    count: number;
  }>;
  countries?: Array<{
    country: string;
    count: number;
  }>;
}

/**
 * Get domain analytics
 */
export async function getDomainAnalytics(
  id: string,
  params?: {
    startDate?: string;
    endDate?: string;
  }
): Promise<DomainAnalytics> {
  const response = await api.get<ApiResponse<DomainAnalytics>>(
    `/domains/${id}/analytics`,
    { params }
  );

  if (!response.data.success || !response.data.data) {
    throw new Error(response.data.error?.message || 'Failed to fetch domain analytics');
  }

  return response.data.data;
}

/**
 * Get SSL certificate information
 */
export async function getSSLInfo(id: string): Promise<SSLCertificateInfo> {
  const response = await api.get<ApiResponse<{ domain: string; sslInfo: SSLCertificateInfo }>>(
    `/domains/${id}/ssl/info`
  );

  if (!response.data.success || !response.data.data) {
    throw new Error(response.data.error?.message || 'Failed to fetch SSL info');
  }

  return response.data.data.sslInfo;
}

/**
 * Check SSL certificate expiration
 */
export async function getSSLExpiration(id: string): Promise<SSLExpirationInfo> {
  const response = await api.get<ApiResponse<SSLExpirationInfo>>(
    `/domains/${id}/ssl/expiration`
  );

  if (!response.data.success || !response.data.data) {
    throw new Error(response.data.error?.message || 'Failed to check SSL expiration');
  }

  return response.data.data;
}
