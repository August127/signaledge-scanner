import crypto from "node:crypto";

export function sessionTtlSeconds(env, name, fallbackSeconds, { fallbackName = "", production = env.NODE_ENV === "production", productionMax = null } = {}) {
  const raw = env[name] ?? (fallbackName ? env[fallbackName] : undefined);
  const parsed = Number(raw ?? fallbackSeconds);
  const finite = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallbackSeconds;
  return production && Number.isFinite(productionMax) ? Math.min(finite, productionMax) : finite;
}

export function resolveAdminSessionSecret(env = process.env, { production = env.NODE_ENV === "production" } = {}) {
  if (production && !env.SIGNALEDGE_ADMIN_SESSION_SECRET) throw new Error("SIGNALEDGE_ADMIN_SESSION_SECRET_required_in_production");
  return env.SIGNALEDGE_ADMIN_SESSION_SECRET
    || env.JWT_COOKIE_SECRET
    || "signaledge-local-admin-session";
}

export function createIssuedAccessCode(tier, { randomBytes = crypto.randomBytes } = {}) {
  return `SE-${String(tier || "free").toUpperCase()}-${randomBytes(12).toString("hex").toUpperCase()}`;
}
