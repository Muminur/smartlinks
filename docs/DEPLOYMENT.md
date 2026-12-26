# Deployment guide

How to run SmartLinks in production, upgrade a database created by an older
version, and keep an eye on it. For local development see the
[README](../README.md).

## Production checklist

Set these before the first start. The backend refuses to start in production
with placeholder or short JWT secrets, or without `SHORT_DOMAIN` (it would create
short links for `localhost`). With `docker-compose.prod.yml` you set `DOMAIN`
instead and the URL settings below follow from it; see "With Docker".

| Setting | Why |
|---|---|
| `NODE_ENV=production` | An unset value counts as development, which prints verification and reset links to the log |
| `JWT_SECRET`, `JWT_REFRESH_SECRET` | Two different random values of at least 32 characters: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `MONGODB_URI` | Your database |
| `SHORT_DOMAIN` | Host that serves short links: a bare host such as `sho.rt`, without `https://` or a path |
| `FRONTEND_URL`, `CORS_ORIGIN` | The public URL of the frontend |
| `IP_HASH_SECRET` | A random value; without it visitor IPs are hashed with a publicly known default |
| `TRUST_PROXY` | Number of reverse proxies in front of the API (default `1`). A wrong value breaks rate limiting and visitor IPs |
| `METRICS_TOKEN` | If something scrapes `/api/metrics` |
| `REDIS_ENABLED=true`, `REDIS_URL` | Optional. Cache, and rate limits shared between backend instances |
| `ENABLE_EMAIL=true` and `EMAIL_*` | Otherwise nobody can verify an address or reset a password. Set `EMAIL_FROM` to an address on your own domain |
| HTTPS | Required: the session cookie is `Secure` and short links are generated with `https://` |

Frontend values (`NEXT_PUBLIC_*`) are compiled into the build. Set them before
`npm run build` or pass them as Docker build arguments; changing them afterwards
has no effect.

## Without Docker

```bash
# backend
cd backend
npm ci
npm run build
npm run start:prod

# frontend
cd frontend
npm ci
npm run build
node .next/standalone/server.js     # after copying .next/static and public next to it,
                                    # as docker/frontend.Dockerfile does; or: npm start
```

Put a reverse proxy with TLS in front. Requests under `/api/`, `/socket.io/` and
short-link paths go to the backend; everything else goes to the frontend.
`docker/nginx/includes/routes.conf` shows the routing rules.

## With Docker

The production stack is `docker-compose.prod.yml`: MongoDB, Redis, the backend,
the frontend, nginx and certbot. nginx starts on plain HTTP and switches to HTTPS
by itself as soon as a certificate exists, so there is no order to get wrong.

> **Not run.** Docker is not installed where this was written. The compose files,
> nginx configuration and helper scripts were checked by parsing them and by
> testing the scripts with stand-ins for `nginx` and `certbot`, but the stack has
> never been started. Try it on a test server first.

### Settings in `.env`

| Variable | Example | Note |
|---|---|---|
| `DOMAIN` | `links.example.com` | Required. Bare host name, without `https://`, port or path. Compiled into the frontend image |
| `LETSENCRYPT_EMAIL` | `admin@example.com` | Required for the certificate |
| `MONGO_USER`, `MONGO_PASSWORD` | | Letters and digits only: compose puts them into connection URLs |
| `REDIS_PASSWORD` | | Letters and digits only |
| `JWT_SECRET`, `JWT_REFRESH_SECRET` | | Two different random values of at least 32 characters |
| `CERT_EXTRA_DOMAINS` | `www.example.com,sho.rt` | Optional. More names on the same certificate |
| `FRONTEND_URL`, `API_URL`, `SHORT_DOMAIN`, `BACKEND_URL` | | Optional. Default to `https://<DOMAIN>`, `https://<DOMAIN>/api`, `<DOMAIN>` and `https://<DOMAIN>`. The first three are also build arguments: rebuild after changing them |
| `CORS_ORIGIN` | | Optional. Defaults to `FRONTEND_URL` |
| `TRUST_PROXY` | `2` behind a CDN | Optional. Default `1` (nginx alone) |

The scripts refuse `example.com`, `localhost` and similar placeholder names.

### First deployment with HTTPS

1. Point the DNS record of the domain, and of every extra certificate name, at the
   server. Open ports 80 and 443.
2. `cp .env.example .env` and fill in the required values. Leave the URL lines
   commented unless you split hosts.
3. Check the settings: `make prod-check`
   (or `bash scripts/validate-docker-setup.sh --prod`).
4. Build and start; nginx comes up on plain HTTP:

   ```bash
   make prod-build prod-up
   curl -i http://<DOMAIN>/health        # expect 200
   ```

5. Rehearse the certificate request against the Let's Encrypt staging server
   (saves nothing, does not count against rate limits): `make ssl-test`
6. Request the certificate; nginx switches to HTTPS:

   ```bash
   make ssl-init
   curl -I http://<DOMAIN>/              # expect 301 to https://
   curl -i https://<DOMAIN>/health       # expect 200
   make ssl-status                       # names and expiry date
   ```

Without `make`, steps 4 to 6 are:

```bash
docker compose -f docker-compose.prod.yml build
docker compose -f docker-compose.prod.yml up -d
docker compose -f docker-compose.prod.yml run --rm certbot test
docker compose -f docker-compose.prod.yml run --rm certbot issue
docker compose -f docker-compose.prod.yml exec -T nginx sh /etc/nginx/app/site.sh reload
```

Good to know:

- Between steps 4 and 6 the site answers on HTTP, but signing in does not work
  yet: the session cookie is `Secure` and the frontend calls `https://<DOMAIN>/api`.
- `make ssl-init` accepts the Let's Encrypt Subscriber Agreement for you.
- **Renewal is automatic.** The certbot service checks twice a day and nginx
  picks up a new certificate within five minutes. Let's Encrypt no longer sends
  expiry warnings by email, so watch the date yourself (`make ssl-status`).
  `make ssl-renew` renews now if due; add `CERTBOT_ARGS=--dry-run` to rehearse.
- To change the domain or certificate names: edit `.env`, then
  `make prod-build prod-up`, `make ssl-test`, `make ssl-init`.
- If TLS ends somewhere else (a load balancer or CDN), never run `ssl-init`;
  nginx stays on HTTP.
- The HTTPS site sends `Strict-Transport-Security` for one year including
  subdomains, so every subdomain of the site's domain must serve HTTPS.
- **Customers' custom domains get no certificate automatically.** Add each name
  to `CERT_EXTRA_DOMAINS` and run `make ssl-init` again, or visitors see a
  certificate warning.
- The stack runs one backend instance. Live updates are held in the memory of
  the process; see "Data and scaling notes" before adding a second one.
- The compose files wait for Redis before starting the backend, although the
  backend itself runs without it.

### Short links and the frontend on one domain

nginx sends a top-level path of 3 to 50 letters, digits, `-` or `_` to the backend
as a short link, unless it is one of the frontend's own pages (`login`,
`dashboard`, `terms` …). When you add a top-level page to the frontend, add its
name to the pattern in `docker/nginx/includes/routes.conf` **and** to
`RESERVED_SLUGS` in `backend/src/utils/slugGenerator.ts`. Serving short links
from a separate domain (`SHORT_DOMAIN`) avoids the overlap altogether.

## First admin

```bash
cd backend
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='a-strong-password' npm run seed:admin:prod
```

Or put the three `ADMIN_*` values in `.env`, run the command, and remove the
password again. Running it twice is safe. If an unverified account with that
email already exists and the password does not match, the script stops rather
than promote an account that may belong to someone else.

## Upgrading a database from an older version

Older versions kept some indexes and counters that the current code no longer
uses. After deploying the new code:

1. **Back up the database** (`mongodump`).
2. Deploy and start the new version.
3. Review, then apply, the index changes:

   ```bash
   cd backend
   npm run maintenance:prod -- sync-indexes            # dry run: prints what would change
   npm run maintenance:prod -- sync-indexes --apply
   ```

   This drops indexes the models no longer declare, including the old index that
   **deleted links when they expired**, and creates the missing ones.
4. Recount each user's link counter, which now means "number of active links":

   ```bash
   npm run maintenance:prod -- recount-links           # dry run
   npm run maintenance:prod -- recount-links --apply
   ```

Both commands change nothing without `--apply` and can be repeated at any time.
Without a build, use `npm run maintenance -- <command>`.

### Coming from the previous release

Three things need a look when the database was created by the release before
this one:

1. **Stored settings are now enforced.** `maintenance_mode` and
   `registration_enabled` used to be saved without effect. If one of them was
   switched in the admin console, it applies from the first start: a stored
   `maintenance_mode: true` makes the API answer 503. The admin console stays
   reachable during maintenance; switch it off there, or call
   `DELETE /api/admin/config/maintenance_mode`.
2. **Run `sync-indexes` again** (step 3 above). It replaces the unique index on
   a domain's hostname with one that covers verified domains only, so that an
   unverified claim no longer blocks the real owner. Until it is applied, a
   second claim on a hostname answers `409 DOMAIN_TAKEN`; everything else works.
3. **Refunds.** Only super admins can refund now. Give another admin the
   permission by adding `payments:refund` to `adminPermissions` on their user
   document.

What else changes, without any action:

- At start the server brings the `features` of the stored plans in line with
  its own table (QR codes on Free, one custom domain on Pro). Names and prices
  you changed are kept. Hand-edited feature values are overwritten; they were
  never enforced.
- The click limit of a plan is enforced. An account that is over it cannot
  create links until the next billing period or an upgrade; its links keep
  redirecting.
- Analytics queries reach back only as far as the plan allows. No click records
  are deleted because of this.
- A paid plan whose access has ended counts as Free at once instead of at the
  next daily job.
- Server-side QR codes are on unless `QR_CODE_ENABLED=false`.
- New payment records store the payer's address hashed. Existing ones are left
  as they are.

What else changes for existing installations:

- **Everyone has to sign in again.** Sessions are now stored per device with
  hashed refresh tokens; older tokens are not accepted.
- Links that the old expiry index already deleted cannot be restored.
- Domains that were marked verified by the older verification code stay verified.
- Cached redirect entries use a new key (`link:slug:v2:<slug>`); old entries
  expire on their own.

## Monitoring

| Endpoint | Use |
|---|---|
| `GET /api/health` | Container or load-balancer health check |
| `GET /api/ready` | Readiness: 503 only when MongoDB does not answer a ping within 2 s. Redis is reported but never fails the probe |
| `GET /api/live` | Liveness |
| `GET /api/metrics` | Aggregate request and business counters. In production: `Authorization: Bearer <METRICS_TOKEN>` or an admin login |
| `GET /api/admin/health` | The same picture in the admin console |

Logs go to the console and, in production, also to `backend/logs/`
(`error.log` and `combined.log`). Each failed request is logged
once: expected client errors (4xx) at `info` without a stack trace, server errors
at `error` with one. Two security events have stable names you can alert on:

- `event=refresh_token_reuse` – an old refresh token was presented again; all
  sessions of that account were ended
- `event=oauth_state_mismatch` – an OAuth callback arrived with a wrong state

Redis is reported once per change of state, not per attempt: `warn` "Redis
connection lost …" or "Redis is not reachable …", and `info` "Redis is back …"
when it returns. A failed cache operation is one `warn` line without key or
value.

Log lines never contain passwords, tokens, cookies, email bodies, raw visitor IPs
or full destination URLs.

## Data and scaling notes

- **Click records** are removed by a TTL index after 730 days. To change that on
  a live database use `collMod` on the `timestamp` index of the analytics
  collection, and change the constant in `backend/src/models/analytics.model.ts`
  to match.
- **Backups** made from the admin console are written to `BACKUP_DIRECTORY`
  (default `./backups`) on the backend's disk, up to `BACKUP_MAX_BYTES`. Keep
  your own off-machine backups as well.
- **Redis** is optional. With it, redirects, link lists and analytics are cached
  (redirect entries up to 24 hours, invalidated when a link changes; analytics
  entries at most 60 seconds). Without it every request reads MongoDB.
- **If Redis goes away** the backend keeps serving from MongoDB and reconnects
  in the background for as long as it runs, with pauses of up to 30 seconds. A
  Redis that is down at start does not hold the start up.
- **Rate limits** are counted in Redis when it is connected, so several backend
  instances share them. Without Redis, or while it is unreachable, each process
  counts by itself, starting from zero.
- **WebSocket connections are held in memory per process.** Run a single backend
  instance, or add a Socket.IO adapter and sticky sessions before running
  several.
- **Admin settings** are read from MongoDB and cached for 10 seconds per
  process. If that read fails, the last values stay in force; a process that
  has never read them uses the defaults (maintenance off, registration open).
- **Background jobs** (cache warming, link expiry, subscription expiry, and in
  production the analytics roll-ups) run inside the backend process and stop on
  shutdown. The server finishes in-flight requests on `SIGTERM` and exits within
  10 seconds.
