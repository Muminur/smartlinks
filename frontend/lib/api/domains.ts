import api from '../axios';
import { downloadFile, type DownloadResult } from '../download';
import type { ApiResponse, PaginatedResponse } from '@/types';

/** The owner's offer to hand a domain to whoever holds an email address */
export interface TransferOffer {
  toEmail: string;
  offeredAt: string;
  expiresAt: string;
}

/**
 * Domain types
 */
export interface Domain {
  _id: string;
  userId: string;
  domain: string;
  /** Derived from isVerified and isActive: the backend stores no status field */
  status: 'pending' | 'verified' | 'inactive';
  /** `email` only on domains added before the API stopped accepting that method */
  verificationMethod: 'dns' | 'http' | 'meta' | 'email';
  verificationToken: string;
  /** The tag for verification by meta tag, as it goes into the page */
  verificationMetaTag: string;
  /** Set while an offer is open; an offer that has run out reads as none */
  pendingTransfer: TransferOffer | null;
  dnsRecords: {
    type: 'A' | 'CNAME' | 'TXT';
    name: string;
    value: string;
    verified: boolean;
    lastChecked?: string;
  }[];
  /**
   * What is on record from the last certificate check; nothing looks at the
   * certificate in between. `valid`: that check found a certificate that is
   * valid for the domain. `stale`: it did, but the certificate it found has run
   * out since, so only a new check can tell. `expired`: the certificate on
   * record has run out and no check has found a valid one since. Absent: no
   * check has found a valid certificate.
   */
  sslStatus?: 'valid' | 'stale' | 'expired';
  /** On exactly when the last check found a certificate that is valid for the domain */
  sslEnabled?: boolean;
  /** When the certificate on record runs out */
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
  verificationMethod: 'dns' | 'http' | 'meta';
}

/** The three things that make a certificate one that browsers accept for a hostname */
export interface CertificateChecks {
  /** Today lies within the dates of the certificate */
  withinDates: boolean;
  /** The certificate lists the hostname, wildcards included */
  matchesHostname: boolean;
  /** The certificate leads to a certificate authority in the server's root store */
  trusted: boolean;
}

/** What the server found when it connected to a domain over HTTPS */
export interface CertificateCheck {
  /** All three checks hold */
  valid: boolean;
  /** Which of the three hold; absent when no certificate could be read */
  checks?: CertificateChecks;
  issuer?: string;
  /** The common name of the certificate */
  subject?: string;
  /** The hostnames the certificate is for */
  names?: string[];
  validFrom?: string;
  expiresAt?: string;
  expired?: boolean;
  selfSigned?: boolean;
  /** For the owner of the domain: one sentence for each check that does not hold */
  message?: string;
  /** Set when no certificate could be read */
  error?: string;
  /** What the domain has on record after this check: on exactly when `valid` */
  sslEnabled: boolean;
}

/** A transfer offer as the account it was made to sees it */
export interface IncomingTransfer {
  domainId: string;
  domain: string;
  from: { name: string; email: string };
  offeredAt: string;
  expiresAt: string;
  /** The owner's links on the hostname, which move along with it */
  links: { total: number; active: number };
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
  const ranOut = expiresAt !== undefined && new Date(expiresAt) < new Date();
  const whenOn = ranOut ? 'stale' : 'valid';
  const whenOff = ranOut ? 'expired' : undefined;
  return {
    ...raw,
    status: !raw.isVerified ? 'pending' : raw.isActive ? 'verified' : 'inactive',
    sslStatus: raw.sslEnabled ? whenOn : whenOff,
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
 * Connects to the domain over HTTPS and reports whether the certificate that
 * answers is valid for it. The server records the outcome, which is what the
 * domain list shows afterwards: a check that fails clears an earlier success.
 */
export async function checkCertificate(id: string): Promise<CertificateCheck> {
  const response = await api.post<
    ApiResponse<{ domain: string; sslEnabled: boolean; ssl: Omit<CertificateCheck, 'sslEnabled'> }>
  >(`/domains/${id}/ssl/validate`);
  if (!response.data.success || !response.data.data) {
    throw new Error(response.data.error?.message || 'Failed to check the certificate');
  }
  const { ssl, sslEnabled } = response.data.data;
  return { ...ssl, sslEnabled };
}

/**
 * Offers a verified domain to the account with an email address. The answer is
 * the same whether or not that address has an account.
 * @returns The domain with its open offer, and the server's confirmation
 */
export async function offerTransfer(
  id: string,
  email: string
): Promise<{ domain: Domain; message: string }> {
  const response = await api.post(`/domains/${id}/transfer-offer`, { email });
  return {
    domain: domainFrom(response.data, 'Failed to offer the domain'),
    message: response.data.message ?? '',
  };
}

/** Withdraws the owner's transfer offer */
export async function cancelTransferOffer(id: string): Promise<Domain> {
  const response = await api.delete(`/domains/${id}/transfer-offer`);
  return domainFrom(response.data, 'Failed to cancel the transfer offer');
}

/**
 * The open offers made to the caller's email address. An account whose address
 * is not verified is shown none.
 */
export async function getIncomingTransfers(): Promise<{
  emailVerified: boolean;
  transfers: IncomingTransfer[];
}> {
  const response = await api.get<
    ApiResponse<{ emailVerified: boolean; transfers: IncomingTransfer[] }>
  >('/domains/transfers/incoming');
  if (!response.data.success || !response.data.data) {
    throw new Error(response.data.error?.message || 'Failed to fetch transfer offers');
  }
  return response.data.data;
}

/** Accepts an offer: the domain and the links on it become the caller's */
export async function acceptTransfer(
  domainId: string
): Promise<{ domain: Domain; movedLinks: number }> {
  const response = await api.post<ApiResponse<{ domain: ApiDomain; movedLinks: number }>>(
    `/domains/transfers/${domainId}/accept`
  );
  if (!response.data.success || !response.data.data) {
    throw new Error(response.data.error?.message || 'Failed to accept the transfer');
  }
  const { domain, movedLinks } = response.data.data;
  return { domain: toDomain(domain), movedLinks };
}

/** Turns an offer down; the domain stays with its owner */
export async function declineTransfer(domainId: string): Promise<void> {
  const response = await api.post<ApiResponse<void>>(`/domains/transfers/${domainId}/decline`);
  if (!response.data.success) {
    throw new Error(response.data.error?.message || 'Failed to decline the transfer');
  }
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
  /** One entry per UTC day with clicks */
  clickTrend: Array<{
    /** YYYY-MM-DD */
    date: string;
    count: number;
  }>;
  /** The ten hostnames most visitors came from; "Direct" stands for none */
  referrers: Array<{
    source: string;
    count: number;
  }>;
  /** The ten most frequent countries; "Unknown" stands for none */
  countries: Array<{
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

/** The clicks on a domain's links as a CSV or JSON file, at most 50,000 of them */
export function exportDomainAnalytics(
  id: string,
  format: 'csv' | 'json',
  range: { start: Date; end: Date }
): Promise<DownloadResult> {
  return downloadFile(
    `/domains/${id}/analytics/export/${format}`,
    { startDate: range.start.toISOString(), endDate: range.end.toISOString() },
    `analytics-domain.${format}`
  );
}
