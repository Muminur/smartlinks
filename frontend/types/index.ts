// User types
export interface User {
  id: string;
  email: string;
  name: string;
  avatar?: string;
  role?: 'user' | 'admin';
  emailVerified?: boolean;
  plan: {
    type: 'free' | 'pro' | 'business' | 'enterprise';
    startDate: string;
    endDate: string | null;
    autoRenew: boolean;
  };
  createdAt: string;
  updatedAt: string;
}

// Link types
export interface Link {
  _id: string;
  slug: string;
  originalUrl: string;
  shortUrl: string;
  /** The custom domain the link was created under; unset for the service's own domain */
  domain?: string;
  customSlug?: string;
  title?: string;
  description?: string;
  favicon?: string;
  clicks: number;
  /** Not sent by the current backend */
  uniqueClicks?: number;
  userId: string;
  isActive: boolean;
  /** Not sent by the current backend */
  isPasswordProtected?: boolean;
  password?: string;
  tags?: string[];
  expiresAt?: string;
  maxClicks?: number;
  qrCode?: string;
  utmParams?: {
    source?: string;
    medium?: string;
    campaign?: string;
    term?: string;
    content?: string;
  };
  metadata?: {
    title?: string;
    description?: string;
    image?: string;
  };
  createdAt: string;
  updatedAt: string;
}

export interface CreateLinkData {
  originalUrl: string;
  /** Hostname of one of the account's verified custom domains; left out for the service's own */
  domain?: string;
  customSlug?: string;
  title?: string;
  description?: string;
  tags?: string[];
  expiresAt?: string;
  maxClicks?: number;
  password?: string;
}

export interface UpdateLinkData {
  title?: string;
  description?: string;
  tags?: string[];
  isActive?: boolean;
  /** null removes the expiry */
  expiresAt?: string | null;
  /** null removes the limit */
  maxClicks?: number | null;
}

export interface LinkFilters {
  search?: string;
  status?: 'all' | 'active' | 'disabled';
  tags?: string[];
  sortBy?: 'createdAt' | 'clicks' | 'title' | 'updatedAt';
  sortOrder?: 'asc' | 'desc';
}

/** Response of the /batch/links/* endpoints (HTTP 200 even when some items fail) */
export interface BatchResult {
  total: number;
  succeeded: number;
  failed: number;
  results: Array<{
    linkId: string;
    success: boolean;
    error?: { code: string; message: string };
  }>;
}

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

// Backend pagination response format (what the API actually returns)
export interface BackendPaginatedResponse<T> {
  data: T[];
  pagination: {
    currentPage: number;
    totalPages: number;
    totalItems: number;
    itemsPerPage: number;
    hasNextPage: boolean;
    hasPreviousPage: boolean;
  };
}

// Analytics types
export interface Analytics {
  totalClicks: number;
  uniqueClicks: number;
  clicksByDate: { date: string; clicks: number }[];
  clicksByCountry: { country: string; clicks: number }[];
  clicksByDevice: { device: string; clicks: number }[];
  clicksByBrowser: { browser: string; clicks: number }[];
  clicksByOS: { os: string; clicks: number }[];
  clicksByReferrer: { referrer: string; clicks: number }[];
}

export interface AnalyticsData {
  _id: string;
  linkId: string;
  timestamp: string;
  ipHash: string;
  country?: string;
  city?: string;
  region?: string;
  device: string;
  os: string;
  browser: string;
  referrer?: string;
  userAgent: string;
}

// API Response types
export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  message?: string;
  error?: {
    code: string;
    message: string;
  };
}

// Auth types
export interface LoginCredentials {
  email: string;
  password: string;
}

export interface RegisterCredentials {
  name: string;
  email: string;
  password: string;
}

export interface AuthResponse {
  user: User;
  token: string;
}
