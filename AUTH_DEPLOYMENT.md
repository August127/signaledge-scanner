# SignalEdge Auth & Deployment

Muc tieu giai doan nay: van hanh on dinh duoi 5000 user bang mot backend Node/Express, PostgreSQL, Redis va Cloudflare phia truoc. Chua can microservices cho den khi tai thuc te vuot nang luc single backend.

## Production Stack

- Edge: Cloudflare WAF, bot protection, rate limit theo IP va route.
- App: Node/Express single backend, build React/Vite vao `dist`.
- Database: PostgreSQL luu state ben vung: user/subscription access codes, scanner config, audit, alerts, journal va Telegram signal tracking.
- Cache: Redis luu cache ngan han cho quotes/scanner de giam tai API va provider.
- Auth hien tai: access pass theo tier tao HTTP-only user session cookie; backend kiem tra entitlement tren cac API scanner/alerts/journal. Admin beta cung dung HTTP-only cookie rieng. Buoc tiep theo la OIDC/MFA + RBAC day du.
- Admin hardening da bat dau: `/api/admin/login` tao HTTP-only session cookie va CSRF token cho cac mutation admin. Frontend khong can luu bearer admin token trong `localStorage`.
- Admin: trang `/admin` rieng, quan ly user, cap ma truy cap va tinh chinh scanner config.

## Access Model

| Tier | Quyen chinh | Dieu kien |
| --- | --- | --- |
| Free Signal | Chart co ban, bang ma VN co ban, xem thong tin goi | Dang ky cong dong |
| Signal Pro | VN + Crypto scanner, score, A+/A signal, Crystal HA, Telegram alert, journal, risk tools | Ma truy cap/broker-code do admin cap |
| Admin | Toan quyen Pro + quan tri subscription, cap user, chinh scanner config | Owner account |

## Current Persistence

Khi co `DATABASE_URL`, app dung bang PostgreSQL:

```sql
create table if not exists signaledge_state (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
```

State keys hien tai:

- `scanner-config`
- `admin-users`
- `telegram-signals`
- `operations`

Khi khong co `DATABASE_URL`, app fallback ve `.data/*.json` de dev local khong bi vo.

## Redis Runtime Cache

Khi co `REDIS_URL`, app cache ngan han:

- `/api/quotes`: TTL 2 giay.
- `/api/scanner`: TTL 2 giay.

Header `X-Redis-Cache` se cho biet `HIT`, `MISS` hoac `DISABLED`.

## Environment

Production bat buoc dat qua dashboard host/GitHub secrets, khong commit vao repo:

```env
NODE_ENV=production
HOST=0.0.0.0
PORT=8787
DATABASE_URL=postgres://...
PGSSLMODE=require
REDIS_URL=redis://...
REDIS_KEY_PREFIX=signaledge:
SCANNER_API_TOKEN=...
METRICS_TOKEN=...
EVIDENCE_PRIVATE_KEY_B64=...
JWT_COOKIE_SECRET=...
SIGNALEDGE_ADMIN_SESSION_SECRET=...
USER_SESSION_COOKIE_NAME=signaledge_session
USER_CSRF_COOKIE_NAME=signaledge_csrf
USER_SESSION_TTL_SECONDS=900
SECURITY_AUDIT_MAX_EVENTS=5000
SECURITY_AUDIT_WORM_DIR=/mnt/signaledge-audit-worm
SECURITY_AUDIT_SIEM_URL=https://siem.example.com/audit/signaledge
SECURITY_AUDIT_SIEM_TOKEN=...
SECURITY_AUDIT_SIEM_TIMEOUT_MS=1500
ADMIN_SESSION_COOKIE_NAME=signaledge_admin_session
ADMIN_CSRF_COOKIE_NAME=signaledge_admin_csrf
ADMIN_SESSION_TTL_SECONDS=900
SESSION_BINDING_REQUIRED=true
SESSION_BIND_IP=true
OIDC_TRUSTED_PROXY_ENABLED=true
OIDC_TRUSTED_PROXY_SECRET=...
OIDC_EMAIL_HEADER=x-authenticated-email
OIDC_ROLES_HEADER=x-authenticated-roles
OIDC_ADMIN_ROLE=signaledge-admin
OIDC_PRO_ROLE=signaledge-pro
SIGNALEDGE_ADMIN_USERNAME=admin
SIGNALEDGE_ADMIN_PASSWORD=...
SIGNALEDGE_ADMIN_TOTP_SECRET=...
SIGNALEDGE_ADMIN_RECOVERY_CODES=...
SIGNALEDGE_ADMIN_PASS=...
SIGNALEDGE_PRO_PASS=...
TELEGRAM_BOT_TOKEN=...
TELEGRAM_CHAT_ID=...
ALLOW_FIXTURE_DATA=false
COOKIE_SECURE=true
DEPLOYMENT_MODE=single-node
INSTANCE_COUNT=1
```

Tao key ky evidence dung chuan Ed25519:

```bash
npm run generate:evidence-key
```

Copy dung dong `EVIDENCE_PRIVATE_KEY_B64=...` vao Render. Khong dung RSA key va khong de gia tri placeholder `...`.

## Build And Start

```bash
npm ci
npm test
npm run build
npm start
```

Render/Railway/Fly setting:

- Root directory: `scanner-cockpit`
- Build command: `npm ci && npm test && npm run build`
- Start command: `npm start`
- Health check: `/api/health/ready`

## GitHub Flow

- `main`: production.
- `staging`: staging/pre-production.
- `codex/*`: fix/feature branch.
- Pull request phai pass CI: `npm test` va `npm run build`.
- Secrets chi nam trong GitHub Actions secrets hoac dashboard cua host.

## Operational Guardrails

- Khong commit `.env`, `.data`, token Telegram, DB URL, Redis URL.
- `ALLOW_FIXTURE_DATA=false` trong production.
- Production bat buoc co `SCANNER_API_TOKEN`, `METRICS_TOKEN`, `EVIDENCE_PRIVATE_KEY_B64` va `SIGNALEDGE_ADMIN_SESSION_SECRET`; `/api/metrics` chi nen mo trong private monitoring network.
- Admin session dung HTTP-only cookie, TTL production nen de 900 giay; neu dat `SIGNALEDGE_ADMIN_TOTP_SECRET`, `/api/admin/login` bat buoc co ma TOTP 6 so hoac recovery code trong `SIGNALEDGE_ADMIN_RECOVERY_CODES`.
- `SESSION_BINDING_REQUIRED=true` va `SESSION_BIND_IP=true` giup session gan voi user-agent/IP hash. Neu user di qua mobile network thay IP lien tuc, co the tam thoi dat `SESSION_BIND_IP=false` va giu gateway MFA/IP reputation.
- Khi deploy HTTPS that, giu `COOKIE_SECURE=true` va nen dat them MFA/IP allowlist o gateway cho `/admin`.
- User session dung HTTP-only cookie va signed entitlement payload; cac mutation user can `X-CSRF-Token`.
- Neu dat app sau Cloudflare Access/Auth0/Keycloak/Azure Entra, co the bat `OIDC_TRUSTED_PROXY_ENABLED=true`. Gateway phai inject `x-authenticated-email`, role header va `x-signaledge-proxy-secret`; app chi tin header khi secret khop `OIDC_TRUSTED_PROXY_SECRET`.
- Security audit dung hash-chain tamper-evident; khi co `DATABASE_URL` app ghi append-only vao bang `signaledge_security_audit`, local fallback `.data/security-audit.jsonl`.
- Bat `SECURITY_AUDIT_WORM_DIR` de ghi them moi event thanh file write-once theo `sequence-hash.json`; nen mount thu muc nay vao object storage co Object Lock/WORM neu deploy production.
- Bat `SECURITY_AUDIT_SIEM_URL` va `SECURITY_AUDIT_SIEM_TOKEN` de forward event sang SIEM. Loi SIEM/WORM duoc log canh bao va khong lam mat ban ghi primary trong PostgreSQL/JSONL.
- `/api/health` phai hien `persistence.mode=postgresql` truoc khi mo user that.
- `/api/health` phai hien `runtimeCache.enabled=true` neu da gan Redis.
- Neu health `degraded` do feed VN thieu ma, app van chay nhung can theo doi `dataQuality`.
- Moi thay doi scanner config can test lai `npm test`, `npm run build` va benchmark API.
- Market data policy linh hoat: scanner uu tien day du `1M/1W/D1/H4`; neu rieng `1M` thieu nhung `1W/D1/H4` du, he thong danh dau `weekly-htf-fallback` va van cho scanner/ML danh gia. Chart `1M` rieng van bi chan khi thieu nến tháng.

## Scale Plan Under 5000 Users

- Beta: 1 app instance + 1 PostgreSQL + 1 Redis.
- Khi user tang: 2 app instances sau Cloudflare/load balancer.
- Chua scale nhieu instance neu chua tach background scanner worker.
- Theo doi p95 latency, provider health, Redis hit rate, Telegram failures va DB connection pool.
