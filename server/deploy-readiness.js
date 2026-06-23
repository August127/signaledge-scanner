import { dataPolicy, scaleReadiness } from "./scale-readiness.js";

function present(value) {
  return String(value ?? "").trim().length > 0;
}

function lengthAtLeast(value, minimum) {
  return String(value ?? "").trim().length >= minimum;
}

function booleanEnabled(value) {
  return String(value ?? "").toLowerCase() === "true";
}

function numberValue(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function add(checks, severity, id, passed, message, details = {}) {
  checks.push({ severity, id, passed: Boolean(passed), message, details });
}

export function deployReadiness(env = process.env, { target = env.DEPLOY_TARGET ?? "single-vps" } = {}) {
  const normalizedTarget = String(target || "single-vps").toLowerCase();
  const production = env.NODE_ENV === "production";
  const scale = scaleReadiness(env);
  const policy = dataPolicy(env);
  const checks = [];

  add(checks, "fail", "node_env_production", production, "NODE_ENV must be production before VPS/domain deploy.", {
    current: env.NODE_ENV ?? "",
  });
  add(checks, "fail", "evidence_private_key", present(env.EVIDENCE_PRIVATE_KEY_B64), "EVIDENCE_PRIVATE_KEY_B64 is required for stable signed evidence.");
  add(checks, "fail", "scanner_api_token", lengthAtLeast(env.SCANNER_API_TOKEN, 32), "SCANNER_API_TOKEN should be a high-entropy secret of at least 32 characters.");
  add(checks, "fail", "metrics_token", lengthAtLeast(env.METRICS_TOKEN, 32), "METRICS_TOKEN should be a high-entropy secret of at least 32 characters.");
  add(checks, "fail", "admin_session_secret", lengthAtLeast(env.SIGNALEDGE_ADMIN_SESSION_SECRET, 32), "SIGNALEDGE_ADMIN_SESSION_SECRET must be explicit and at least 32 characters in production.");
  add(checks, "fail", "admin_password", lengthAtLeast(env.SIGNALEDGE_ADMIN_PASSWORD, 14), "SIGNALEDGE_ADMIN_PASSWORD must be configured and strong until OIDC is enabled.");
  add(checks, "fail", "admin_mfa", present(env.SIGNALEDGE_ADMIN_TOTP_SECRET), "SIGNALEDGE_ADMIN_TOTP_SECRET must be configured for admin MFA.");
  add(checks, "fail", "fixture_disabled", policy.productionSafe && !policy.syntheticAllowed, "Fixture/synthetic data must be disabled in production.", policy);
  add(checks, "fail", "secure_cookies", env.COOKIE_SECURE !== "false", "COOKIE_SECURE must stay true behind HTTPS.");
  add(checks, "fail", "session_binding", booleanEnabled(env.SESSION_BINDING_REQUIRED) || production, "Session binding should be enabled for production.");

  const bindHost = String(env.HOST ?? "127.0.0.1").toLowerCase();
  const localBind = ["127.0.0.1", "localhost", "::1"].includes(bindHost);
  add(checks, "warn", "local_bind", localBind || normalizedTarget !== "single-vps", "For single-VPS domain deploy, bind Node to 127.0.0.1 and expose only Nginx/Caddy publicly.", { host: env.HOST ?? "127.0.0.1" });
  add(checks, "warn", "trust_proxy", booleanEnabled(env.TRUST_PROXY) || booleanEnabled(env.EXPRESS_TRUST_PROXY), "Enable TRUST_PROXY=true when Node is behind Nginx/Caddy/Cloudflare so IP binding and rate limits use the real client IP.");
  add(checks, "fail", "oidc_proxy_secret", !booleanEnabled(env.OIDC_TRUSTED_PROXY_ENABLED) || lengthAtLeast(env.OIDC_TRUSTED_PROXY_SECRET, 32), "OIDC trusted proxy mode requires OIDC_TRUSTED_PROXY_SECRET with at least 32 characters.");
  add(checks, "warn", "public_udf_disabled", !booleanEnabled(env.PUBLIC_UDF_ENABLED), "Keep PUBLIC_UDF_ENABLED=false unless you intentionally expose TradingView UDF OHLCV endpoints to the internet.");

  const adminTtl = numberValue(env.ADMIN_SESSION_TTL_SECONDS ?? env.SESSION_TTL_SECONDS, 900);
  const userTtl = numberValue(env.USER_SESSION_TTL_SECONDS ?? env.SESSION_TTL_SECONDS, 900);
  add(checks, "fail", "admin_ttl", adminTtl <= 900, "Admin session TTL should be <= 900 seconds.", { adminTtl });
  add(checks, "warn", "user_ttl", userTtl <= 3600, "User session TTL should be <= 3600 seconds.", { userTtl });

  const publicTarget = ["public", "public-beta", "multi-node"].includes(normalizedTarget) || numberValue(env.INSTANCE_COUNT, 1) > 1;
  add(checks, publicTarget ? "fail" : "warn", "postgresql", scale.capabilities.sharedPersistence, "DATABASE_URL should be configured before real users; required for public/multi-node.", {
    mode: scale.capabilities.sharedPersistence ? "postgresql" : "file",
  });
  add(checks, publicTarget ? "fail" : "warn", "redis", scale.capabilities.sharedCache, "REDIS_URL should be configured for shared cache and stable VPS operation; required for public/multi-node.", {
    enabled: scale.capabilities.sharedCache,
  });
  add(checks, publicTarget ? "fail" : "warn", "horizontal_scale", !publicTarget || scale.horizontalReady, "Public/multi-node deploy needs shared cache, shared persistence, and distributed runtime design.", scale);

  add(checks, "warn", "oidc", booleanEnabled(env.OIDC_TRUSTED_PROXY_ENABLED), "OIDC trusted proxy is recommended before public launch.");
  add(checks, "warn", "security_audit_sink", present(env.SECURITY_AUDIT_WORM_DIR) || present(env.SECURITY_AUDIT_SIEM_URL), "Configure WORM or SIEM audit sink before public launch.");

  const vnstockEnabled = env.VNSTOCK_SIDECAR_ENABLED !== "false";
  const vnstockUrl = String(env.VNSTOCK_SIDECAR_URL ?? "");
  add(checks, "warn", "vnstock_sidecar", !vnstockEnabled || !vnstockUrl.includes("127.0.0.1") || normalizedTarget === "single-vps", "Disable vnstock sidecar or deploy it on the same VPS/private network.", {
    enabled: vnstockEnabled,
    url: vnstockUrl,
  });

  const failed = checks.filter((check) => check.severity === "fail" && !check.passed);
  const warnings = checks.filter((check) => check.severity === "warn" && !check.passed);
  const score = Math.max(0, Math.round(100 - failed.length * 12 - warnings.length * 4));
  return {
    target: normalizedTarget,
    passed: failed.length === 0,
    score,
    summary: {
      failed: failed.length,
      warnings: warnings.length,
      checks: checks.length,
    },
    checks,
    blockers: failed.map((check) => check.id),
    warnings: warnings.map((check) => check.id),
  };
}
