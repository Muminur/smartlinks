# SmartLinks

A self-hosted URL shortener with click analytics, custom domains, QR codes, team
sharing, webhooks, subscriptions and an admin console. The interface is branded
"ShortLinks".

- **Backend:** Node.js, Express 5, TypeScript, MongoDB (Mongoose 8), optional Redis, Socket.IO
- **Frontend:** Next.js 16 (App Router), React 19, Tailwind CSS 4, TanStack Query, zustand

## Contents

- [Features](#features)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [Scripts](#scripts)
- [Tests](#tests)
- [Project layout](#project-layout)
- [Plans and limits](#plans-and-limits)
- [Behaviour worth knowing](#behaviour-worth-knowing)
- [Security](#security)
- [Known limitations](#known-limitations)
- [More documentation](#more-documentation)

## Features

| Area | What it does |
|---|---|
| Links | Shorten with a random or custom slug, tags, folders, expiry date, click limit, password protection, activate/deactivate, bulk actions, CSV/JSON import and export |
| Redirects | `GET /<slug>` answers with a 301 and records the click; password-protected links show a password form; social-media crawlers get a preview page; unknown links answer 404 and expired, disabled or over-limit links 410, with a readable page for browsers and JSON for programs |
| Analytics | Clicks and unique visitors over time, countries, devices, browsers, referrers, per-link and per-account views, comparison, trending links, CSV/JSON export, live updates over WebSocket |
| Custom domains | Add a domain, verify it by DNS record, check its certificate, serve your own links on it |
| QR codes | PNG or data URL for any link (paid plans) |
| Sharing | Share a link's statistics by token or with another account |
| Webhooks | Signed HTTP callbacks for link events, with retries and a delivery log |
| Accounts | Email and password, Google and GitHub sign-in, email verification, password reset, per-device sessions |
| Billing | Plans, usage and quotas, upgrade/downgrade/cancel, 2Checkout hosted checkout, invoices |
| Support | Users open tickets and reply; admins answer them |
| Admin console | Users, links, payments, tickets, platform analytics, system health, audit log, settings, backups |
| Operations | Health, readiness and liveness probes, metrics, structured logs, graceful shutdown |

## Quick start

You need **Node.js 20.19 or newer** and npm. Everything below was run on Windows;
the scripts contain nothing platform-specific.

### 1. With nothing but Node

The backend can start its own throw-away MongoDB, so no database, Redis or `.env`
file is needed.

```bash
# terminal 1: API on http://localhost:5000
cd backend
npm install
npm run dev:memory

# terminal 2: app on http://localhost:3000
cd frontend
npm install
npm run dev
```

Open http://localhost:3000 and register. The first start downloads a MongoDB
binary (needs internet access once). All data lives in memory and is gone when you
stop the backend.

Email is off in this mode. The link from a verification or password-reset email is
printed in the backend log, marked `DEVELOPMENT ONLY`.

### 2. With your own MongoDB (and optionally Redis)

```bash
cd backend
cp .env.example .env        # Windows cmd: copy .env.example .env
npm install
npm run dev
```

`backend/.env.example` works as it is with a MongoDB on `localhost:27017`. To use
Redis, set `REDIS_ENABLED=true` and check `REDIS_URL`. The frontend needs no
configuration for local use; to change its defaults copy `frontend/.env.example`
to `frontend/.env.local`.

### 3. With Docker

```bash
cp .env.example .env
docker compose up --build         # or: make setup build up
```

This starts MongoDB, Redis, the backend, the frontend and nginx. See
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) before using `docker-compose.prod.yml`.

> The Docker files were corrected against the current code and checked by reading
> and by parsing the compose files. They have **not** been run: no Docker was
> available where this was done. Treat the first `docker compose up` as a test.

### Create the first admin

Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` (and optionally `ADMIN_NAME`) in
`backend/.env`, then:

```bash
cd backend
npm run seed:admin            # after a build: npm run seed:admin:prod
```

It is safe to run again. Remove the password from `.env` afterwards. The admin
console is at `/admin`.

## Configuration

All settings are environment variables. The example files list every variable the
code reads, with comments:

| File | Used by |
|---|---|
| `backend/.env.example` | the backend, when run without Docker |
| `frontend/.env.example` | the frontend, when run without Docker |
| `.env.example` | `docker-compose.yml` and `docker-compose.prod.yml` only |

### Backend

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `MONGODB_URI` | yes | – | MongoDB connection string |
| `JWT_SECRET`, `JWT_REFRESH_SECRET` | yes | – | Signing keys. Production refuses placeholders and anything under 32 characters |
| `JWT_EXPIRES_IN` | no | `15m` | Access-token lifetime (1 minute to 1 hour) |
| `JWT_REFRESH_EXPIRES_IN` | no | `7d` | Refresh-token (session) lifetime |
| `NODE_ENV` | set it in production | `development` | An unset value counts as development |
| `PORT` | no | `5000` | HTTP port |
| `LOG_LEVEL` | no | `info` | `error`, `warn`, `info` or `debug` |
| `FRONTEND_URL` | no | `http://localhost:3000` | Links in emails, OAuth redirects, default CORS origin |
| `CORS_ORIGIN` | no | `FRONTEND_URL` | Comma-separated allowed origins. `*` is ignored |
| `TRUST_PROXY` | no | `1` | Number of reverse proxies in front of the API |
| `COOKIE_SAME_SITE`, `COOKIE_DOMAIN` | no | `strict`, unset | Refresh-cookie attributes |
| `SHORT_DOMAIN` | in production | `localhost:<PORT>` | Host that serves short links: a bare host such as `sho.rt`, without `http://` or a path |
| `REDIS_ENABLED`, `REDIS_URL` | no | off | Cache. The app runs without Redis |
| `MONGODB_POOL_SIZE`, `MONGODB_SERVER_SELECTION_TIMEOUT`, `MONGODB_SOCKET_TIMEOUT`, `MONGODB_DIRECT_CONNECTION` | no | see example file | Connection tuning |
| `IP_HASH_SECRET` | set it in production | a public default | Secret mixed into hashed visitor IPs |
| `METRICS_TOKEN` | no | empty | Bearer token for `GET /api/metrics` in production |
| `QR_CODE_ENABLED`, `QR_CODE_SIZE`, `QR_CODE_MARGIN`, `QR_CODE_ERROR_CORRECTION` | no | off, `300`, `4`, `M` | QR codes |
| `ENABLE_EMAIL`, `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USER`, `EMAIL_PASSWORD`, `EMAIL_FROM` | no | off | SMTP. Set `EMAIL_FROM` to an address on your own domain |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL` | no | empty | Google sign-in. The callback must be on the API host |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_CALLBACK_URL` | no | empty | GitHub sign-in |
| `TWOCHECKOUT_MERCHANT_CODE`, `TWOCHECKOUT_SECRET_KEY`, `TWOCHECKOUT_IPN_SECRET`, `TWOCHECKOUT_BUY_LINK_SECRET`, `TWOCHECKOUT_SANDBOX` | no | empty | Payments. Without them, checkout answers 503 |
| `TWOCHECKOUT_PLAN_<TIER>_<CYCLE>` | no | empty | 2Checkout product code per plan and billing cycle |
| `WEBHOOK_ALLOWED_IPS`, `WEBHOOK_IP_CHECK_ENABLED` | no | empty | Optional IP allow-list for the payment webhook |
| `ALLOW_PRIVATE_WEBHOOK_TARGETS` | no | off | Development only: lets webhooks call private addresses |
| `BACKUP_DIRECTORY`, `BACKUP_MAX_BYTES` | no | `./backups` | Admin backups |
| `SERVER_IP`, `BASE_HOST` | no | –, the `SHORT_DOMAIN` host | The A and CNAME targets shown in the DNS instructions for custom domains |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | only for `seed:admin` | – | First admin |

### Frontend

All optional, all visible to visitors (never put secrets here), all fixed at build
time: restart `npm run dev` or rebuild after changing one.

| Variable | Default |
|---|---|
| `NEXT_PUBLIC_API_URL` | `http://localhost:5000/api` |
| `NEXT_PUBLIC_APP_URL` | `http://localhost:3000` |
| `NEXT_PUBLIC_SHORT_URL_BASE` | `http://localhost:5000` |
| `NEXT_PUBLIC_WS_URL` | the API URL without `/api` |
| `NEXT_PUBLIC_GA_ID` | empty (Google Analytics off) |
| `NEXT_PUBLIC_GOOGLE_ADSENSE_CLIENT` | empty (ads off) |
| `NEXT_PUBLIC_ENABLE_QUERY_DEVTOOLS` | unset (`true` shows the TanStack Query devtools in development) |

## Scripts

### Backend (`cd backend`)

| Command | What it does |
|---|---|
| `npm run dev` | API with hot reload; needs `.env` and a MongoDB |
| `npm run dev:memory` | API with a built-in in-memory MongoDB; needs nothing |
| `npm run build` | Compile to `dist/` |
| `npm start` / `npm run start:prod` | Run the compiled server (`start:prod` sets `NODE_ENV=production`) |
| `npm test` | All tests with coverage |
| `npm run test:unit` / `npm run test:integration` | One group |
| `npm run lint` / `npm run type-check` | Static checks |
| `npm run seed:admin` / `seed:admin:prod` | Create or promote the first admin |
| `npm run maintenance -- <command>` / `maintenance:prod` | Database maintenance, see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) |

### Frontend (`cd frontend`)

| Command | What it does |
|---|---|
| `npm run dev` | Development server on port 3000 |
| `npm run build` | Production build (`output: 'standalone'`) |
| `npm start` | Serve the production build |
| `npm test` | Jest and Testing Library |
| `npm run lint` / `npm run type-check` | Static checks |

`make help` lists shortcuts for the Docker workflow.

## Tests

```bash
cd backend  && npm test      # no database needed: uses an in-memory MongoDB
cd frontend && npm test
```

The backend tests never connect to a real database. To run them against one of
your own, set `TEST_MONGODB_URI`; it must point at a database you can afford to
lose, because the tests empty it.

## Project layout

```
backend/
  src/
    app.ts, server.ts     Express app and process start-up/shutdown
    config/               environment, MongoDB, Redis
    routes/               one file per API area
    controllers/          HTTP handlers
    services/             business logic
    models/               Mongoose schemas
    middleware/           auth, validation, rate limits, errors
    jobs/                 cache warming, link expiry, subscription expiry
    scripts/              seedAdmin, maintenance
    utils/
  scripts/dev-memory.js   zero-setup launcher
  tests/                  unit and integration tests
frontend/
  app/                    pages: landing, auth, dashboard, admin, legal
  components/             UI by area
  hooks/, lib/, stores/, providers/, types/
  __tests__/
docker/                   Dockerfiles and the nginx configuration
docker-compose.yml        local stack
docker-compose.prod.yml   production stack
docs/                     API reference and deployment guide
```

## Plans and limits

Four plans are created at first start if the database has none. Prices and
limits live in `backend/src/services/planSeed.service.ts`.

| Plan | Price / month | Active links | Tracked clicks | Custom domains | QR codes and password protection |
|---|---|---|---|---|---|
| Free | $0 | 50 | 1,000 | – | – |
| Pro | $9 | 1,000 | 50,000 | – | yes |
| Business | $29 | 10,000 | 500,000 | 10 | yes |
| Enterprise | $99 | unlimited | unlimited | unlimited | yes |

Reaching the link limit blocks creating new links; existing links keep
redirecting. The click figure is shown on the usage page but is not enforced.
Each plan also stores an analytics-retention figure, which is not enforced
either: click records are kept for 730 days on every plan.

A paid plan that has run out is set back to Free by a job that runs once a day,
so paid limits can stay in effect for up to a day after the end date. Renewing
subscriptions get seven days of grace.

Payments go through 2Checkout's hosted checkout. Until the `TWOCHECKOUT_*`
variables are set, the billing pages work but starting a checkout answers
`503 GatewayNotConfiguredError`.

## Behaviour worth knowing

These are deliberate choices in the code. Change them if they do not suit you.

- **Sessions are per device.** A refresh token is stored only as a hash, rotates
  on every use and lives in an `httpOnly` cookie. Re-using an old one signs the
  account out everywhere. Changing the password signs out all devices.
- **Access tokens last at most one hour** (15 minutes by default).
- **The link quota counts active links.** Deactivating or deleting a link frees
  its slot.
- **Expired links are kept, not deleted.** They stop redirecting (410) and free
  their quota slot, but the slug cannot be registered again.
- **Deleting a link in the dashboard deactivates it.** It stays listed as inactive.
- **Banning a user also stops their links from redirecting.**
- **A custom domain only serves its owner's links.**
- **Moving a domain to another account is admin-only.**
- **Shared statistics pages show the owner's name only**, never the email address.
- **Slugs are lowercase** and redirects ignore case. Names of the frontend's own
  pages (`login`, `dashboard`, `terms` …) are reserved.
- **Per-link analytics default to the last 30 days** when no dates are given.
  Click records are deleted after 730 days.
- **`/api/metrics` is open outside production.** In production it needs
  `METRICS_TOKEN` as a bearer token or an admin login.
- **`/api/ready` reports MongoDB only.** Redis is shown as `ok`, `unavailable` or
  `disabled` but never makes the service unready.
- **Settings stored in the admin console are saved but not applied** by the
  running server; the page says so.

## Security

- Passwords are hashed with bcrypt; tokens for email verification, password reset
  and OAuth state come from a cryptographic random source.
- Outbound requests made on a user's behalf (webhooks, link previews, domain
  checks) refuse private, loopback and link-local addresses.
- Visitor IP addresses are stored hashed with `IP_HASH_SECRET`. Payment records
  are the exception: they keep the payer's IP address as received.
- Logs never contain passwords, tokens, cookies, email bodies or full destination
  URLs. Each failure is logged once; expected client errors are logged at `info`.
- Rate limits protect sign-in, registration, email requests, link creation,
  redirects and exports. They are kept in memory per process.
- In production set `NODE_ENV=production`, strong `JWT_SECRET` and
  `JWT_REFRESH_SECRET`, `IP_HASH_SECRET`, `SHORT_DOMAIN`, `CORS_ORIGIN`, and serve
  everything over HTTPS: the session cookie is marked `Secure`.

## Known limitations

- Rate limits are per process. Behind several backend instances each one counts
  separately.
- There is no flow for a user to hand a domain to another account; an admin has
  to do it. A hostname can be claimed before it is verified, which blocks others
  from adding it.
- Admin-console settings are stored but have no effect on the running server.
- Refunds need the admin role only; there is no finer permission for them.
- Webhook secrets cannot be rotated; delete and re-create the webhook.
- The account-wide geographic view exists in the API but not in the dashboard.
  Domain export, per-domain traffic sources and meta-tag verification are shown
  as "not available".
- Analytics figures in the dashboard can lag a few minutes behind when Redis
  caching is on.
- The nginx HTTPS server block is a commented template; see the deployment guide.
- The landing page's statistics, testimonials and uptime claims are placeholder
  marketing copy. Replace them with your own before going public.
- The landing page's pricing table and FAQ promise more than the server gives:
  QR codes on the Free plan, a custom domain on Pro, click limits counted per
  link, and API access and several team members on paid plans. The backend does
  not provide these. The copy comes from `PLANS` in `frontend/lib/constants.ts`
  and `components/landing/FAQ.tsx`; the server's limits are in
  `backend/src/services/planSeed.service.ts`.

## More documentation

- [docs/API.md](docs/API.md) – every endpoint, grouped by area
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) – production checklist, Docker, upgrading an existing database, monitoring
