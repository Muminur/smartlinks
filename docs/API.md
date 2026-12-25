# API reference

Base URL: `http://localhost:5000` in development. Every endpoint below is listed
with its full path. There are 156 API endpoints plus the redirect itself.

## Conventions

**Responses** are JSON:

```json
{ "success": true, "data": { } }
{ "success": false, "error": { "code": "ValidationError", "message": "..." } }
```

`error.code` is the name of the error class (`ValidationError`,
`UnauthorizedError`, `ForbiddenError`, `NotFoundError` …) or a specific code such
as `QR_NOT_AVAILABLE`. Rate-limited requests answer 429 with `RateLimit-*` headers.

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
| Crawlers of social networks | 200 | An HTML preview (title, description, image). Never for a protected link's destination |

Slugs are 3 to 50 characters (letters, digits, `-`, `_`), stored in lowercase and
matched without regard to case. Redirects are rate limited per address.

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

Public, except `/me` and `/change-password` (signed in). `refresh-token` and `logout` use the `refreshToken` cookie, not the access token. OAuth callbacks redirect to `<FRONTEND_URL>/auth/callback?status=success` or `?error=<code>`.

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

Signed in, except `POST /api/links/public/shorten`, which lets anonymous visitors shorten a URL (strict rate limit). `GET /api/links/:id/qr` needs a plan with QR codes.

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

Signed in. Only the owner of a link can read its analytics (403 otherwise). Date ranges are given as `startDate` and `endDate` (ISO 8601); per-link calls without dates cover the last 30 days.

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

Signed in. The signing secret is returned once, when the webhook is created. Targets must be public addresses.

| Method | Path |
|---|---|
| GET | `/api/webhooks/events` |
| POST | `/api/webhooks` |
| GET | `/api/webhooks` |
| GET | `/api/webhooks/:id` |
| PUT | `/api/webhooks/:id` |
| DELETE | `/api/webhooks/:id` |
| POST | `/api/webhooks/:id/test` |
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

Signed in.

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

Signed in, except `POST /api/payments/webhook`, which 2Checkout calls: its signature is verified, and `WEBHOOK_ALLOWED_IPS` can restrict the callers. `/stats` and `/:id/refund` are admin-only. Without the `TWOCHECKOUT_*` settings, checkout answers `503 GatewayNotConfiguredError`.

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

Admin role, plus a permission per route (`users:read`, `links:delete`, `backup:restore` …). Every change is written to the audit log.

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

## QR codes

Signed in, on a plan with QR codes, and only when `QR_CODE_ENABLED=true`.

| Method | Path |
|---|---|
| POST | `/api/qr/generate` |
| GET | `/api/qr/links/:id` |

## Custom domains

Signed in, except `GET /api/domains/check/:domain` (public). `POST /api/domains/:id/transfer` is admin-only.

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
| GET | `/api/domains/:id/analytics` |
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
