import crypto from 'crypto';
import axios, { AxiosRequestConfig } from 'axios';
import { AppError, NotFoundError } from '../utils/errorHandler';

const REQUEST_TIMEOUT_MS = 15000;
const CHECKOUT_URL = 'https://secure.2checkout.com/checkout/buy';
const DEFAULT_API_URL = 'https://api.2checkout.com/rest/6.0';
const CHECKOUT_TTL_MS = 30 * 60 * 1000;

/** Fields that carry a signature and are therefore not part of the signed string */
const SIGNATURE_FIELDS = new Set(['HASH', 'SIGNATURE_SHA2_256', 'SIGNATURE_SHA3_256']);

/** Buy-link parameters that must be covered by the ConvertPlus signature */
const SIGNED_BUY_LINK_PARAMS = [
  'currency',
  'customer-ext-ref',
  'expiration',
  'lock',
  'order-ext-ref',
  'price',
  'prod',
  'qty',
  'return-type',
  'return-url',
];

export type IPNPayload = Record<string, unknown>;

export interface CheckoutUrlParams {
  /** Our own reference; comes back in the IPN as REFNOEXT */
  transactionId: string;
  productCode?: string;
  tier: string;
  billingCycle: string;
  amount: number;
  currency: string;
  customerId: string;
  customerEmail?: string;
  customerName?: string;
  returnUrl: string;
  /** Accepted for completeness: ConvertPlus buy-links have no cancel URL parameter */
  cancelUrl?: string;
}

export interface CheckoutUrlResult {
  url: string;
  token: string;
  expiresAt: Date;
}

export interface OrderDetails {
  gatewayReference: string;
  externalReference?: string;
  status: string;
  amount?: number;
  currency?: string;
  isTestOrder: boolean;
  subscriptionId?: string;
  lineItemReferences: string[];
}

export interface PaymentVerification {
  verified: boolean;
  status: 'completed' | 'pending' | 'failed';
  transactionId?: string;
  gatewayReference?: string;
  subscriptionId?: string;
  amount?: number;
  currency?: string;
  error?: string;
}

export interface RefundParams {
  /** 2Checkout REFNO or our own transaction ID */
  reference: string;
  amount: number;
  isFullRefund: boolean;
  reason: string;
}

export interface CreateOrderParams {
  transactionId: string;
  productCode: string;
  currency: string;
  customerIp: string;
  /** Single-use token produced by 2Pay.js in the browser; never raw card data */
  paymentToken: string;
  billingDetails: {
    firstName: string;
    lastName: string;
    email: string;
    country: string;
    address?: string;
    city?: string;
    postalCode?: string;
    state?: string;
  };
}

/** Raised when an operation needs 2Checkout but no credentials are configured */
export class GatewayNotConfiguredError extends AppError {
  constructor(
    message = 'Online payments are not available: the payment gateway is not configured on this server. Please contact support.'
  ) {
    super(message, 503);
  }
}

/** Raised when 2Checkout is unreachable or rejects a request */
export class GatewayError extends AppError {
  constructor(message = 'The payment gateway could not process the request. Please try again later.') {
    super(message, 502);
  }
}

/** Reads a setting; the `your-...` samples from .env.example count as "not set" */
const readEnv = (key: string): string | undefined => {
  const value = process.env[key]?.trim();
  return value && !/^your-/i.test(value) ? value : undefined;
};

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};

const asString = (value: unknown): string | undefined =>
  (typeof value === 'string' && value !== '') || typeof value === 'number'
    ? String(value)
    : undefined;

const asNumber = (value: unknown): number | undefined => {
  const text = asString(value);
  const parsed = text === undefined ? NaN : Number(text);
  return Number.isFinite(parsed) ? parsed : undefined;
};

/**
 * 2Checkout (Verifone) client
 *
 * Credentials are read from the environment on use, never at import time, so
 * the application boots and runs without a payment gateway.
 */
class TwoCheckoutService {
  isConfigured(): boolean {
    return Boolean(readEnv('TWOCHECKOUT_MERCHANT_CODE') && readEnv('TWOCHECKOUT_SECRET_KEY'));
  }

  isSandbox(): boolean {
    return readEnv('TWOCHECKOUT_SANDBOX')?.toLowerCase() === 'true';
  }

  /**
   * Build a signed, expiring ConvertPlus buy-link.
   * The price is part of the signature, so the customer cannot change it.
   */
  async generateCheckoutUrl(params: CheckoutUrlParams): Promise<CheckoutUrlResult> {
    const { merchantCode, secretKey } = this.getCredentials();
    const productCode =
      params.productCode ||
      readEnv(
        `TWOCHECKOUT_PLAN_${params.tier.toUpperCase()}_${params.billingCycle.toUpperCase()}`
      );

    if (!productCode) {
      throw new GatewayNotConfiguredError(
        `Online payment is not available for the ${params.tier} plan: no 2Checkout product is configured for it.`
      );
    }

    const expiresAt = new Date(Date.now() + CHECKOUT_TTL_MS);
    const query: Record<string, string> = {
      merchant: merchantCode,
      prod: productCode,
      qty: '1',
      price: `${params.currency}:${params.amount.toFixed(2)}`,
      currency: params.currency,
      lock: '1',
      'order-ext-ref': params.transactionId,
      'customer-ext-ref': params.customerId,
      'return-url': params.returnUrl,
      'return-type': 'redirect',
      expiration: String(Math.floor(expiresAt.getTime() / 1000)),
    };

    if (params.customerEmail) query.email = params.customerEmail;
    if (params.customerName) query.name = params.customerName;
    if (this.isSandbox()) query.test = '1';

    const source = SIGNED_BUY_LINK_PARAMS.filter((name) => query[name] !== undefined)
      .map((name) => this.withLength(query[name]))
      .join('');
    query.signature = this.hmac(
      'sha256',
      source,
      readEnv('TWOCHECKOUT_BUY_LINK_SECRET') || secretKey
    );

    return {
      url: `${CHECKOUT_URL}?${new URLSearchParams(query).toString()}`,
      token: params.transactionId,
      expiresAt,
    };
  }

  /**
   * Place an order with a 2Pay.js token
   */
  async createOrder(
    params: CreateOrderParams
  ): Promise<{ success: boolean; transactionId: string; status: string }> {
    const billing = params.billingDetails;
    const response = asRecord(
      await this.request({
        method: 'POST',
        url: '/orders/',
        data: {
          Currency: params.currency,
          Country: billing.country,
          Language: 'en',
          CustomerIP: params.customerIp,
          ExternalReference: params.transactionId,
          Items: [{ Code: params.productCode, Quantity: '1' }],
          BillingDetails: {
            FirstName: billing.firstName,
            LastName: billing.lastName,
            Email: billing.email,
            CountryCode: billing.country,
            Address1: billing.address,
            City: billing.city,
            Zip: billing.postalCode,
            State: billing.state,
          },
          PaymentDetails: {
            Type: this.isSandbox() ? 'TEST' : 'EES_TOKEN_PAYMENT',
            Currency: params.currency,
            CustomerIP: params.customerIp,
            PaymentMethod: { EesToken: params.paymentToken },
          },
        },
      })
    );

    const reference = asString(response.RefNo);
    if (!reference) {
      throw new GatewayError('The payment gateway did not accept the order.');
    }

    return { success: true, transactionId: reference, status: asString(response.Status) || '' };
  }

  /**
   * Look an order up by 2Checkout REFNO or by our own transaction ID
   */
  async getOrderDetails(reference: string): Promise<OrderDetails> {
    // REFNO is numeric; our transaction IDs never are
    if (/^\d+$/.test(reference)) {
      return this.toOrderDetails(
        await this.request({ method: 'GET', url: `/orders/${reference}/` })
      );
    }

    // Without StartDate the API only searches the last 7 days
    const startDate = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const response = asRecord(
      await this.request({
        method: 'GET',
        url: '/orders/',
        params: {
          ExternalRefNo: reference,
          StartDate: startDate,
          IncludeTestOrders: this.isSandbox() ? 'YES' : 'NO',
          Limit: 10,
        },
      })
    );
    const orders = (Array.isArray(response.Items) ? response.Items : []).map((order) =>
      this.toOrderDetails(order)
    );
    const matches = orders.filter((order) => order.externalReference === reference);
    const match = matches.find((order) => order.status === 'COMPLETE') || matches[0];

    if (!match) {
      throw new NotFoundError('Order not found at the payment gateway');
    }
    return match;
  }

  /**
   * Ask the gateway for the authoritative state of a payment
   */
  async verifyPayment(reference: string): Promise<PaymentVerification> {
    let order: OrderDetails;
    try {
      order = await this.getOrderDetails(reference);
    } catch (error) {
      if (error instanceof NotFoundError) {
        // The customer may not have finished the checkout yet
        return { verified: false, status: 'pending', error: 'Order not found' };
      }
      throw error;
    }

    const base = {
      transactionId: reference,
      gatewayReference: order.gatewayReference,
      subscriptionId: order.subscriptionId,
      amount: order.amount,
      currency: order.currency,
    };

    if (order.isTestOrder && !this.isSandbox()) {
      return { ...base, verified: false, status: 'failed', error: 'Test order rejected' };
    }
    if (order.status === 'COMPLETE') {
      return { ...base, verified: true, status: 'completed' };
    }
    if (['CANCELED', 'INVALID', 'REVERSED', 'REFUND'].includes(order.status)) {
      return {
        ...base,
        verified: false,
        status: 'failed',
        error: `Order status: ${order.status}`,
      };
    }
    return { ...base, verified: false, status: 'pending' };
  }

  /**
   * Issue a full or partial refund
   */
  async processRefund(params: RefundParams): Promise<{ success: boolean; refundId?: string }> {
    const order = await this.getOrderDetails(params.reference);
    const items: { LineItemReference: string; Quantity: number; Amount: number }[] = [];

    // An empty item list means "refund everything"
    if (!params.isFullRefund) {
      if (order.lineItemReferences.length !== 1) {
        throw new GatewayError(
          'This order cannot be partially refunded from here. Please use the 2Checkout control panel.'
        );
      }
      items.push({
        LineItemReference: order.lineItemReferences[0],
        Quantity: 1,
        Amount: params.amount,
      });
    }

    const response = await this.request({
      method: 'POST',
      url: `/orders/${encodeURIComponent(order.gatewayReference)}/refund/`,
      data: {
        amount: params.amount,
        items,
        comment: params.reason,
        // Must be a reason label known to the account; "Other" is a platform default
        reason: 'Other',
        returnExtendedResponse: true,
      },
    });

    const refund = asRecord(response);
    const rejected = ['REJECTED', 'CANCELLED'].includes(asString(refund.Status) || '');
    return {
      success: response === true || (Boolean(refund.RefundId) && !rejected),
      refundId: asString(refund.RefundId),
    };
  }

  /**
   * Turn automatic renewal of a gateway subscription on or off
   */
  async setRecurringBilling(subscriptionReference: string, enabled: boolean): Promise<void> {
    await this.request({
      method: enabled ? 'POST' : 'DELETE',
      url: `/subscriptions/${encodeURIComponent(subscriptionReference)}/renewal/`,
    });
  }

  /**
   * Verify the signature of an IPN.
   * Returns false for a bad signature; throws only when no secret is configured.
   */
  validateIPNSignature(payload: IPNPayload): boolean {
    const secret = this.getIPNSecret();

    // Strongest algorithm first. HASH (HMAC-MD5) is retired by 2Checkout and not accepted.
    const candidates: [string, string][] = [
      ['SIGNATURE_SHA3_256', 'sha3-256'],
      ['SIGNATURE_SHA2_256', 'sha256'],
    ];
    const match = candidates.find(([field]) => asString(payload[field]));
    if (!match) {
      return false;
    }

    const [field, algorithm] = match;
    const source = Object.entries(payload)
      .filter(([name]) => !SIGNATURE_FIELDS.has(name))
      .map(([, value]) => this.serializeIPNValue(value))
      .join('');

    const expected = Buffer.from(this.hmac(algorithm, source, secret), 'utf8');
    const received = Buffer.from(String(payload[field]).toLowerCase(), 'utf8');
    return expected.length === received.length && crypto.timingSafeEqual(expected, received);
  }

  /**
   * Build the read receipt 2Checkout expects in the response body.
   * Without it the notification is considered undelivered and is sent again.
   */
  generateIPNResponse(payload: IPNPayload, now: Date = new Date()): string {
    const date = now.toISOString().replace(/\D/g, '').slice(0, 14);
    const first = (value: unknown): string =>
      asString(Array.isArray(value) ? value[0] : value) || '';

    const source = [
      first(payload.IPN_PID),
      first(payload.IPN_PNAME),
      first(payload.IPN_DATE),
      date,
    ]
      .map((value) => this.withLength(value))
      .join('');

    return `<sig algo="sha256" date="${date}">${this.hmac('sha256', source, this.getIPNSecret())}</sig>`;
  }

  private getCredentials(): { merchantCode: string; secretKey: string } {
    const merchantCode = readEnv('TWOCHECKOUT_MERCHANT_CODE');
    const secretKey = readEnv('TWOCHECKOUT_SECRET_KEY');
    if (!merchantCode || !secretKey) {
      throw new GatewayNotConfiguredError();
    }
    return { merchantCode, secretKey };
  }

  private getIPNSecret(): string {
    const secret = readEnv('TWOCHECKOUT_IPN_SECRET') || readEnv('TWOCHECKOUT_SECRET_KEY');
    if (!secret) {
      throw new GatewayNotConfiguredError();
    }
    return secret;
  }

  private hmac(algorithm: string, source: string, secret: string): string {
    return crypto.createHmac(algorithm, secret).update(source, 'utf8').digest('hex');
  }

  /** Prefix a value with its length in bytes; empty values become "0" */
  private withLength(value: string): string {
    return `${Buffer.byteLength(value, 'utf8')}${value}`;
  }

  private serializeIPNValue(value: unknown): string {
    if (value !== null && typeof value === 'object') {
      return Object.values(value)
        .map((item) => this.serializeIPNValue(item))
        .join('');
    }
    return this.withLength(value === null || value === undefined ? '' : String(value));
  }

  private toOrderDetails(raw: unknown): OrderDetails {
    const order = asRecord(raw);
    const gatewayReference = asString(order.RefNo);
    if (!gatewayReference) {
      throw new GatewayError('The payment gateway returned an unexpected response.');
    }

    const items = (Array.isArray(order.Items) ? order.Items : []).map(asRecord);
    const subscriptions = items.flatMap((item) => {
      const list = asRecord(item.ProductDetails).Subscriptions;
      return Array.isArray(list) ? list.map(asRecord) : [];
    });

    return {
      gatewayReference,
      externalReference: asString(order.ExternalReference),
      status: (asString(order.Status) || '').toUpperCase(),
      amount: asNumber(order.GrossPrice),
      currency: asString(order.Currency)?.toUpperCase(),
      isTestOrder: order.TestOrder === true || order.TestOrder === 1 || order.TestOrder === '1',
      subscriptionId: subscriptions
        .map((subscription) => asString(subscription.SubscriptionReference))
        .find(Boolean),
      lineItemReferences: items
        .map((item) => asString(item.LineItemReference))
        .filter((reference): reference is string => Boolean(reference)),
    };
  }

  private async request(options: AxiosRequestConfig): Promise<unknown> {
    const { merchantCode, secretKey } = this.getCredentials();
    const baseURL = (readEnv('TWOCHECKOUT_API_URL') || DEFAULT_API_URL).replace(/\/+$/, '');
    if (!baseURL.startsWith('https://')) {
      throw new GatewayNotConfiguredError('TWOCHECKOUT_API_URL must be an https:// URL.');
    }

    const date = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const hash = this.hmac(
      'sha256',
      this.withLength(merchantCode) + this.withLength(date),
      secretKey
    );

    try {
      const response = await axios.request<unknown>({
        ...options,
        baseURL,
        timeout: REQUEST_TIMEOUT_MS,
        maxRedirects: 0,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Avangate-Authentication': `code="${merchantCode}" date="${date}" hash="${hash}" algo="sha256"`,
        },
      });
      return response.data;
    } catch (error) {
      // The axios error itself carries the authentication header and must not get out
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      const code = axios.isAxiosError(error) ? error.code : undefined;
      const gatewayCode = axios.isAxiosError(error)
        ? asString(asRecord(error.response?.data).error_code)
        : undefined;
      const failure =
        status === 404
          ? new NotFoundError('Order not found at the payment gateway')
          : new GatewayError();
      failure.cause = new Error(
        `2Checkout request failed: ${options.method} ${options.url} status=${status ?? 'none'} code=${gatewayCode ?? code ?? 'unknown'}`
      );
      throw failure;
    }
  }
}

export const twoCheckoutService = new TwoCheckoutService();
