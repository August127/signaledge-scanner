# SignalEdge VPS Deployment

This is the practical pre-deploy path for a single VPS behind a HTTPS reverse proxy.

## Minimum VPS Shape

- Ubuntu 22.04/24.04 LTS
- Node.js 22.x
- 2 vCPU, 4 GB RAM for private beta
- 4 vCPU, 8 GB RAM if scanner refresh and many users run on the same box
- PostgreSQL and Redis should be enabled before real users; file persistence is acceptable only for local demo or a very small private test.

## Required Environment

Set these before starting `npm start` in production:

```bash
NODE_ENV=production
HOST=127.0.0.1
PORT=8787
DATA_PROVIDER=hybrid
ALLOW_FIXTURE_DATA=false
COOKIE_SECURE=true

EVIDENCE_PRIVATE_KEY_B64=...
SCANNER_API_TOKEN=...
METRICS_TOKEN=...
SIGNALEDGE_ADMIN_SESSION_SECRET=...
SIGNALEDGE_ADMIN_PASSWORD=...
SIGNALEDGE_ADMIN_TOTP_SECRET=...
SIGNALEDGE_PRO_PASS=...

DATABASE_URL=postgres://...
REDIS_URL=redis://...
```

Use `HOST=127.0.0.1` when Nginx or Caddy terminates TLS on the same VPS. Use `HOST=0.0.0.0` only when the API must bind directly to the VPS network interface.

## Build And Gate

```bash
npm ci
npm test
npm run build
npm run deploy:readiness -- --target single-vps
```

For public/multi-node readiness:

```bash
npm run deploy:readiness -- --target public
```

The public target intentionally fails when PostgreSQL, Redis, audit sinks, or horizontal-scale prerequisites are missing.

## Start And Smoke Test

```bash
npm start
npm run predeploy:check -- --url https://your-domain.com --symbol BTCUSDT --token "$SCANNER_API_TOKEN"
```

Expected result:

- `passed: true`
- `ready: true`
- `authenticated: true`
- scanner total greater than 0
- ML runtime rows greater than 0
- workspace `executionBlocked: false` for a liquid crypto symbol such as `BTCUSDT`

`status: degraded` is acceptable during private beta when the reason is missing monthly history on newer crypto symbols or optional research sidecars. It is not acceptable when `realDataOnly=false`, fixture rows appear, or the scanner total is near zero.

## Reverse Proxy Rules

- Forward `/` and `/api/*` to `http://127.0.0.1:8787`.
- Terminate HTTPS at the proxy.
- Keep `X-Forwarded-Proto` and `X-Forwarded-For`.
- Do not cache `/api/*`.
- Allow immutable caching for `/assets/*`.
- Keep HTML routes uncached so new builds load immediately.

Templates are included for the first VPS rollout:

- `deploy/signaledge.service`: systemd service for `/opt/signaledge`.
- `deploy/signaledge-worker.service`: BullMQ background worker service for Redis-backed scanner prewarm jobs.
- `deploy/nginx-signaledge.conf`: HTTPS reverse proxy template.
- `deploy/postgres-redis.compose.yml`: local-only PostgreSQL + Redis infra bound to `127.0.0.1`.
- `deploy/signaledge.production.env.example`: production env template that clears the public-beta readiness warnings.
- `deploy/nginx-oidc-header-snippet.conf`: identity-aware proxy header mapping template.

Replace `example.com`, install the Nginx file under `/etc/nginx/sites-available/signaledge`, and copy the service file to `/etc/systemd/system/signaledge.service`.

## Public-Beta Wiring

Use this sequence before opening the domain beyond private testing:

```bash
sudo mkdir -p /etc/signaledge /var/lib/signaledge/audit-worm
sudo chown -R signaledge:signaledge /var/lib/signaledge
cp deploy/signaledge.production.env.example /etc/signaledge/signaledge.env
```

Generate real secrets; do not keep placeholder values:

```bash
openssl rand -base64 48  # SCANNER_API_TOKEN
openssl rand -base64 48  # METRICS_TOKEN
openssl rand -base64 48  # SIGNALEDGE_ADMIN_SESSION_SECRET
openssl rand -base64 48  # OIDC_TRUSTED_PROXY_SECRET
npm run generate:evidence-key
```

Start local-only PostgreSQL and Redis:

```bash
cd /opt/signaledge
POSTGRES_PASSWORD="$(openssl rand -base64 36)" REDIS_PASSWORD="$(openssl rand -base64 36)" \
  docker compose -f deploy/postgres-redis.compose.yml up -d
```

Put the same generated passwords into `/etc/signaledge/signaledge.env`:

```bash
DATABASE_URL=postgres://signaledge:<postgres-password>@127.0.0.1:5432/signaledge
REDIS_URL=redis://:<redis-password>@127.0.0.1:6379/0
SECURITY_AUDIT_WORM_DIR=/var/lib/signaledge/audit-worm
OIDC_TRUSTED_PROXY_ENABLED=true
OIDC_TRUSTED_PROXY_SECRET=<same secret used by the trusted proxy>
PUBLIC_UDF_ENABLED=false
```

For Cloudflare Access, Auth0, Keycloak, oauth2-proxy, or Azure Entra in front of Nginx, the gateway must authenticate the user and Nginx must inject:

- `x-signaledge-proxy-secret`
- `x-authenticated-email`
- `x-authenticated-roles`

The base Nginx template strips those headers by default so clients cannot spoof identity. Only include `deploy/nginx-oidc-header-snippet.conf` in locations protected by the identity gateway.

Readiness target for public beta on one VPS:

```bash
npm run deploy:readiness -- --target single-vps
```

Expected:

- `passed: true`
- `score: 100`
- no warnings for `postgresql`, `redis`, `oidc`, or `security_audit_sink`

## Scale Phase

The next scale phase turns on four optional distributed components:

- Distributed rate-limit: `DISTRIBUTED_RATE_LIMIT_ENABLED=true` stores limiter counters in Redis instead of process memory.
- BullMQ background jobs: `BULLMQ_ENABLED=true` and `BACKGROUND_WORKER_MODE=external` enqueue scanner prewarm jobs for `signaledge-worker.service`.
- Shared realtime fanout: `REDIS_FANOUT_ENABLED=true` lets `/api/events` Server-Sent Events work across API replicas.
- Stateless API readiness: `STATELESS_API_ENABLED=true` is allowed only after PostgreSQL, Redis, distributed rate-limit, BullMQ, and Redis fanout are all active.

Install and run both services:

```bash
sudo cp deploy/signaledge.service /etc/systemd/system/signaledge.service
sudo cp deploy/signaledge-worker.service /etc/systemd/system/signaledge-worker.service
sudo systemctl daemon-reload
sudo systemctl enable --now signaledge signaledge-worker
```

For a single VPS, keep one API instance and one worker. For multi-node, run multiple API instances behind the proxy, run at least one worker, and keep all instances pointed at the same `DATABASE_URL`, `REDIS_URL`, `BULLMQ_QUEUE_NAME`, and `REDIS_FANOUT_CHANNEL`.

Cluster readiness target:

```bash
INSTANCE_COUNT=2 DEPLOYMENT_MODE=cluster npm run deploy:readiness -- --target public
```

Expected only after the scale flags are enabled:

- `horizontalReady: true` in `/api/system/status`
- no `horizontal_scale` blocker in deploy readiness
- `/api/events` connected from browser clients
- `X-Redis-Cache` shows `HIT`/`MISS`, not `DISABLED`

## Go/No-Go

Go for private VPS beta when:

- `npm test` passes.
- `npm run build` passes.
- `npm run deploy:readiness -- --target single-vps` passes.
- `npm run predeploy:check -- --url https://domain --token "$SCANNER_API_TOKEN"` passes.
- `/api/system/status` reports `scannerDataIntegrity.realDataOnly=true`, `fixtureRows=0`, `syntheticRows=0`.
- Admin MFA is enabled.

No-go for public launch when:

- PostgreSQL or Redis is missing.
- `COOKIE_SECURE=false` on HTTPS.
- `ALLOW_FIXTURE_DATA=true` or `DATA_PROVIDER=fixture`.
- Metrics are publicly readable.
- Admin can login without MFA.
- Audit sink is not configured.
