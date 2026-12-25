# Deployment guide

How to run SmartLinks in production, upgrade a database created by an older
version, and keep an eye on it. For local development see the
[README](../README.md).

## Production checklist

Set these before the first start. The backend refuses to start in production
with placeholder or short JWT secrets, or without `SHORT_DOMAIN` (it would create
short links for `localhost`).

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
`docker/nginx/nginx.conf` shows the routing rules.

## With Docker

```bash
cp .env.example .env            # then replace every password, secret and localhost value
docker compose -f docker-compose.prod.yml up -d --build     # or: make prod-build prod-up
```

Notes:

- Use only letters and digits in the MongoDB and Redis passwords; compose puts
  them into connection URLs.
- The compose files, Dockerfiles and nginx configuration were corrected against
  the current code and checked by reading and by parsing them. **They have not
  been run.** Test the stack before relying on it.
- **HTTPS is not set up for you.** The HTTPS server block in
  `docker/nginx/nginx.conf` is a commented template that expects certificates in
  `/etc/nginx/ssl`, while certbot writes to `/etc/letsencrypt`; the domain and
  email in `make ssl-init` are placeholders. Either finish that block or put your
  own TLS proxy or load balancer in front.
- The compose files wait for Redis before starting the backend, although the
  backend itself runs without it.
- The backend's container health check calls `/api/health`.

### Short links and the frontend on one domain

nginx sends a top-level path of 3 to 50 letters, digits, `-` or `_` to the backend
as a short link, unless it is one of the frontend's own pages (`login`,
`dashboard`, `terms` …). When you add a top-level page to the frontend, add its
name to the pattern in `docker/nginx/nginx.conf` **and** to `RESERVED_SLUGS` in
`backend/src/utils/slugGenerator.ts`. Serving short links from a separate domain
(`SHORT_DOMAIN`) avoids the overlap altogether.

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
  (redirect entries up to 24 hours, invalidated when a link changes). Without it
  every request reads MongoDB.
- **Rate limits and WebSocket connections are held in memory per process.** Run a
  single backend instance, or add a shared store and sticky sessions before
  running several.
- **Background jobs** (cache warming, link expiry, subscription expiry) run inside
  the backend process and stop on shutdown. The server finishes in-flight
  requests on `SIGTERM` and exits within 10 seconds.
