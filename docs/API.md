# API reference

Base URL: `http://localhost:5000` in development. Every endpoint below is listed
with its full path. There are 168 API endpoints plus the redirect itself.

## Conventions

**Responses** are JSON:

```json
{ "success": true, "data": { } }
{ "success": false, "error": { "code": "ValidationError", "message": "..." } }
```

`error.code` is the name of the error class (`ValidationError`,
`UnauthorizedError`, `ForbiddenError`, `NotFoundError` …) or a specific code such
as `LINK_LIMIT_REACHED`. Rate-limited requests answer 429 with `RateLimit-*` headers.

**Unlimited** is sent as `-1` wherever a plan limit appears.

**Maintenance mode.** While an admin has switched it on, every `/api` request
answers `503 MAINTENANCE_MODE` with `Retry-After: 120`, except: the health and
metrics endpoints, `/api/settings/public`, `/api/admin/*`, `/api/auth/login`,
`/api/auth/refresh-token`, `/api/auth/logout`, `/api/auth/me`, the OAuth
endpoints, `/api/payments/webhook` and `/api/links/preview/:slug`. Short links
keep redirecting.

**Refusals from plan rules** are 403 with one of these codes:

| Code | When |
|---|---|
| `LINK_LIMIT_REACHED` | Creating a link, or activating one, at the plan's number of active links |
| `CLICK_LIMIT_REACHED` | Creating a link when the tracked clicks of the billing period are used up. Existing links keep working |
| `PASSWORD_PROTECTION_NOT_AVAILABLE` | A link with a password on the Free plan |
| `CUSTOM_DOMAIN_NOT_AVAILABLE` | A link on a custom domain on a plan without custom domains |
| `CUSTOM_DOMAINS_NOT_IN_PLAN` | Adding a domain, or accepting one, on a plan without custom domains |
| `DOMAIN_LIMIT_REACHED` | Adding or accepting a domain at the plan's number of domains |

Bulk import answers 200 and marks each refused row with `QUOTA_EXCEEDED`.

**Authentication.** `POST /api/auth/login` returns a short-lived access token in
the body and sets an `httpOnly` cookie named `refreshToken` (path `/api/auth`).
Send the access token as `Authorization: Bearer <token>`. When it expires, call
`POST /api/auth/refresh-token` with the cookie (`credentials: 'include'` in a
browser) to get a new one. Each device has its own session;
`POST /api/auth/logout` ends the current one.

**Access** is described per group: *public*, *signed in* (any account) or *admin*.

## Redirects

Short links answer differently to people and to programs. A client that prefers
`text/html` (a browser) gets small HTML pages; everything else, including
`Accept: */*` and no `Accept` header, gets JSON.

| Request | Status | Answer |
|---|---|---|
| `GET /<slug>` | 301 | Redirect to the destination; the click is recorded |
| Unknown slug, or a slug that does not belong to the requested host | 404 | Page "Link not found", or JSON `LINK_NOT_FOUND` |
| Expired, deactivated, click limit reached, flagged, or owner banned | 410 | Page "Link unavailable" (same text for every reason), or JSON `LINK_EXPIRED`, `LINK_INACTIVE`, `MAX_CLICKS_REACHED`, `LINK_FLAGGED` |
| Password-protected link, browser | 200 | A password form that posts to the same path |
| Password-protected link, API client | 401 | JSON `PASSWORD_REQUIRED` |
| `POST /<slug>` with form field `password`, or `GET /<slug>?pwd=`, correct | 302 | Redirect, `Cache-Control: no-store`; one click recorded |
| The same with a wrong password | 401 | The form with an error, or JSON `INCORRECT_PASSWORD` |
| More than 10 wrong passwords for one link from one address in 15 minutes | 429 | `Retry-After: 900`; the form with a message, or JSON `TOO_MANY_PASSWORD_ATTEMPTS` |
| A slug that is not valid | 400 | Page, or JSON `INVALID_SLUG` |
| Too many redirects from one address | 429 | `Retry-After`; page, or JSON `RATE_LIMIT_EXCEEDED` |
| The server failed | 500 | Page, or JSON `INTERNAL_ERROR` |
| Crawlers of social networks | 200 | An HTML preview (title, description, image). Never for a protected link's destination |

Slugs are 3 to 50 characters (letters, digits, `-`, `_`), stored in lowercase and
matched without regard to case. Redirects are rate limited per address.

The password form carries the referrer of the first request in a hidden field
`referrer`, so the click is recorded with the page that led to the link. Only an
absolute `http:`, `https:` or `android-app:` URL of at most 2,048 characters is
accepted; anything else is ignored.

| Method | Path | Notes |
|---|---|---|
| GET | `/api/links/preview/<slug>` | Public preview data for a link |
| GET | `/api/redirect/stats` | Admin only |

## Health

Public. `/api/health` is a cheap liveness answer, `/api/ready` pings MongoDB (503 when it is down) and reports Redis as `ok`, `unavailable` or `disabled`, `/api/live` only says the process is running.

| Method | Path |
|---|---|
| GET | `/api/health` |
| GET | `/api/ready` |
| GET | `/api/live` |

## Metrics

`/api/metrics` returns aggregate counters. Outside production it is open; in production it needs `Authorization: Bearer <METRICS_TOKEN>` or an admin login. `/api/metrics/details` is admin-only.

| Method | Path |
|---|---|
| GET | `/api/metrics` |
| GET | `/api/metrics/details` |

## Authentication

Public, except `/me` and `/change-password` (signed in). `refresh-token` and `logout` use the `refreshToken` cookie, not the access token. OAuth callbacks redirect to `<FRONTEND_URL>/auth/callback?status=success` or `?error=<code>`, where the code is `oauth_denied`, `no_code`, `invalid_state`, `email_not_verified`, `account_banned`, `registration_closed` or `oauth_failed`.

While an admin has closed registration, `POST /api/auth/register` answers `403 REGISTRATION_CLOSED` and OAuth sign-in does not create new accounts; existing accounts sign in as usual.

| Method | Path |
|---|---|
| POST | `/api/auth/register` |
| POST | `/api/auth/login` |
| GET | `/api/auth/verify-email/:token` |
| POST | `/api/auth/resend-verification` |
| POST | `/api/auth/forgot-password` |
| POST | `/api/auth/reset-password` |
| POST | `/api/auth/refresh-token` |
| POST | `/api/auth/logout` |
| GET | `/api/auth/me` |
| PUT | `/api/auth/change-password` |
| GET | `/api/auth/google` |
| GET | `/api/auth/google/callback` |
| GET | `/api/auth/github` |
| GET | `/api/auth/github/callback` |
| GET | `/api/auth/oauth/urls` |

## Links

Signed in, except `POST /api/links/public/shorten`, which lets anonymous visitors shorten a URL (strict rate limit, Free rules, no stored QR code).

`POST /api/links/shorten` answers `201` with `data: { link, duplicate: false }`. When the caller already has an active link to the same address and the request asks for nothing that link lacks (the same domain, password, expiry date and click limit, and the same slug, title, description, tags and UTM values where the request names them), no link is created: the answer is `200` with `data: { link, duplicate: true }` and the existing link. Anything else creates a new link. `POST /api/links/public/shorten` always creates one.

`POST /api/links/shorten` takes the optional field `domain`: one of the caller's verified, active custom domains. The link then gets `shortUrl` `https://<domain>/<slug>` and is served only on that host. Another account's domain answers 403, an unknown, unverified or inactive one 400. The domain of a link cannot be changed later.

`GET /api/links/:id/qr` works on every plan; it answers `503 QR_DISABLED` when the operator has set `QR_CODE_ENABLED=false`.

`GET /api/links/:id/analytics` answers `{ data: { analytics }, retention }`; see "Analytics history" below.

| Method | Path |
|---|---|
| POST | `/api/links/public/shorten` |
| GET | `/api/links/check-slug/:slug` |
| POST | `/api/links/shorten` |
| GET | `/api/links` |
| GET | `/api/links/tags` |
| GET | `/api/links/:id` |
| PUT | `/api/links/:id` |
| DELETE | `/api/links/:id` |
| POST | `/api/links/preview` |
| POST | `/api/links/bulk-delete` |
| PATCH | `/api/links/:id/toggle` |
| GET | `/api/links/:id/analytics` |
| GET | `/api/links/:id/qr` |

## Analytics

Signed in. Only the owner of a link can read its analytics (403 otherwise). Date ranges are given as `startDate` and `endDate` (ISO 8601); per-link calls without dates cover the last 30 days. Figures are at most about a minute old.

**Analytics history.** A plan reaches back 30 (Free), 90 (Pro), 365 (Business) or 730 (Enterprise) days. A query never starts earlier; every successful answer says so next to `data`:

```json
{ "success": true, "data": { }, "retention": { "days": 30, "earliestDate": "2026-11-26T00:00:00.000Z", "limited": true } }
```

`limited` is true when the start of the range was moved, and for queries that take no range. `data.dateRange`, where present, is the range that was used. A range that lies wholly before `earliestDate` gives an empty 200. The same JSON is sent in the response header `X-Analytics-Retention`, which is the only place it appears for CSV and JSON downloads.

`GET /api/analytics/user/geographic` covers all of the caller's links: `{ totalClicks, clicksByCountry: [{ country, countryCode, coordinates: { latitude, longitude }, clicks, percentage }], clicksByRegion, clicksByCity, dateRange }`. Clicks without a known place count in `totalClicks` only.

| Method | Path |
|---|---|
| GET | `/api/analytics/link/:linkId` |
| GET | `/api/analytics/link/:linkId/summary` |
| GET | `/api/analytics/link/:linkId/geographic` |
| GET | `/api/analytics/link/:linkId/devices` |
| GET | `/api/analytics/link/:linkId/referrers` |
| GET | `/api/analytics/link/:linkId/timeline` |
| GET | `/api/analytics/user` |
| GET | `/api/analytics/user/timeline` |
| GET | `/api/analytics/user/referrers` |
| GET | `/api/analytics/user/devices` |
| GET | `/api/analytics/user/geographic` |
| GET | `/api/analytics/user/performance` |
| GET | `/api/analytics/user/export/csv` |
| GET | `/api/analytics/user/export/json` |
| GET | `/api/analytics/compare` |
| GET | `/api/analytics/link/:linkId/export/csv` |
| GET | `/api/analytics/link/:linkId/export/json` |
| GET | `/api/analytics/trending` |
| GET | `/api/analytics/link/:linkId/performance` |
| POST | `/api/analytics/custom-report` |
| GET | `/api/analytics/alerts` |

## Batch operations

Signed in. Import accepts CSV or JSON and reports a result per row; export values are neutralised against spreadsheet formula injection.

| Method | Path |
|---|---|
| POST | `/api/batch/links/status` |
| POST | `/api/batch/links/tags` |
| POST | `/api/batch/links/delete` |
| POST | `/api/batch/links/import` |
| GET | `/api/batch/links/export` |

## Folders

Signed in.

| Method | Path |
|---|---|
| POST | `/api/folders` |
| GET | `/api/folders` |
| GET | `/api/folders/:id` |
| PUT | `/api/folders/:id` |
| DELETE | `/api/folders/:id` |
| GET | `/api/folders/:id/links` |
| POST | `/api/folders/:id/links` |

## Sharing

Signed in, except `GET /api/shares/access/:token`, which is how a share link is opened.

| Method | Path |
|---|---|
| POST | `/api/shares` |
| GET | `/api/shares/link/:linkId` |
| GET | `/api/shares/shared-with-me` |
| GET | `/api/shares/access/:token` |
| PUT | `/api/shares/:id` |
| DELETE | `/api/shares/:id` |

## Webhooks

Signed in. The signing secret is returned once, when the webhook is created, and again by `rotate-secret`, which replaces it: the old secret stops working at once. Targets must be public addresses. An account can have as many webhooks as the admin setting `max_webhooks_per_user` allows (default 10); beyond that, creating one answers `400 WEBHOOK_LIMIT_REACHED`.

| Method | Path |
|---|---|
| GET | `/api/webhooks/events` |
| POST | `/api/webhooks` |
| GET | `/api/webhooks` |
| GET | `/api/webhooks/:id` |
| PUT | `/api/webhooks/:id` |
| DELETE | `/api/webhooks/:id` |
| POST | `/api/webhooks/:id/test` |
| POST | `/api/webhooks/:id/rotate-secret` |
| GET | `/api/webhooks/:id/deliveries` |

## Predictions

Signed in.

| Method | Path |
|---|---|
| GET | `/api/predictions/trending` |
| POST | `/api/predictions/batch` |
| GET | `/api/predictions/:linkId` |

## WebSocket status

`/stats` is admin-only, `/health` is public, `/link/:linkId/subscribers` needs the link's owner.

| Method | Path |
|---|---|
| GET | `/api/websocket/stats` |
| GET | `/api/websocket/health` |
| GET | `/api/websocket/link/:linkId/subscribers` |

## Subscriptions

Signed in. `/plans` returns each plan's name and price from the database and its `features` from the table the server enforces. `/usage` returns `links`, `clicks` and `domains`, each as `{ used, limit, percentage }`, for the current billing period.

`/current` describes the plan in force. When a paid plan's access has ended, it reads as Free and names the plan that ended: `endedPlan: { plan, name, endedAt, wasTrial }`. `endedPlan` is `null` otherwise, and again once the daily job has recorded the change on the account.

| Method | Path |
|---|---|
| GET | `/api/subscriptions/plans` |
| GET | `/api/subscriptions/current` |
| GET | `/api/subscriptions/usage` |
| GET | `/api/subscriptions/quota-warnings` |
| GET | `/api/subscriptions/proration` |
| POST | `/api/subscriptions/upgrade` |
| POST | `/api/subscriptions/downgrade` |
| POST | `/api/subscriptions/cancel` |
| POST | `/api/subscriptions/reactivate` |
| PUT | `/api/subscriptions/payment-method` |

## Payments

Signed in, except `POST /api/payments/webhook`, which 2Checkout calls: its signature is verified, and `WEBHOOK_ALLOWED_IPS` can restrict the callers. `/stats` is admin-only. `/:id/refund` needs an admin with the `payments:refund` permission (super admins have it; others get `403`). Without the `TWOCHECKOUT_*` settings, checkout answers `503 GatewayNotConfiguredError`.

| Method | Path |
|---|---|
| POST | `/api/payments/webhook` |
| POST | `/api/payments/checkout` |
| POST | `/api/payments/verify` |
| GET | `/api/payments` |
| GET | `/api/payments/history` |
| GET | `/api/payments/stats` |
| GET | `/api/payments/invoice/:id` |
| GET | `/api/payments/:id` |
| GET | `/api/payments/:id/invoice` |
| POST | `/api/payments/:id/retry` |
| POST | `/api/payments/:id/refund` |

## Admin

Admin role, plus a permission per route (`users:read`, `links:delete`, `backup:restore` …). `GET /api/admin/me` lists the caller's permissions. Every change is written to the audit log.

Each row of `GET /api/admin/users` carries `effectivePlan: { type, isExpired }` next to the stored `plan`; the `planType` filter and the per-plan figures of `/api/admin/stats` go by the plan in force.

`GET /api/admin/users/:id` returns `{ user, stats, plan, usage }`: `plan.type` is the plan in force, `plan.storedType` the one on the record, `plan.isExpired` whether they differ because access ended; `usage` has the same shape as `GET /api/subscriptions/usage`.

**Settings.** The server applies four keys, and refuses others with `400 UNKNOWN_SETTING`:

| Key | Type | Default | Effect |
|---|---|---|---|
| `maintenance_mode` | boolean | `false` | See "Maintenance mode" above |
| `registration_enabled` | boolean | `true` | When false, no new accounts by password or OAuth |
| `announcement` | string, up to 500 characters | empty | Shown by the frontend as a banner |
| `max_webhooks_per_user` | integer, 0 to 100 | `10` | Cap when creating a webhook |

`GET /api/admin/config` lists them with the value in force (`value`), `defaultValue`, `isDefault` and `applied`; rows left by earlier versions appear with `applied: false` and can only be deleted. `PUT /api/admin/config/:key` takes `{ value }` (`400 INVALID_SETTING_VALUE` for a wrong type or range). `DELETE /api/admin/config/:key` puts a setting back to its default. A change applies at once on the instance that handled it and within 10 seconds on others.

| Method | Path |
|---|---|
| GET | `/api/admin/me` |
| GET | `/api/admin/stats` |
| GET | `/api/admin/health` |
| GET | `/api/admin/analytics` |
| GET | `/api/admin/revenue` |
| GET | `/api/admin/payments` |
| GET | `/api/admin/users` |
| POST | `/api/admin/users/bulk-ban` |
| GET | `/api/admin/users/:id` |
| POST | `/api/admin/users/:id/ban` |
| POST | `/api/admin/users/:id/unban` |
| DELETE | `/api/admin/users/:id` |
| GET | `/api/admin/links` |
| POST | `/api/admin/links/:id/flag` |
| POST | `/api/admin/links/:id/unflag` |
| DELETE | `/api/admin/links/:id` |
| GET | `/api/admin/tickets` |
| GET | `/api/admin/tickets/:id` |
| PATCH | `/api/admin/tickets/:id` |
| GET | `/api/admin/audit-logs` |
| GET | `/api/admin/config` |
| PUT | `/api/admin/config/:key` |
| DELETE | `/api/admin/config/:key` |
| GET | `/api/admin/backups` |
| POST | `/api/admin/backups` |
| POST | `/api/admin/backups/:backupId/restore` |
| DELETE | `/api/admin/backups/:backupId` |

## Web Vitals

`POST` is public and rate limited (the frontend reports page-load metrics); `GET` is admin-only.

| Method | Path |
|---|---|
| POST | `/api/vitals` |
| GET | `/api/vitals` |

## Site settings

Public. Returns `{ maintenanceMode, registrationEnabled, announcement }`, so a client can show the announcement, hide sign-up while registration is closed, and explain a 503.

| Method | Path |
|---|---|
| GET | `/api/settings/public` |

## QR codes

Signed in, on every plan. They answer `503 QR_DISABLED` when the operator has set `QR_CODE_ENABLED=false`.

| Method | Path |
|---|---|
| POST | `/api/qr/generate` |
| GET | `/api/qr/links/:id` |

## Custom domains

Signed in, except `GET /api/domains/check/:domain` (public). `POST /api/domains/:id/transfer` is admin-only (`403 ADMIN_TRANSFER_ONLY` otherwise).

**Adding.** `POST /api/domains` takes `{ domain, verificationMethod? }` with the method `dns` (default), `http` or `meta`. Besides the plan refusals it answers `409 DOMAIN_ALREADY_ADDED` when the caller has the hostname already and `409 DOMAIN_TAKEN` when another account has verified it. Several accounts may hold unverified claims on one hostname; the first to verify owns it and the other claims are deleted. `GET /api/domains/check/:domain` reports a hostname as unavailable only once it is verified.

**Verifying.** `POST /api/domains/:id/verify` checks the DNS record, the file `/.well-known/domain-verification.txt`, or the tag given in the domain's `verificationMetaTag`, which must be inside `<head>` of the home page. A failed check is a 400 with the reason.

**Certificate.** `POST /api/domains/:id/ssl/validate` connects to the domain and answers `{ domain, sslEnabled, ssl }`. `ssl.valid` is true only when the certificate is within its dates, lists the hostname and comes from an authority Node trusts; `ssl.checks` gives the three facts (`withinDates`, `matchesHostname`, `trusted`), `ssl.names` the names on the certificate and `ssl.message` what to do when one fails. The stored `sslEnabled` follows the result of each check. `PUT /api/domains/:id` with `sslEnabled: true` runs the same check and answers `400 CERTIFICATE_NOT_VALID` when it fails.

**Analytics.** `GET /api/domains/:id/analytics?startDate&endDate` returns `{ totalClicks, uniqueVisitors, topLinks, clickTrend, referrers, countries }` with `retention` as described under "Analytics history". The two export endpoints send a file of at most 50,000 rows, newest first, without visitor addresses, with the headers `X-Total-Count`, `X-Export-Limit`, `X-Export-Truncated` and `X-Analytics-Retention`.

**Handing a domain to another account.**

| Step | Request | Notes |
|---|---|---|
| Owner offers | `POST /api/domains/:id/transfer-offer` with `{ email }` | The domain must be verified. The answer is the same whether or not the address has an account. Errors: `DOMAIN_NOT_VERIFIED`, `INVALID_EMAIL`, `TRANSFER_TO_SELF`, `409 TRANSFER_ALREADY_PENDING`. The offer lasts 7 days and shows on the domain as `pendingTransfer` |
| Owner withdraws | `DELETE /api/domains/:id/transfer-offer` | `404 TRANSFER_NOT_FOUND` when there is none |
| Recipient lists | `GET /api/domains/transfers/incoming` | `{ emailVerified, transfers: [{ domainId, domain, from, offeredAt, expiresAt, links: { total, active } }] }`. Empty until the recipient's email address is verified |
| Recipient accepts | `POST /api/domains/transfers/:id/accept` | The domain and its links move to the recipient: `{ domain, movedLinks }`. Refused, with the offer left open, when the recipient's plan has no room: `CUSTOM_DOMAINS_NOT_IN_PLAN`, `DOMAIN_LIMIT_REACHED`, `409 LINK_LIMIT_REACHED`. Also `403 EMAIL_NOT_VERIFIED`, `409 DOMAIN_ALREADY_ADDED` |
| Recipient declines | `POST /api/domains/transfers/:id/decline` | |

| Method | Path |
|---|---|
| POST | `/api/domains` |
| GET | `/api/domains` |
| GET | `/api/domains/expiring` |
| GET | `/api/domains/check/:domain` |
| GET | `/api/domains/:id` |
| PUT | `/api/domains/:id` |
| DELETE | `/api/domains/:id` |
| POST | `/api/domains/:id/verify` |
| GET | `/api/domains/:id/status` |
| POST | `/api/domains/:id/ssl/validate` |
| GET | `/api/domains/:id/ssl/info` |
| GET | `/api/domains/:id/ssl/expiration` |
| POST | `/api/domains/:id/transfer` |
| POST | `/api/domains/:id/transfer-offer` |
| DELETE | `/api/domains/:id/transfer-offer` |
| GET | `/api/domains/transfers/incoming` |
| POST | `/api/domains/transfers/:id/accept` |
| POST | `/api/domains/transfers/:id/decline` |
| GET | `/api/domains/:id/analytics` |
| GET | `/api/domains/:id/analytics/export/csv` |
| GET | `/api/domains/:id/analytics/export/json` |
| GET | `/api/domains/:id/expiration` |

## Support tickets

Signed in. Users see only their own tickets; admins answer through `/api/admin/tickets`.

| Method | Path |
|---|---|
| POST | `/api/tickets` |
| GET | `/api/tickets` |
| GET | `/api/tickets/:id` |
| POST | `/api/tickets/:id/responses` |

## WebSocket

Socket.IO on the same origin as the API. Connect with the access token:

```js
import { io } from 'socket.io-client';
const socket = io('http://localhost:5000', { auth: { token: accessToken } });
```

| Direction | Event | Meaning |
|---|---|---|
| client → server | `subscribe:link` / `unsubscribe:link` | Follow one of your own links |
| client → server | `subscribe:user-analytics` | Follow all your links |
| client → server | `ping` | Answered with `pong` |
| server → client | `connected`, `subscribed` | Acknowledgements |
| server → client | `newClick` | A click on a link you follow |
| server → client | `statsUpdate` | Updated totals |
| server → client | `globalClick` | Every click (admins only) |
| server → client | `serverShutdown` | The server is restarting; reconnect |
| server → client | `error` | `{ code }`: `INVALID_LINK_ID`, `LINK_ACCESS_DENIED`, `LINK_ACCESS_REVOKED`, `SUBSCRIPTION_LIMIT`, `CONNECTION_LIMIT`, `TOKEN_EXPIRED`, `SESSION_ENDED`, `INTERNAL_ERROR` |

A socket is closed when its session ends (logout, password change, ban).
