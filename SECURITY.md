# Security And Intellectual Property Model

## Practical position

Client-side code cannot be made impossible to copy. Obfuscation only increases effort and must not be treated as the security boundary. The defensible design keeps proprietary rules, weights, model calibration, and exchange credentials outside the browser.

## Architecture controls

- Execute scanner, scoring, and risk policy in private backend workers. The web client receives only normalized results and signed evidence.
- Put ingestion and execution services on private networks. Expose a narrow API gateway with authentication, authorization, schema validation, quotas, and audit logging.
- Use short-lived access tokens, secure HTTP-only refresh cookies, MFA, session/device revocation, and RBAC for analyst, trader, risk, and administrator roles.
- Encrypt in transit and at rest. Store exchange/API credentials in a managed secrets vault with rotation and least privilege. Never allow withdrawal permission on market-data/trading keys.
- Sign signal payloads with an asymmetric service key in production. Verify signatures before execution and record immutable calculation IDs.
- Apply per-user and per-tenant rate limits, anomaly detection, IP/device risk signals, replay protection, request nonces, and websocket authorization.
- Separate research, paper, and live execution environments. A risk service must independently approve position size, exposure, daily loss, and kill-switch rules.

## IP protection

- Ship no indicator source, weights, feature engineering, or model artifacts to the frontend.
- Compile sensitive services into private containers and restrict production shell, registry, artifact, and log access.
- Use tenant-specific feature entitlements, watermark exported reports, and embed traceable canary fields in high-value data exports.
- Keep rules versioned in a private repository with signed releases, protected branches, mandatory reviews, and dependency/SBOM scans.
- Minification and obfuscation may be added as defense in depth, but licensing, access control, server-side execution, monitoring, and legal agreements provide the real protection.

## Application controls in this prototype

- Helmet security headers, disabled framework banner, bounded JSON body, Zod input validation, per-IP rate limiting, stricter mutation limits, private cache directives, request IDs, and Ed25519-signed evidence envelopes.
- The browser retrieves the public JWK and verifies scanner/chart/workspace evidence before rendering. ETags include the signing key ID to prevent stale signatures surviving key rotation.
- Development may generate an ephemeral Ed25519 key. Production fails closed unless `EVIDENCE_PRIVATE_KEY` or `EVIDENCE_PRIVATE_KEY_B64` and `SCANNER_API_TOKEN` are configured from a secrets vault.
- Health probes and the evidence public key remain public; scanner, chart, status, alerts, and journal APIs require either the service Bearer token or a valid HTTP-only user/admin session cookie in production. A trusted OIDC gateway may inject the Bearer token after user authentication, but a simple VPS + domain deployment can rely on signed session cookies without shipping service tokens to browser JavaScript.
- Commercial subscription activation now issues an HTTP-only user session cookie. Backend route middleware checks signed session entitlements such as `scanner_watch`, `app_alert`, `telegram_alert`, and `journal`; frontend gating is no longer the only access boundary for those APIs.
- Admin login now issues an HTTP-only session cookie plus a double-submit CSRF token for admin mutations. When `SIGNALEDGE_ADMIN_TOTP_SECRET` is configured, login also requires a valid TOTP code or recovery code. The browser no longer needs to persist an admin bearer token in `localStorage`; production should still put `/admin` behind an identity-aware gateway.
- For online deployment behind an identity-aware gateway, `OIDC_TRUSTED_PROXY_ENABLED=true` lets the app accept authenticated email and role headers only when `x-signaledge-proxy-secret` matches `OIDC_TRUSTED_PROXY_SECRET`. Roles map to internal tiers using `OIDC_ADMIN_ROLE` and `OIDC_PRO_ROLE`; never expose this mode directly to the public internet without the gateway stripping client-supplied identity headers.
- Security-sensitive events are written to a tamper-evident hash-chain audit log. With PostgreSQL, events are appended to `signaledge_security_audit`; local/dev falls back to `.data/security-audit.jsonl`. Optional `SECURITY_AUDIT_WORM_DIR` mirrors each event as a write-once file, and optional `SECURITY_AUDIT_SIEM_URL` forwards events to SIEM with bounded timeout. It records subscription activation/logout, admin login/logout, admin user creation, scanner-config updates, CSRF denials, and entitlement denials without storing raw secrets or full IP addresses.
- Runtime metrics fail closed in production unless `METRICS_TOKEN` is configured and should remain private to the monitoring network.
- Full production identity still requires OIDC/RBAC at the gateway or application session layer. The service token is an interim boundary, not a replacement for user identity, MFA, or tenant authorization.
- Liveness and readiness probes expose no credentials. Runtime metrics can be protected with `METRICS_TOKEN` and should additionally be restricted to the private monitoring network at the gateway.
