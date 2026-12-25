import api from '../axios';
import type { ApiResponse, PaginatedResponse } from '@/types';

/**
 * Domain types
 */
export interface Domain {
  _id: string;
  userId: string;
  domain: string;
  /** Derived from isVerified and isActive: the backend stores no status field */
  status: 'pending' | 'verified' | 'inactive';
  verificationMethod: 'dns' | 'http' | 'email';
  verificationToken: string;
  dnsRecords: {
    type: 'A' | 'CNAME' | 'TXT';
    name: string;
    value: string;
    verified: boolean;
    lastChecked?: string;
  }[];
  sslStatus?: 'active' | 'expired';
  /** The stored setting, which stays on when the certificate has expired */
  sslEnabled?: boolean;
  sslExpiresAt?: string;
  createdAt: string;
  updatedAt: string;
  verifiedAt?: string;
}

export interface DomainFilters {
  search?: string;
  status?: Domain['status'] | 'all';
  sortBy?: 'createdAt' | 'domain';
  sortOrder?: 'asc' | 'desc';
}

export interface AddDomainData {
  domain: string;
  verificationMethod: 'dns' | 'http';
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
  sslEnabled?: boolean;
  isActive?: boolean;
}

/** A domain as the backend serialises it */
interface ApiDomain extends Omit<Domain, 'status' | 'sslStatus' | 'sslExpiresAt' | 'verifiedAt'> {
  isVerified: boolean;
  isActive: boolean;
  sslEnabled: boolean;
  sslCertificate?: { expiresAt?: string | null };
  lastVerifiedAt?: string | null;
}

function toDomain(raw: ApiDomain): Domain {
  const expiresAt = raw.sslCertificate?.expiresAt ?? undefined;
  return {
    ...raw,
    status: !raw.isVerified ? 'pending' : raw.isActive ? 'verified' : 'inactive',
    sslStatus:
      expiresAt && new Date(expiresAt) < new Date()
        ? 'expired'
        : raw.sslEnabled
          ? 'active'
          : undefined,
    sslExpiresAt: expiresAt,
    verifiedAt: raw.lastVerifiedAt ?? undefined,
  };
}

/** Unwraps a `{ domain }` response */
function domainFrom(
  body: ApiResponse<{ domain: ApiDomain }>,
  fallback: string
): Domain {
  if (!body.success || !body.data) {
    throw new Error(body.error?.message || fallback);
  }
  return toDomain(body.data.domain);
}

/**
 * Get all domains with pagination and filters. The backend filters only by
 * isVerified / isActive, so `search` is applied to the returned page.
 */
export async function getDomains(
  params: DomainFilters & { page?: number; limit?: number } = {}
): Promise<PaginatedResponse<Domain>> {
  const { status = 'all', search, sortOrder, ...rest } = params;
  const response = await api.get<
    ApiResponse<{
      data: ApiDomain[];
      pagination: { page: number; limit: number; total: number; pages: number };
    }>
  >('/domains', {
    params: {
      limit: 100,
      ...rest,
      order: sortOrder,
      isVerified: status === 'all' ? undefined : status !== 'pending',
      isActive: status === 'verified' ? true : status === 'inactive' ? false : undefined,
    },
  });

  if (!response.data.success || !response.data.data) {
    throw new Error(response.data.error?.message || 'Failed to fetch domains');
  }

  const { data, pagination } = response.data.data;
  const term = search?.trim().toLowerCase();

  return {
    data: data.map(toDomain).filter((d) => !term || d.domain.includes(term)),
    total: pagination.total,
    page: pagination.page,
    limit: pagination.limit,
    totalPages: pagination.pages,
  };
}

/**
 * Get a single domain by ID
 */
export async function getDomainById(id: string): Promise<Domain> {
  const response = await api.get(`/domains/${id}`);
  return domainFrom(response.data, 'Failed to fetch domain');
}

/**
 * Add a new domain
 */
export async function addDomain(data: AddDomainData): Promise<Domain> {
  const response = await api.post('/domains', data);
  return domainFrom(response.data, 'Failed to add domain');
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
 * Verify domain DNS records. A failed check is an error response.
 */
export async function verifyDomain(id: string): Promise<{
  verified: boolean;
  records: Domain['dnsRecords'];
  message: string;
}> {
  const response = await api.post(`/domains/${id}/verify`);
  const domain = domainFrom(response.data, 'Failed to verify domain');

  return {
    verified: domain.status !== 'pending',
    records: domain.dnsRecords,
    message: response.data.message ?? '',
  };
}

/**
 * Get domain verification status: a live DNS check of each record
 */
export async function getDomainStatus(id: string): Promise<{
  status: Domain['status'];
  dnsRecords: Domain['dnsRecords'];
  sslStatus?: Domain['sslStatus'];
  message?: string;
}> {
  const response = await api.get<
    ApiResponse<{
      domain: ApiDomain;
      verificationResults: Array<{ verified: boolean; message?: string }>;
    }>
  >(`/domains/${id}/status`);

  if (!response.data.success || !response.data.data) {
    throw new Error(response.data.error?.message || 'Failed to get domain status');
  }

  const { verificationResults } = response.data.data;
  const domain = toDomain(response.data.data.domain);
  const lastChecked = new Date().toISOString();

  return {
    status: domain.status,
    sslStatus: domain.sslStatus,
    // Results come back in the same order as the domain's records
    dnsRecords: domain.dnsRecords.map((record, index) => ({
      ...record,
      verified: record.verified || !!verificationResults[index]?.verified,
      lastChecked,
    })),
  };
}

/**
 * Update domain settings
 */
export async function updateDomain(
  id: string,
  data: UpdateDomainData
): Promise<Domain> {
  const response = await api.put(`/domains/${id}`, data);
  return domainFrom(response.data, 'Failed to update domain');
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
