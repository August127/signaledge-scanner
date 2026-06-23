import crypto from "node:crypto";

const production = process.env.NODE_ENV === "production";
const base32Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export const subscriptionTiers = [
  {
    id: "free",
    name: "SignalEdge Free Signal",
    rank: 0,
    capacity: 3500,
    condition: "Dang ky cong dong",
    description: "Free chart va bang ma co ban de theo doi thi truong bang du lieu that.",
    entitlements: ["app_access", "vn_universe", "basic_chart", "scanner_preview", "plans_view"],
  },
  {
    id: "pro",
    name: "SignalEdge Pro",
    rank: 1,
    capacity: 1479,
    condition: "Xac nhan broker code / ma truy cap do admin cap",
    description: "Mo khoa toan bo scanner VN/Crypto, A+/A signals, Telegram, journal, risk tools va dashboard hieu suat.",
    entitlements: ["app_access", "vn_universe", "crypto_universe", "basic_chart", "scanner_preview", "scanner_watch", "a_plus_signal", "performance_view", "app_alert", "telegram_alert", "journal", "advanced_filters", "risk_tools", "security_view", "settings_view", "desk_support", "plans_view"],
  },
  {
    id: "admin",
    name: "SignalEdge Admin",
    rank: 2,
    capacity: 1,
    condition: "Owner account",
    description: "Tai khoan owner co toan quyen Pro, xem tat ca tin hieu/chart va quan tri tai khoan, subscription, scanner.",
    entitlements: ["app_access", "vn_universe", "crypto_universe", "basic_chart", "scanner_preview", "scanner_watch", "a_plus_signal", "performance_view", "app_alert", "telegram_alert", "journal", "advanced_filters", "risk_tools", "security_view", "settings_view", "desk_support", "plans_view", "admin_console", "subscription_admin", "feature_admin"],
  },
];
const tierById = new Map(subscriptionTiers.map((tier) => [tier.id, tier]));

function configuredPasses() {
  const passes = {
    free: process.env.SIGNALEDGE_FREE_PASS,
    pro: process.env.SIGNALEDGE_PRO_PASS,
    admin: process.env.SIGNALEDGE_ADMIN_PASS,
  };
  if (!production) {
    return {
      free: passes.free || "FREE",
      pro: passes.pro || "PRO",
      admin: passes.admin || "ADMIN",
    };
  }
  return passes;
}

export function getSubscriptionTier(tierId = "free") {
  return tierById.get(String(tierId || "free").toLowerCase()) ?? null;
}

export function createSubscriptionProfile(tierId = "free", overrides = {}) {
  const tier = getSubscriptionTier(tierId);
  if (!tier) return null;
  return {
    userId: `local-${tier.id}`,
    displayName: tier.id === "admin" ? "SignalEdge Owner Admin" : tier.id === "free" ? "SignalEdge Member" : `${tier.name} Member`,
    tier: tier.id,
    tierName: tier.name,
    rank: tier.rank,
    entitlements: tier.entitlements,
    status: "active",
    brokerCodeStatus: ["free", "admin"].includes(tier.id) ? "not_required" : "pending_verification",
    expiresAt: null,
    issuedAt: new Date().toISOString(),
    ...overrides,
  };
}

export function adminUsername() {
  return process.env.SIGNALEDGE_ADMIN_USERNAME || "admin";
}

function safeEqualString(left = "", right = "") {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  return leftBuffer.length === rightBuffer.length && leftBuffer.length > 0 && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function decodeBase32(value = "") {
  const normalized = String(value).replace(/[=\s-]/g, "").toUpperCase();
  let bits = "";
  for (const character of normalized) {
    const index = base32Alphabet.indexOf(character);
    if (index < 0) throw new Error("invalid_totp_secret");
    bits += index.toString(2).padStart(5, "0");
  }
  const bytes = [];
  for (let offset = 0; offset + 8 <= bits.length; offset += 8) bytes.push(Number.parseInt(bits.slice(offset, offset + 8), 2));
  return Buffer.from(bytes);
}

export function createTotpCode(secret, { at = Date.now(), stepSeconds = 30, digits = 6 } = {}) {
  const key = decodeBase32(secret);
  const counter = Math.floor(at / 1000 / stepSeconds);
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac("sha1", key).update(counterBuffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff);
  return String(binary % (10 ** digits)).padStart(digits, "0");
}

export function verifyTotpCode({ secret, code = "", at = Date.now(), window = 1 } = {}) {
  const normalizedCode = String(code).replace(/\s/g, "");
  if (!secret || !/^\d{6}$/.test(normalizedCode)) return false;
  for (let drift = -window; drift <= window; drift += 1) {
    const expected = createTotpCode(secret, { at: at + drift * 30_000 });
    if (safeEqualString(normalizedCode, expected)) return true;
  }
  return false;
}

export function adminMfaEnabled() {
  return Boolean(process.env.SIGNALEDGE_ADMIN_TOTP_SECRET);
}

function verifyAdminMfa(code = "") {
  if (!adminMfaEnabled()) return { ok: true, mode: "disabled" };
  const supplied = String(code).trim();
  if (!supplied) return { ok: false, status: 401, error: "admin_mfa_required" };
  const recoveryCodes = String(process.env.SIGNALEDGE_ADMIN_RECOVERY_CODES ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (recoveryCodes.some((expected) => safeEqualString(supplied, expected))) return { ok: true, mode: "recovery-code" };
  if (verifyTotpCode({ secret: process.env.SIGNALEDGE_ADMIN_TOTP_SECRET, code: supplied })) return { ok: true, mode: "totp" };
  return { ok: false, status: 401, error: "invalid_admin_mfa" };
}

export function authenticateAdmin({ username = "", password = "", mfaCode = "" } = {}) {
  const expectedUsername = adminUsername();
  const expectedPassword = process.env.SIGNALEDGE_ADMIN_PASSWORD || process.env.SIGNALEDGE_ADMIN_PASS || (!production ? "ADMIN" : "");
  const usernameOk = String(username).trim().toLowerCase() === expectedUsername.toLowerCase();
  const passwordOk = Boolean(expectedPassword) && String(password) === expectedPassword;
  if (!usernameOk || !passwordOk) return { ok: false, status: 401, error: "invalid_admin_credentials" };
  const mfa = verifyAdminMfa(mfaCode);
  if (!mfa.ok) return mfa;
  return {
    ok: true,
    profile: createSubscriptionProfile("admin", {
      userId: "owner-admin",
      username: expectedUsername,
      displayName: "SignalEdge Owner Admin",
      authMode: adminMfaEnabled() ? "admin-password-mfa" : "admin-password",
      mfaEnabled: adminMfaEnabled(),
      mfaMode: mfa.mode,
    }),
  };
}

export function subscriptionCapacity() {
  const targetMaxUsers = Number(process.env.SIGNALEDGE_MAX_USERS ?? 4980);
  const tierCapacity = Object.fromEntries(subscriptionTiers.map((tier) => [tier.id, tier.capacity]));
  return { targetMaxUsers, tierCapacity, currentModel: "single-tenant beta access pass" };
}

export function publicSubscriptionPlans() {
  return {
    tiers: subscriptionTiers.map(({ id, name, rank, capacity, condition, description, entitlements }) => ({
      id,
      name,
      rank,
      capacity,
      condition,
      description,
      entitlements,
    })),
    capacity: subscriptionCapacity(),
  };
}

export function activateSubscription({ accessCode = "", requestedTier = "free" } = {}) {
  const normalizedTier = String(requestedTier || "free").toLowerCase();
  const tier = tierById.get(normalizedTier);
  if (!tier) return { ok: false, status: 400, error: "unknown_subscription_tier" };

  const passes = configuredPasses();
  const supplied = String(accessCode || "").trim();
  const expected = passes[tier.id];
  const freeAllowed = tier.id === "free" && (!expected || supplied === "" || supplied === expected);
  const passAllowed = Boolean(expected && supplied === expected);

  if (!freeAllowed && !passAllowed) {
    return { ok: false, status: 401, error: "invalid_subscription_pass", tier: tier.id };
  }

  return {
    ok: true,
    profile: createSubscriptionProfile(tier.id),
  };
}
