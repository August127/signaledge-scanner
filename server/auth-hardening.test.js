import test from "node:test";
import assert from "node:assert/strict";
import { createIssuedAccessCode, resolveAdminSessionSecret, sessionTtlSeconds } from "./auth-hardening.js";

test("production session TTLs are clamped to the hardening ceiling", () => {
  const env = { NODE_ENV: "production", SESSION_TTL_SECONDS: "28800" };
  assert.equal(sessionTtlSeconds(env, "ADMIN_SESSION_TTL_SECONDS", 900, { fallbackName: "SESSION_TTL_SECONDS", productionMax: 900 }), 900);
  assert.equal(sessionTtlSeconds(env, "USER_SESSION_TTL_SECONDS", 900, { fallbackName: "SESSION_TTL_SECONDS", productionMax: 3600 }), 3600);
});

test("production admin session secret fails closed and never falls back to passwords", () => {
  assert.throws(
    () => resolveAdminSessionSecret({ NODE_ENV: "production", SIGNALEDGE_ADMIN_PASSWORD: "weak-password" }),
    /SIGNALEDGE_ADMIN_SESSION_SECRET_required_in_production/,
  );
  assert.equal(resolveAdminSessionSecret({ NODE_ENV: "production", SIGNALEDGE_ADMIN_SESSION_SECRET: "stable-secret" }), "stable-secret");
  assert.equal(resolveAdminSessionSecret({ JWT_COOKIE_SECRET: "dev-secret", SIGNALEDGE_ADMIN_PASSWORD: "ignored" }, { production: false }), "dev-secret");
});

test("issued access codes use a 96-bit random suffix", () => {
  const code = createIssuedAccessCode("pro", { randomBytes: (size) => Buffer.alloc(size, 0xab) });
  assert.equal(code, "SE-PRO-ABABABABABABABABABABABAB");
  assert.match(code, /^SE-PRO-[A-F0-9]{24}$/);
});
