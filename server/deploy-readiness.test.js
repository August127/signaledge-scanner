import test from "node:test";
import assert from "node:assert/strict";
import { deployReadiness } from "./deploy-readiness.js";

const productionBase = {
  NODE_ENV: "production",
  EVIDENCE_PRIVATE_KEY_B64: "key",
  SCANNER_API_TOKEN: "scanner-token-32-characters-minimum",
  METRICS_TOKEN: "metrics-token-32-characters-minimum",
  SIGNALEDGE_ADMIN_SESSION_SECRET: "admin-session-secret-32-characters-minimum",
  SIGNALEDGE_ADMIN_PASSWORD: "admin-password-strong",
  SIGNALEDGE_ADMIN_TOTP_SECRET: "totp-secret",
  COOKIE_SECURE: "true",
  SESSION_BINDING_REQUIRED: "true",
  TRUST_PROXY: "true",
  ADMIN_SESSION_TTL_SECONDS: "900",
  USER_SESSION_TTL_SECONDS: "900",
  DATA_PROVIDER: "hybrid",
  ALLOW_FIXTURE_DATA: "false",
  VNSTOCK_SIDECAR_ENABLED: "false",
};

test("deploy readiness fails closed for missing production secrets", () => {
  const result = deployReadiness({ NODE_ENV: "production" });
  assert.equal(result.passed, false);
  assert.ok(result.blockers.includes("evidence_private_key"));
  assert.ok(result.blockers.includes("scanner_api_token"));
  assert.ok(result.blockers.includes("metrics_token"));
  assert.ok(result.blockers.includes("admin_session_secret"));
});

test("single VPS readiness passes with required secrets and warns about optional shared infrastructure", () => {
  const result = deployReadiness(productionBase, { target: "single-vps" });
  assert.equal(result.passed, true);
  assert.ok(result.warnings.includes("postgresql"));
  assert.ok(result.warnings.includes("redis"));
});

test("public readiness requires PostgreSQL and Redis", () => {
  const result = deployReadiness({ ...productionBase, INSTANCE_COUNT: "2" }, { target: "public" });
  assert.equal(result.passed, false);
  assert.ok(result.blockers.includes("postgresql"));
  assert.ok(result.blockers.includes("redis"));
});

test("production fixture mode blocks deploy readiness", () => {
  const result = deployReadiness({ ...productionBase, DATA_PROVIDER: "fixture", ALLOW_FIXTURE_DATA: "true" });
  assert.equal(result.passed, false);
  assert.ok(result.blockers.includes("fixture_disabled"));
});

test("deploy readiness rejects weak deploy secrets and missing OIDC proxy secret", () => {
  const result = deployReadiness({
    ...productionBase,
    SCANNER_API_TOKEN: "short",
    METRICS_TOKEN: "short",
    SIGNALEDGE_ADMIN_SESSION_SECRET: "short",
    SIGNALEDGE_ADMIN_PASSWORD: "short",
    OIDC_TRUSTED_PROXY_ENABLED: "true",
    OIDC_TRUSTED_PROXY_SECRET: "",
  });
  assert.equal(result.passed, false);
  assert.ok(result.blockers.includes("scanner_api_token"));
  assert.ok(result.blockers.includes("metrics_token"));
  assert.ok(result.blockers.includes("admin_session_secret"));
  assert.ok(result.blockers.includes("admin_password"));
  assert.ok(result.blockers.includes("oidc_proxy_secret"));
});

test("single VPS readiness warns when Node binds publicly or proxy trust is disabled", () => {
  const result = deployReadiness({ ...productionBase, HOST: "0.0.0.0", TRUST_PROXY: "false" }, { target: "single-vps" });
  assert.equal(result.passed, true);
  assert.ok(result.warnings.includes("local_bind"));
  assert.ok(result.warnings.includes("trust_proxy"));
});

test("deploy readiness warns before exposing public UDF datafeed endpoints", () => {
  const result = deployReadiness({ ...productionBase, PUBLIC_UDF_ENABLED: "true" }, { target: "single-vps" });
  assert.equal(result.passed, true);
  assert.ok(result.warnings.includes("public_udf_disabled"));
});

test("single VPS public beta readiness clears Postgres Redis OIDC and audit-sink warnings when wired", () => {
  const result = deployReadiness({
    ...productionBase,
    DATABASE_URL: "postgres://signaledge:secret@127.0.0.1:5432/signaledge",
    REDIS_URL: "redis://:secret@127.0.0.1:6379/0",
    OIDC_TRUSTED_PROXY_ENABLED: "true",
    OIDC_TRUSTED_PROXY_SECRET: "oidc-proxy-secret-32-characters-minimum",
    SECURITY_AUDIT_WORM_DIR: "/var/lib/signaledge/audit-worm",
    PUBLIC_UDF_ENABLED: "false",
  }, { target: "single-vps" });
  assert.equal(result.passed, true);
  assert.equal(result.warnings.length, 0);
  assert.equal(result.summary.failed, 0);
  assert.equal(result.score, 100);
});

test("public cluster readiness passes when distributed scale components are enabled", () => {
  const result = deployReadiness({
    ...productionBase,
    INSTANCE_COUNT: "2",
    DEPLOYMENT_MODE: "cluster",
    DATABASE_URL: "postgres://signaledge:secret@db/signaledge",
    REDIS_URL: "redis://redis:6379/0",
    DISTRIBUTED_RATE_LIMIT_ENABLED: "true",
    BULLMQ_ENABLED: "true",
    BACKGROUND_WORKER_MODE: "external",
    REDIS_FANOUT_ENABLED: "true",
    STATELESS_API_ENABLED: "true",
    OIDC_TRUSTED_PROXY_ENABLED: "true",
    OIDC_TRUSTED_PROXY_SECRET: "oidc-proxy-secret-32-characters-minimum",
    SECURITY_AUDIT_WORM_DIR: "/var/lib/signaledge/audit-worm",
  }, { target: "public" });
  assert.equal(result.passed, true);
  assert.equal(result.summary.failed, 0);
  assert.ok(!result.blockers.includes("horizontal_scale"));
});
