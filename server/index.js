import "./env.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { getSymbolMeta, listSymbolMeta } from "./engine.js";
import { CALCULATION_VERSION, SnapshotStore } from "./snapshot-store.js";
import { createMarketDataProvider } from "./market-data.js";
import { createEvidenceSigner, evidenceEtag } from "./evidence-signer.js";
import { operationalStatus, requireConfiguredSecret, RuntimeMetrics, validBearerToken } from "./runtime-metrics.js";
import { logger } from "./logger.js";
import { dataPolicy, scaleReadiness } from "./scale-readiness.js";
import { buildAPlusTelegramPayload, createTelegramNotifier, evaluateSignalOutcome, formatSignalResultTelegramMessage } from "./telegram.js";
import { activateSubscription, authenticateAdmin, createSubscriptionProfile, getSubscriptionTier, publicSubscriptionPlans } from "./subscription.js";
import { defaultScannerConfig, normalizeScannerConfig, scannerConfigPresets, scannerConfigSchema } from "./scanner-config.js";
import { closePostgresPool, createJsonStateStore, createOperationsStateStore, createPostgresPool } from "./postgres-store.js";
import { createAuditSinks, createSecurityAuditStore } from "./security-audit-store.js";
import { createRedisCache } from "./redis-cache.js";
import { inspectMlModelArtifact } from "./ml-model.js";
import { ML_FEATURE_VERSION } from "./ml-features.js";
import { vnstockSidecar } from "./vnstock-sidecar.js";
import { marketInsightEnrichment } from "./market-insight-enrichment.js";
import { createIssuedAccessCode, resolveAdminSessionSecret, sessionTtlSeconds as resolveSessionTtlSeconds } from "./auth-hardening.js";
import { BackgroundJobs } from "./background-jobs.js";
import { createRateLimitStore } from "./distributed-rate-limit.js";
import { RealtimeFanout } from "./realtime-fanout.js";

const app = express();
const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? "127.0.0.1";
const trustProxyEnabled = process.env.TRUST_PROXY === "true" || process.env.EXPRESS_TRUST_PROXY === "true";
const trustProxyHops = Math.max(1, Number(process.env.TRUST_PROXY_HOPS ?? 1));
if (trustProxyEnabled) app.set("trust proxy", trustProxyHops);
const evidenceSigner = createEvidenceSigner();
const apiToken = requireConfiguredSecret("SCANNER_API_TOKEN", process.env.SCANNER_API_TOKEN ?? "");
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mlEvaluationReportPath = path.resolve(process.env.ML_EVALUATION_REPORT_PATH ?? path.join(__dirname, "../data/ml-evaluation-latest.json"));
const postgresPool = createPostgresPool();
const runtimeCache = createRedisCache();
const providerBootstrap = await createMarketDataProvider({ symbols: listSymbolMeta() });
const securityAuditWormDir = process.env.SECURITY_AUDIT_WORM_DIR
  ? path.resolve(process.env.SECURITY_AUDIT_WORM_DIR)
  : "";
const securityAuditSinkStatus = {
  worm: Boolean(securityAuditWormDir),
  siem: Boolean(process.env.SECURITY_AUDIT_SIEM_URL),
};
const scannerConfigStore = await createJsonStateStore({
  pool: postgresPool,
  key: "scanner-config",
  filePath: path.resolve(__dirname, "../.data/scanner-config.json"),
  fallback: { config: defaultScannerConfig, updatedAt: new Date().toISOString(), updatedBy: "system" },
});
const adminUserStore = await createJsonStateStore({
  pool: postgresPool,
  key: "admin-users",
  filePath: path.resolve(__dirname, "../.data/admin-users.json"),
  fallback: { users: [], audit: [] },
});
const telegramSignalStore = await createJsonStateStore({
  pool: postgresPool,
  key: "telegram-signals",
  filePath: path.resolve(__dirname, "../.data/telegram-signals.json"),
  fallback: { signals: [] },
});
const securityAuditStore = await createSecurityAuditStore({
  pool: postgresPool,
  filePath: path.resolve(__dirname, "../.data/security-audit.jsonl"),
  legacyJsonPath: path.resolve(__dirname, "../.data/security-audit.json"),
  maxEvents: Number(process.env.SECURITY_AUDIT_MAX_EVENTS ?? 5000),
  auditSinks: createAuditSinks({
    wormDir: securityAuditWormDir,
    siemUrl: process.env.SECURITY_AUDIT_SIEM_URL ?? "",
    siemToken: process.env.SECURITY_AUDIT_SIEM_TOKEN ?? "",
    siemTimeoutMs: Number(process.env.SECURITY_AUDIT_SIEM_TIMEOUT_MS ?? 1500),
    logger,
  }),
});
await migrateIssuedUserTiers();
const loadedScannerConfig = normalizeScannerConfig(scannerConfigStore.current().config);
const snapshots = new SnapshotStore({ provider: providerBootstrap.provider, scannerConfig: loadedScannerConfig });
const operations = await createOperationsStateStore({ pool: postgresPool, filePath: path.resolve(__dirname, "../.data/operations.json") });
const runtimeMetrics = new RuntimeMetrics();
const metricsToken = requireConfiguredSecret("METRICS_TOKEN", process.env.METRICS_TOKEN ?? "");
const telegram = createTelegramNotifier();
const realtimeFanout = new RealtimeFanout();
let telegramOutcomeCheckRunning = false;
let prewarmTimer = null;
let backgroundJobs = null;
const production = process.env.NODE_ENV === "production";
const adminCookieName = process.env.ADMIN_SESSION_COOKIE_NAME || process.env.JWT_COOKIE_NAME || "signaledge_admin_session";
const adminCsrfCookieName = process.env.ADMIN_CSRF_COOKIE_NAME || "signaledge_admin_csrf";
const adminSessionTtlSeconds = resolveSessionTtlSeconds(process.env, "ADMIN_SESSION_TTL_SECONDS", 900, { fallbackName: "SESSION_TTL_SECONDS", productionMax: 900 });
const userCookieName = process.env.USER_SESSION_COOKIE_NAME || process.env.JWT_COOKIE_NAME || "signaledge_session";
const userCsrfCookieName = process.env.USER_CSRF_COOKIE_NAME || "signaledge_csrf";
const userSessionTtlSeconds = resolveSessionTtlSeconds(process.env, "USER_SESSION_TTL_SECONDS", 900, { fallbackName: "SESSION_TTL_SECONDS", productionMax: 3600 });
const secureCookies = production ? process.env.COOKIE_SECURE !== "false" : process.env.COOKIE_SECURE === "true";
const sessionBindingRequired = production || process.env.SESSION_BINDING_REQUIRED === "true";
const sessionIpBinding = process.env.SESSION_BIND_IP !== "false";
const oidcTrustedProxyEnabled = process.env.OIDC_TRUSTED_PROXY_ENABLED === "true";
const oidcTrustedProxySecret = process.env.OIDC_TRUSTED_PROXY_SECRET ?? "";
const oidcEmailHeader = (process.env.OIDC_EMAIL_HEADER || "x-authenticated-email").toLowerCase();
const oidcRolesHeader = (process.env.OIDC_ROLES_HEADER || "x-authenticated-roles").toLowerCase();
const oidcAdminRole = process.env.OIDC_ADMIN_ROLE || "signaledge-admin";
const oidcProRole = process.env.OIDC_PRO_ROLE || "signaledge-pro";
const publicUdfEnabled = process.env.PUBLIC_UDF_ENABLED === "true";
const freeScannerPreviewSymbols = new Set((process.env.FREE_SCANNER_PREVIEW_SYMBOLS || "FPT,VCB")
  .split(",")
  .map((symbol) => symbol.trim().toUpperCase())
  .filter(Boolean)
  .slice(0, 2));
adminSessionSecret();

function scheduleSnapshotPrewarm(reason = "scheduled") {
  if (backgroundJobs?.enabled) {
    const bucket = Math.floor(Date.now() / Math.max(1000, Number(process.env.SNAPSHOT_PREWARM_DEDUPE_MS ?? 10_000)));
    void backgroundJobs.enqueue("scanner.prewarm", { reason, confirmationBars: 3 }, { jobId: `scanner-prewarm:${reason}:${bucket}`, attempts: 3 });
    return;
  }
  if (prewarmTimer) clearTimeout(prewarmTimer);
  prewarmTimer = setTimeout(() => {
    prewarmTimer = null;
    void runScannerPrewarm({ reason, confirmationBars: 3 });
  }, Number(process.env.SNAPSHOT_PREWARM_DELAY_MS ?? 250));
  prewarmTimer.unref?.();
}

async function runScannerPrewarm({ reason = "scheduled", confirmationBars = 3 } = {}) {
  const startedAt = performance.now();
  try {
    const scanner = snapshots.getScanner(confirmationBars);
    await runtimeCache.setJson(`scanner:${confirmationBars}`, scanner, cacheTtlSeconds("SCANNER", 2, 8));
    await realtimeFanout.publish("scanner.updated", {
      reason,
      snapshotId: scanner.sync.snapshotId,
      total: scanner.total,
      unavailable: scanner.unavailable?.length ?? 0,
    });
    logger.info({
      event: "snapshot_prewarmed",
      reason,
      items: scanner.items.length,
      durationMs: Number((performance.now() - startedAt).toFixed(1)),
      snapshotId: scanner.sync.snapshotId,
    });
    return { snapshotId: scanner.sync.snapshotId, total: scanner.total };
  } catch (error) {
    logger.warn({ event: "snapshot_prewarm_failed", reason, message: error.message });
    throw error;
  }
}

async function getCachedScanner(confirmationBars = 3) {
  const cacheKey = `scanner:${confirmationBars}`;
  const cached = await runtimeCache.getJson(cacheKey);
  if (cached) return { payload: cached, cache: "HIT" };
  const payload = snapshots.getScanner(confirmationBars);
  await runtimeCache.setJson(cacheKey, payload, cacheTtlSeconds("SCANNER", 2, 8));
  return { payload, cache: "MISS" };
}

function buildWorkspaceFromScanner({ scanner, chart }) {
  const selectedScanner = scanner.items.find((item) => item.symbol === chart.meta.symbol) ?? null;
  const sameH4Result = chart.sync?.timeframe !== "H4" || (
    selectedScanner?.price === chart.rows.at(-1).close &&
    selectedScanner?.score === chart.score.total &&
    selectedScanner?.classification === chart.score.classification
  );
  return {
    scanner,
    chart,
    selectedScanner,
    synchronization: {
      status: sameH4Result ? "consistent" : "mismatch",
      calculationVersion: CALCULATION_VERSION,
      scannerSnapshotId: scanner.sync.snapshotId,
      chartSnapshotId: chart.sync.snapshotId,
      checkedAt: chart.sync.generatedAt,
    },
  };
}

async function trackTelegramSignal(plan, key) {
  if (!plan?.symbol || !Number.isFinite(plan.entry)) return;
  const state = telegramSignalStore.current();
  const signals = (state.signals ?? []).filter((item) => item.key !== key);
  signals.unshift({
    key,
    ...plan,
    status: "active",
    checkpoints: {},
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  await telegramSignalStore.save({ signals: signals.slice(0, 500) });
}

async function checkTelegramSignalOutcomes({ reason = "scheduled" } = {}) {
  if (telegramOutcomeCheckRunning) return { skipped: true, reason: "already_running" };
  telegramOutcomeCheckRunning = true;
  const startedAt = performance.now();
  try {
    const state = telegramSignalStore.current();
    const activeSignals = (state.signals ?? []).filter((signal) => signal.status === "active");
    const summary = {
      reason,
      tracked: (state.signals ?? []).length,
      active: activeSignals.length,
      evaluated: 0,
      changed: 0,
      closed: 0,
      notifications: 0,
      sent: 0,
      skippedSends: 0,
      failures: 0,
    };
    if (!activeSignals.length) return { ...summary, durationMs: Number((performance.now() - startedAt).toFixed(1)) };
    const metas = activeSignals.map((signal) => getSymbolMeta(signal.symbol)).filter((meta) => meta?.symbol);
    const quotePayload = await providerBootstrap.provider.getQuotes(metas).catch(() => ({ items: [] }));
    const quoteBySymbol = new Map((quotePayload.items ?? []).map((quote) => [quote.symbol, quote]));
    let changed = false;
    const nowIso = new Date().toISOString();
    const signals = await Promise.all((state.signals ?? []).map(async (signal) => {
      if (signal.status !== "active") return signal;
      const quote = quoteBySymbol.get(signal.symbol);
      const price = Number(quote?.price);
      summary.evaluated += 1;
      const outcome = evaluateSignalOutcome(signal, price);
      if (!outcome) return signal;
      try {
        const message = formatSignalResultTelegramMessage({ signal, price, outcome, observedAt: quote?.quotedAt ?? nowIso });
        const result = await telegram.sendResult({ key: `${signal.key}:result:${outcome.type}`, message });
        logger.info({ event: "telegram_signal_result", symbol: signal.symbol, outcome: outcome.type, sent: result.sent, reason: result.reason });
        changed = true;
        summary.changed += 1;
        summary.notifications += 1;
        if (result.sent) summary.sent += 1;
        if (result.skipped) summary.skippedSends += 1;
        if (outcome.final) summary.closed += 1;
        return {
          ...signal,
          checkpoints: { ...(signal.checkpoints ?? {}), [outcome.type]: { price, at: quote?.quotedAt ?? nowIso, sent: result.sent, skipped: result.skipped ?? false } },
          status: outcome.final ? "closed" : "active",
          lastPrice: price,
          updatedAt: nowIso,
        };
      } catch (error) {
        summary.failures += 1;
        logger.warn({ event: "telegram_signal_result_send_failed", symbol: signal.symbol, outcome: outcome.type, message: error.message });
        return signal;
      }
    }));
    if (changed) await telegramSignalStore.save({ signals: signals.slice(0, 500) });
    const result = { ...summary, durationMs: Number((performance.now() - startedAt).toFixed(1)) };
    logger.info({ event: "telegram_signal_outcome_check", ...result });
    return result;
  } catch (error) {
    logger.warn({ event: "telegram_signal_result_check_failed", message: error.message });
    return { skipped: false, reason, failed: true, message: error.message, durationMs: Number((performance.now() - startedAt).toFixed(1)) };
  } finally {
    telegramOutcomeCheckRunning = false;
  }
}

backgroundJobs = new BackgroundJobs({
  handlers: {
    "scanner.prewarm": runScannerPrewarm,
    "telegram.outcome-check": checkTelegramSignalOutcomes,
  },
});

providerBootstrap.ready.then(() => {
  snapshots.invalidate();
  scheduleSnapshotPrewarm("provider_ready");
  providerBootstrap.provider.startAutoRefresh?.({
    intervalMs: Number(process.env.MARKET_DATA_REFRESH_MS ?? 60_000),
    onUpdate: () => {
      snapshots.invalidate();
      scheduleSnapshotPrewarm("provider_update");
      if (backgroundJobs?.enabled) void backgroundJobs.enqueue("telegram.outcome-check", { reason: "provider_update" }, { jobId: "telegram-outcome-check", attempts: 2 });
      else checkTelegramSignalOutcomes({ reason: "provider_update" });
      void realtimeFanout.publish("provider.updated", { reason: "provider_update", at: new Date().toISOString() });
    },
  });
});

setInterval(() => {
  if (backgroundJobs?.enabled) void backgroundJobs.enqueue("telegram.outcome-check", { reason: "scheduled" }, { jobId: `telegram-outcome-check:${Math.floor(Date.now() / Number(process.env.TELEGRAM_SIGNAL_CHECK_MS ?? 30_000))}`, attempts: 2 });
  else checkTelegramSignalOutcomes({ reason: "scheduled" });
}, Number(process.env.TELEGRAM_SIGNAL_CHECK_MS ?? 30_000)).unref();

app.disable("x-powered-by");
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(express.json({ limit: "64kb" }));
app.use(runtimeMetrics.middleware());
const globalRateLimitStore = createRateLimitStore("global");
const mutationRateLimitStore = createRateLimitStore("mutation");
const subscriptionActivationRateLimitStore = createRateLimitStore("subscription-activation");
const adminLoginRateLimitStore = createRateLimitStore("admin-login");
const rateLimitStores = [globalRateLimitStore, mutationRateLimitStore, subscriptionActivationRateLimitStore, adminLoginRateLimitStore].filter(Boolean);
app.use(rateLimit({
  windowMs: 60_000,
  limit: 180,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  ...(globalRateLimitStore ? { store: globalRateLimitStore } : {}),
  skip: (request) => request.path === "/api/metrics",
}));
const mutationRateLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false, ...(mutationRateLimitStore ? { store: mutationRateLimitStore } : {}) });
const subscriptionActivationRateLimit = rateLimit({ windowMs: 60_000, limit: 5, standardHeaders: "draft-8", legacyHeaders: false, ...(subscriptionActivationRateLimitStore ? { store: subscriptionActivationRateLimitStore } : {}) });
const adminLoginRateLimit = rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: "draft-8", legacyHeaders: false, ...(adminLoginRateLimitStore ? { store: adminLoginRateLimitStore } : {}) });
app.use((request, response, next) => {
  const startedAt = performance.now();
  if (request.path.startsWith("/assets/")) {
    response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  } else if (request.path.startsWith("/api/") || request.path.startsWith("/udf/")) {
    response.setHeader("Cache-Control", "private, max-age=2, stale-while-revalidate=5");
  } else {
    response.setHeader("Cache-Control", "no-cache");
  }
  response.setHeader("X-Request-Id", crypto.randomUUID());
  response.once("finish", () => logger.info({
    event: "http_request",
    requestId: response.getHeader("X-Request-Id"),
    method: request.method,
    route: request.route?.path ?? request.path,
    statusCode: response.statusCode,
    durationMs: Number((performance.now() - startedAt).toFixed(1)),
  }));
  next();
});

const querySchema = z.object({
  confirmationBars: z.coerce.number().int().min(1).max(10).default(3),
  timeframe: z.enum(["1M", "1W", "D1", "H4"]).default("H4"),
});

const seriesQuerySchema = z.object({
  symbol: z.string().min(2).max(20).transform((value) => value.toUpperCase()).optional(),
  symbols: z.string().max(500).optional(),
  timeframe: z.enum(["1M", "1W", "D1", "H4"]).optional(),
});

const quoteQuerySchema = z.object({
  symbols: z.string().max(500).optional(),
});

const rrBacktestQuerySchema = z.object({
  symbols: z.string().max(500).optional(),
  timeframes: z.string().max(20).default("1M,1W"),
  limit: z.coerce.number().int().min(5).max(120).default(60),
});

function signed(payload) {
  return {
    data: payload,
    signature: evidenceSigner.sign(payload),
    algorithm: evidenceSigner.algorithm,
    keyId: evidenceSigner.keyId,
    issuedAt: new Date().toISOString(),
  };
}

function sendSigned(request, response, payload) {
  const etag = evidenceEtag(payload, evidenceSigner.keyId);
  response.setHeader("ETag", etag);
  response.setHeader("X-Calculation-Version", CALCULATION_VERSION);
  response.setHeader("X-Evidence-Key-Id", evidenceSigner.keyId);
  if (request.headers["if-none-match"] === etag) return response.status(304).end();
  return response.json(signed(payload));
}

function setRuntimeCacheHeader(response, state) {
  response.setHeader("X-Runtime-Cache", state);
  if (runtimeCache.enabled) response.setHeader("X-Redis-Cache", state);
}

function cacheTtlSeconds(name, redisDefault, localDefault = redisDefault) {
  const configured = process.env[`${name}_CACHE_TTL_SECONDS`];
  if (configured) return Math.max(1, Number(configured));
  return runtimeCache.localHotCache ? localDefault : redisDefault;
}

function requireApiAccess(request, response, next) {
  if (validBearerToken(request.headers.authorization, apiToken)) {
    if (apiToken) {
      request.userSession = { sub: "service-token", tier: "admin", entitlements: ["*"], serviceBypass: true };
      request.userSessionSource = "bearer";
    }
    return next();
  }
  const cookies = parseCookies(request.headers.cookie);
  const userPayload = verifyUserSession(cookies[userCookieName] ?? "", request);
  if (userPayload) {
    request.userSession = userPayload;
    request.userSessionSource = "cookie";
    return next();
  }
  const adminPayload = verifyAdminSession(cookies[adminCookieName] ?? "", request);
  if (adminPayload) {
    request.adminSession = adminPayload;
    request.adminSessionSource = "cookie";
    request.userSession = { sub: adminPayload.sub, tier: "admin", entitlements: ["*"], adminBypass: true };
    request.userSessionSource = "admin-cookie";
    return next();
  }
  response.setHeader("WWW-Authenticate", "Bearer");
  return response.status(401).json({ error: "api_unauthorized" });
}

function requireServiceToken(request, response, next) {
  if (apiToken && validBearerToken(request.headers.authorization, apiToken)) {
    request.userSession = { sub: "service-token", tier: "admin", entitlements: ["*"], serviceBypass: true };
    request.userSessionSource = "bearer";
    return next();
  }
  void appendSecurityAudit({ action: "internal.service.denied", actor: "anonymous", outcome: "denied", details: { reason: "service_token_required", path: request.path }, request });
  response.setHeader("WWW-Authenticate", "Bearer");
  return response.status(401).json({ error: "service_token_required" });
}

function requireUdfAccess(request, response, next) {
  if (!production || publicUdfEnabled) return next();
  if (validBearerToken(request.headers.authorization, apiToken) && apiToken) return next();
  const cookies = parseCookies(request.headers.cookie);
  if (verifyUserSession(cookies[userCookieName] ?? "", request) || verifyAdminSession(cookies[adminCookieName] ?? "", request)) return next();
  void appendSecurityAudit({ action: "udf.access.denied", actor: "anonymous", outcome: "denied", details: { reason: "udf_auth_required" }, request });
  response.setHeader("WWW-Authenticate", "Bearer");
  return response.status(401).json({ error: "udf_auth_required" });
}

function currentOperationalStatus() {
  const providerStatus = snapshots.provider.status();
  return { providerStatus, ...operationalStatus(providerBootstrap.bootstrap.status, providerStatus) };
}

function authHardeningStatus() {
  return {
    adminSessionTtlSeconds,
    userSessionTtlSeconds,
    adminSecretRequired: production,
    adminSecretConfigured: Boolean(process.env.SIGNALEDGE_ADMIN_SESSION_SECRET) || !production,
    adminPasswordFallbackAllowed: false,
    adminMfaConfigured: Boolean(process.env.SIGNALEDGE_ADMIN_TOTP_SECRET),
    oidcTrustedProxyEnabled,
    sessionBindingRequired,
    sessionBindingMode: sessionIpBinding ? "ua+ip" : "ua",
    activationRateLimitPerMinute: 5,
    adminLoginRateLimitPerMinute: 10,
    issuedAccessCodeEntropyBits: 96,
    trustProxyEnabled,
    trustProxyHops: trustProxyEnabled ? trustProxyHops : 0,
    publicUdfEnabled,
  };
}

function requestAuditMeta(request) {
  const ip = requestIp(request);
  return {
    requestId: request.res?.getHeader?.("X-Request-Id") ?? null,
    ipHash: hmacDigest(ip)?.slice(0, 24) ?? null,
    userAgent: String(request.get?.("user-agent") ?? "").slice(0, 180) || null,
    route: request.route?.path ?? request.path ?? null,
    method: request.method ?? null,
  };
}

async function auditStats() {
  return { ...(await securityAuditStore.stats()), sinks: securityAuditSinkStatus };
}

async function appendSecurityAudit({ action, actor = "system", subject = null, outcome = "success", details = {}, request = null }) {
  try {
    await securityAuditStore.append({
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      action,
      actor,
      subject,
      outcome,
      details,
      request: request ? requestAuditMeta(request) : null,
    });
  } catch (error) {
    logger.warn({ event: "security_audit_append_failed", action, message: error.message });
  }
}

function isMarketDataUnavailable(error) {
  return /market_data_unavailable|market_data_circuit_open|equity_market_data_unavailable|crypto_market_data_unavailable|provider_cache_miss|insufficient_rows|_unavailable:|fetch failed|ENOTFOUND|ECONNRESET|ETIMEDOUT/i.test(error?.message ?? "");
}

function marketDataUnavailable(response, symbol, timeframe, error) {
  return response.status(503).json({
    error: "market_data_unavailable",
    symbol,
    timeframe,
    reason: error?.message ?? "market_data_unavailable",
  });
}

function canAccessSymbolMarket(request, meta) {
  if (request.userSession?.serviceBypass) return true;
  const entitlements = request.userSession?.entitlements ?? [];
  if (meta.market === "CRYPTO") return entitlements.includes("crypto_universe") || entitlements.includes("admin_console");
  return entitlements.includes("vn_universe") || entitlements.includes("admin_console");
}

function symbolMarketForbidden(response, meta) {
  return response.status(403).json({
    error: "market_entitlement_required",
    symbol: meta.symbol,
    entitlement: meta.market === "CRYPTO" ? "crypto_universe" : "vn_universe",
  });
}

function udfTimeframe(resolution) {
  const normalized = String(resolution ?? "").toUpperCase();
  if (["M", "1M"].includes(normalized)) return "1M";
  if (["W", "1W"].includes(normalized)) return "1W";
  if (["D", "1D"].includes(normalized)) return "D1";
  if (["240", "4H", "H4"].includes(normalized)) return "H4";
  return null;
}

function normalizeUdfSymbol(value) {
  const raw = String(value ?? "").trim().toUpperCase();
  const withoutExchange = raw.includes(":") ? raw.split(":").at(-1) : raw;
  return withoutExchange.split("~")[0];
}

function findUdfMeta(value) {
  const symbol = normalizeUdfSymbol(value);
  return listSymbolMeta().find((meta) => meta.symbol === symbol) ?? null;
}

function udfTicker(meta) {
  return `${meta.venue}:${meta.symbol}`;
}

function udfSymbolInfo(meta) {
  const cryptoMarket = meta.market === "CRYPTO";
  return {
    name: meta.symbol,
    ticker: udfTicker(meta),
    full_name: udfTicker(meta),
    description: meta.symbol,
    type: cryptoMarket ? "crypto" : "stock",
    exchange: meta.venue,
    listed_exchange: meta.venue,
    session: cryptoMarket ? "24x7" : "0900-1500",
    timezone: cryptoMarket ? "Etc/UTC" : "Asia/Ho_Chi_Minh",
    minmov: 1,
    pricescale: cryptoMarket ? 100000 : 100,
    has_intraday: true,
    has_daily: true,
    has_weekly_and_monthly: true,
    supported_resolutions: ["240", "1D", "1W", "1M"],
    intraday_multipliers: ["240"],
    volume_precision: 0,
    data_status: cryptoMarket ? "streaming" : "delayed_streaming",
  };
}

function udfHistoryPayload(rows) {
  if (!rows.length) return { s: "no_data" };
  return {
    s: "ok",
    t: rows.map((row) => row.time),
    o: rows.map((row) => row.open),
    h: rows.map((row) => row.high),
    l: rows.map((row) => row.low),
    c: rows.map((row) => row.close),
    v: rows.map((row) => row.volume),
  };
}

const subscriptionActivationSchema = z.object({
  accessCode: z.string().max(120).optional(),
  requestedTier: z.enum(["free", "pro", "admin"]).default("free"),
});

const adminLoginSchema = z.object({
  username: z.string().min(1).max(80),
  password: z.string().min(1).max(160),
  mfaCode: z.string().max(32).optional().default(""),
});

const adminUserSchema = z.object({
  displayName: z.string().min(2).max(120),
  email: z.string().email().max(180).optional().or(z.literal("")),
  tier: z.enum(["free", "pro", "admin"]),
  brokerCode: z.string().max(80).optional().default(""),
  note: z.string().max(300).optional().default(""),
});

function publicAdminUser(user) {
  const { accessCode, ...safe } = user;
  return { ...safe, accessCodePreview: accessCode ? `${accessCode.slice(0, 4)}…${accessCode.slice(-3)}` : null };
}

function adminSessionSecret() {
  return resolveAdminSessionSecret(process.env, { production });
}

function requestIp(request) {
  if (trustProxyEnabled) {
    const forwarded = String(request.get?.("x-forwarded-for") ?? "").split(",")[0].trim();
    return request.ips?.[0] || forwarded || request.ip || request.socket?.remoteAddress || "";
  }
  return request.ip || request.socket?.remoteAddress || "";
}

function hmacDigest(value) {
  return value ? crypto.createHmac("sha256", adminSessionSecret()).update(String(value)).digest("hex").slice(0, 32) : null;
}

function sessionFingerprint(request) {
  if (!request) return null;
  return {
    uaHash: hmacDigest(String(request.get?.("user-agent") ?? "").slice(0, 240)),
    ipHash: sessionIpBinding ? hmacDigest(requestIp(request)) : null,
    mode: sessionIpBinding ? "ua+ip" : "ua",
  };
}

function sessionFingerprintMatches(payload, request) {
  if (!request) return true;
  if (!payload?.fp) return !sessionBindingRequired;
  const expected = sessionFingerprint(request);
  if (payload.fp.uaHash && expected.uaHash && payload.fp.uaHash !== expected.uaHash) return false;
  if (sessionIpBinding && payload.fp.ipHash && expected.ipHash && payload.fp.ipHash !== expected.ipHash) return false;
  return true;
}

function parseCookies(header = "") {
  return Object.fromEntries(String(header).split(";").map((part) => {
    const [name, ...rest] = part.trim().split("=");
    if (!name) return null;
    return [decodeURIComponent(name), decodeURIComponent(rest.join("="))];
  }).filter(Boolean));
}

function cookieParts({ httpOnly = false, maxAge = adminSessionTtlSeconds, sameSite = "Strict" } = {}) {
  return [
    "Path=/",
    `Max-Age=${Math.max(0, Math.floor(maxAge))}`,
    `SameSite=${sameSite}`,
    secureCookies ? "Secure" : "",
    httpOnly ? "HttpOnly" : "",
  ].filter(Boolean);
}

function setCookie(response, name, value, options = {}) {
  response.append("Set-Cookie", `${encodeURIComponent(name)}=${encodeURIComponent(value)}; ${cookieParts(options).join("; ")}`);
}

function clearCookie(response, name, options = {}) {
  setCookie(response, name, "", { ...options, maxAge: 0 });
}

function base64urlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signAdminSession(profile, request = null) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const payload = {
    sub: profile.username ?? "admin",
    tier: "admin",
    iat: nowSeconds,
    exp: nowSeconds + adminSessionTtlSeconds,
    fp: sessionFingerprint(request),
  };
  const body = base64urlJson(payload);
  const signature = crypto.createHmac("sha256", adminSessionSecret()).update(body).digest("base64url");
  return `${body}.${signature}`;
}

function signUserSession(profile, request = null) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const payload = {
    sub: profile.userId ?? `local-${profile.tier ?? "free"}`,
    tier: profile.tier ?? "free",
    entitlements: Array.isArray(profile.entitlements) ? profile.entitlements : [],
    iat: nowSeconds,
    exp: nowSeconds + userSessionTtlSeconds,
    fp: sessionFingerprint(request),
  };
  const body = base64urlJson(payload);
  const signature = crypto.createHmac("sha256", adminSessionSecret()).update(body).digest("base64url");
  return `${body}.${signature}`;
}

function verifySignedSession(token = "", request = null) {
  const [body, signature] = String(token).split(".");
  if (!body || !signature) return null;
  const expected = crypto.createHmac("sha256", adminSessionSecret()).update(body).digest("base64url");
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(actualBuffer, expectedBuffer)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!payload.tier || payload.exp < Math.floor(Date.now() / 1000)) return null;
    if (!sessionFingerprintMatches(payload, request)) return null;
    return payload;
  } catch {
    return null;
  }
}

function verifyAdminSession(token = "", request = null) {
  const payload = verifySignedSession(token, request);
  if (!payload || payload.tier !== "admin") return null;
  return payload;
}

function verifyUserSession(token = "", request = null) {
  const payload = verifySignedSession(token, request);
  if (!payload || !payload.tier || payload.exp < Math.floor(Date.now() / 1000)) return null;
  return payload;
}

function requireAdminSession(request, response, next) {
  const oidcProfile = oidcHeaderIdentity(request);
  if (oidcProfile?.tier === "admin") {
    request.adminSession = { sub: oidcProfile.username, tier: "admin", authMode: "oidc-gateway" };
    request.adminSessionSource = "oidc";
    return next();
  }
  const header = request.get("authorization") ?? "";
  const bearerToken = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  const cookies = parseCookies(request.headers.cookie);
  const cookieToken = cookies[adminCookieName] ?? "";
  const token = bearerToken || cookieToken;
  const payload = verifyAdminSession(token, request);
  if (!payload) {
    void appendSecurityAudit({ action: "admin.session.denied", actor: "anonymous", outcome: "denied", details: { reason: "admin_session_required" }, request });
    return response.status(401).json({ error: "admin_session_required" });
  }
  request.adminSession = payload;
  request.adminSessionSource = bearerToken ? "bearer" : "cookie";
  return next();
}

function requireAdminCsrf(request, response, next) {
  if (request.adminSessionSource === "bearer" || request.adminSessionSource === "oidc") return next();
  const cookies = parseCookies(request.headers.cookie);
  const cookieToken = cookies[adminCsrfCookieName] ?? "";
  const headerToken = request.get("x-csrf-token") ?? "";
  const expected = Buffer.from(cookieToken);
  const actual = Buffer.from(headerToken);
  if (!expected.length || expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    void appendSecurityAudit({ action: "admin.csrf.denied", actor: request.adminSession?.sub ?? "admin", outcome: "denied", details: { reason: "admin_csrf_required" }, request });
    return response.status(403).json({ error: "admin_csrf_required" });
  }
  return next();
}

function issueAdminCookies(response, profile, request) {
  const sessionToken = signAdminSession(profile, request);
  const csrfToken = crypto.randomBytes(32).toString("base64url");
  setCookie(response, adminCookieName, sessionToken, { httpOnly: true });
  setCookie(response, adminCsrfCookieName, csrfToken, { httpOnly: false });
  return csrfToken;
}

function clearAdminCookies(response) {
  clearCookie(response, adminCookieName, { httpOnly: true });
  clearCookie(response, adminCsrfCookieName, { httpOnly: false });
}

function issueUserCookies(response, profile, request) {
  const sessionToken = signUserSession(profile, request);
  const csrfToken = crypto.randomBytes(32).toString("base64url");
  setCookie(response, userCookieName, sessionToken, { httpOnly: true, maxAge: userSessionTtlSeconds });
  setCookie(response, userCsrfCookieName, csrfToken, { httpOnly: false, maxAge: userSessionTtlSeconds });
  return csrfToken;
}

function clearUserCookies(response) {
  clearCookie(response, userCookieName, { httpOnly: true });
  clearCookie(response, userCsrfCookieName, { httpOnly: false });
}

function csrfMatches(request, cookieName) {
  const cookies = parseCookies(request.headers.cookie);
  const cookieToken = cookies[cookieName] ?? "";
  const headerToken = request.get("x-csrf-token") ?? "";
  const expected = Buffer.from(cookieToken);
  const actual = Buffer.from(headerToken);
  return expected.length > 0 && expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function trustedProxySecretMatches(request) {
  if (!oidcTrustedProxyEnabled) return false;
  if (!oidcTrustedProxySecret) return false;
  const supplied = request.get("x-signaledge-proxy-secret") ?? "";
  const expected = Buffer.from(oidcTrustedProxySecret);
  const actual = Buffer.from(supplied);
  return expected.length > 0 && expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function oidcHeaderIdentity(request) {
  if (!trustedProxySecretMatches(request)) return null;
  const email = String(request.get(oidcEmailHeader) ?? "").trim().toLowerCase();
  if (!email || !email.includes("@")) return null;
  const roles = String(request.get(oidcRolesHeader) ?? "")
    .split(/[,\s]+/)
    .map((role) => role.trim())
    .filter(Boolean);
  const tier = roles.includes(oidcAdminRole) ? "admin" : roles.includes(oidcProRole) ? "pro" : "free";
  const profile = createSubscriptionProfile(tier, {
    userId: `oidc:${email}`,
    username: email,
    displayName: email,
    brokerCodeStatus: "oidc_verified",
    authMode: "oidc-gateway",
  });
  return profile ? { ...profile, roles } : null;
}

function requireUserAccess(entitlement = "app_access") {
  return (request, response, next) => {
    if (request.userSession) {
      const entitlements = Array.isArray(request.userSession.entitlements) ? request.userSession.entitlements : [];
      if (!entitlements.includes(entitlement) && !entitlements.includes("admin_console") && !entitlements.includes("*")) {
        void appendSecurityAudit({ action: "user.entitlement.denied", actor: request.userSession.sub, subject: request.userSession.tier, outcome: "denied", details: { entitlement, source: request.userSessionSource ?? "middleware" }, request });
        return response.status(403).json({ error: "entitlement_required", entitlement });
      }
      return next();
    }
    const oidcProfile = oidcHeaderIdentity(request);
    if (oidcProfile) {
      const payload = {
        sub: oidcProfile.userId,
        tier: oidcProfile.tier,
        entitlements: oidcProfile.entitlements,
        authMode: "oidc-gateway",
      };
      const entitlements = payload.entitlements ?? [];
      if (!entitlements.includes(entitlement) && !entitlements.includes("admin_console") && !entitlements.includes("*")) {
        void appendSecurityAudit({ action: "user.entitlement.denied", actor: payload.sub, subject: payload.tier, outcome: "denied", details: { entitlement, authMode: "oidc-gateway" }, request });
        return response.status(403).json({ error: "entitlement_required", entitlement });
      }
      request.userSession = payload;
      request.userSessionSource = "oidc";
      return next();
    }
    const cookies = parseCookies(request.headers.cookie);
    const payload = verifyUserSession(cookies[userCookieName] ?? "", request);
    if (!payload && !apiToken) {
      request.userSession = { sub: "dev-open", tier: "admin", entitlements: ["*"], serviceBypass: true };
      return next();
    }
    if (!payload) {
      void appendSecurityAudit({ action: "user.session.denied", actor: "anonymous", outcome: "denied", details: { reason: "user_session_required", entitlement }, request });
      return response.status(401).json({ error: "user_session_required" });
    }
    const entitlements = Array.isArray(payload.entitlements) ? payload.entitlements : [];
    if (!entitlements.includes(entitlement) && !entitlements.includes("admin_console") && !entitlements.includes("*")) {
      void appendSecurityAudit({ action: "user.entitlement.denied", actor: payload.sub, subject: payload.tier, outcome: "denied", details: { entitlement }, request });
      return response.status(403).json({ error: "entitlement_required", entitlement });
    }
    request.userSession = payload;
    return next();
  };
}

function requireUserCsrf(request, response, next) {
  if (request.userSession?.serviceBypass || request.userSessionSource === "oidc") return next();
  if (!csrfMatches(request, userCsrfCookieName)) {
    void appendSecurityAudit({ action: "user.csrf.denied", actor: request.userSession?.sub ?? "unknown", outcome: "denied", details: { reason: "user_csrf_required" }, request });
    return response.status(403).json({ error: "user_csrf_required" });
  }
  return next();
}

function activateIssuedUser({ accessCode = "", requestedTier = "free" } = {}) {
  const supplied = String(accessCode || "").trim();
  if (!supplied) return null;
  const state = adminUserStore.current();
  const user = state.users.find((item) => item.status === "active" && item.tier === requestedTier && item.accessCode === supplied);
  if (!user) return null;
  return createSubscriptionProfile(user.tier, {
    userId: user.id,
    displayName: user.displayName,
    email: user.email || null,
    brokerCodeStatus: user.brokerCode ? "verified" : ["free", "admin"].includes(user.tier) ? "not_required" : "pending_verification",
    issuedByAdmin: true,
    issuedAt: user.createdAt,
  });
}

async function migrateIssuedUserTiers() {
  const state = adminUserStore.current();
  const users = state.users ?? [];
  let changed = false;
  const migrated = users.map((user) => {
    if (!["signal", "desk"].includes(user.tier)) return user;
    changed = true;
    return {
      ...user,
      tier: "pro",
      tierName: getSubscriptionTier("pro")?.name ?? "SignalEdge Pro",
      note: [user.note, `Migrated from ${user.tier} to pro`].filter(Boolean).join(" | "),
      updatedAt: new Date().toISOString(),
    };
  });
  if (!changed) return;
  await adminUserStore.save({
    users: migrated,
    audit: [{ id: crypto.randomUUID(), action: "migrate_tier_model", targetId: "all", tier: "pro", actor: "system", at: new Date().toISOString() }, ...(state.audit ?? [])].slice(0, 1000),
  });
}

async function createIssuedUser(input, actor = "admin") {
  const tier = getSubscriptionTier(input.tier);
  if (!tier) throw new Error("unknown_subscription_tier");
  const state = adminUserStore.current();
  const now = new Date().toISOString();
  const accessCode = createIssuedAccessCode(input.tier);
  const user = {
    id: crypto.randomUUID(),
    displayName: input.displayName,
    email: input.email || "",
    tier: tier.id,
    tierName: tier.name,
    brokerCode: input.brokerCode || "",
    note: input.note || "",
    status: "active",
    accessCode,
    createdAt: now,
    createdBy: actor,
    updatedAt: now,
  };
  const nextState = {
    users: [user, ...(state.users ?? [])].slice(0, 5000),
    audit: [{ id: crypto.randomUUID(), action: "create_user", targetId: user.id, tier: user.tier, actor, at: now }, ...(state.audit ?? [])].slice(0, 1000),
  };
  await adminUserStore.save(nextState);
  return user;
}

app.get("/api/health/live", (_request, response) => response.json({
  status: "alive",
  service: "scanner-core",
  calculationVersion: CALCULATION_VERSION,
  serverTime: new Date().toISOString(),
  uptimeSeconds: runtimeMetrics.snapshot().uptimeSeconds,
}));

app.get("/api/evidence/public-key", (_request, response) => {
  response.setHeader("Cache-Control", "public, max-age=300, must-revalidate");
  return response.json({ algorithm: evidenceSigner.algorithm, keyId: evidenceSigner.keyId, publicKey: evidenceSigner.publicJwk });
});

app.get("/api/health/ready", (_request, response) => {
  const operational = currentOperationalStatus();
  return response.status(operational.ready ? 200 : 503).json({
    status: operational.state,
    ready: operational.ready,
    service: "scanner-core",
    calculationVersion: CALCULATION_VERSION,
    bootstrap: providerBootstrap.bootstrap,
    dataQuality: operational.providerStatus.quality,
    serverTime: new Date().toISOString(),
  });
});

app.get("/api/health", (_request, response) => {
  const operational = currentOperationalStatus();
  return response.json({
    status: operational.state,
    ready: operational.ready,
    service: "scanner-core",
    mode: "closed-candle",
    calculationVersion: CALCULATION_VERSION,
    serverTime: new Date().toISOString(),
    cache: snapshots.stats(operational.providerStatus),
    runtimeCache: runtimeCache.status(),
    persistence: {
      mode: postgresPool ? "postgresql" : "file",
      sharedPersistence: Boolean(postgresPool),
      stateStore: postgresPool ? "signaledge_state" : ".data/*.json",
    },
    operations: operations.stats(),
    bootstrap: providerBootstrap.bootstrap,
  });
});

app.get("/api/metrics", (request, response) => {
  if (!validBearerToken(request.headers.authorization, metricsToken)) {
    response.setHeader("WWW-Authenticate", "Bearer");
    return response.status(401).json({ error: "metrics_unauthorized" });
  }
  return response.json({
  service: "scanner-core",
  calculationVersion: CALCULATION_VERSION,
  runtime: runtimeMetrics.snapshot(),
  cache: snapshots.stats(),
  runtimeCache: runtimeCache.status(),
  persistence: {
    mode: postgresPool ? "postgresql" : "file",
    sharedPersistence: Boolean(postgresPool),
  },
  operations: operations.stats(),
  observedAt: new Date().toISOString(),
  });
});

app.use("/udf", requireUdfAccess);

app.get("/udf/config", (_request, response) => response.json({
  supports_search: true,
  supports_group_request: false,
  supports_marks: false,
  supports_timescale_marks: false,
  supports_time: true,
  supported_resolutions: ["240", "1D", "1W", "1M"],
  exchanges: [
    { value: "", name: "All", desc: "All exchanges" },
    { value: "HOSE", name: "HOSE", desc: "Ho Chi Minh Stock Exchange" },
    { value: "HNX", name: "HNX", desc: "Hanoi Stock Exchange" },
    { value: "NASDAQ", name: "NASDAQ", desc: "Nasdaq Stock Market" },
    { value: "NYSE", name: "NYSE", desc: "New York Stock Exchange" },
    { value: "BINANCE", name: "BINANCE", desc: "Binance Spot" },
  ],
  symbols_types: [
    { name: "All", value: "" },
    { name: "Stock", value: "stock" },
    { name: "Crypto", value: "crypto" },
  ],
}));

app.get("/udf/search", (request, response) => {
  const query = String(request.query.query ?? "").trim().toUpperCase();
  const exchange = String(request.query.exchange ?? "").trim().toUpperCase();
  const type = String(request.query.type ?? "").trim().toLowerCase();
  const limit = Math.min(50, Math.max(1, Number(request.query.limit ?? 30)));
  const rows = listSymbolMeta()
    .filter((meta) => !query || meta.symbol.includes(query) || udfTicker(meta).includes(query))
    .filter((meta) => !exchange || meta.venue === exchange)
    .filter((meta) => !type || (type === "crypto" ? meta.market === "CRYPTO" : meta.market !== "CRYPTO"))
    .slice(0, limit)
    .map((meta) => ({
      symbol: meta.symbol,
      full_name: udfTicker(meta),
      description: meta.symbol,
      exchange: meta.venue,
      ticker: udfTicker(meta),
      type: meta.market === "CRYPTO" ? "crypto" : "stock",
    }));
  return response.json(rows);
});

app.get("/udf/symbols", (request, response) => {
  const meta = findUdfMeta(request.query.symbol);
  if (!meta) return response.status(404).json({ s: "error", errmsg: "symbol_not_found" });
  return response.json(udfSymbolInfo(meta));
});

app.get("/udf/history", async (request, response) => {
  const meta = findUdfMeta(request.query.symbol);
  const timeframe = udfTimeframe(request.query.resolution);
  if (!meta) return response.json({ s: "error", errmsg: "symbol_not_found" });
  if (!timeframe) return response.json({ s: "error", errmsg: "unsupported_resolution" });
  const to = Number(request.query.to ?? Math.floor(Date.now() / 1000));
  const from = Number(request.query.from ?? 0);
  const countback = Number(request.query.countback ?? 0);
  const count = Math.min(1000, Math.max(1, Number.isFinite(countback) && countback > 0 ? countback : snapshots.requiredRows(meta.symbol, timeframe)));
  const requiredCount = Math.max(count, snapshots.requiredRows(meta.symbol, timeframe));
  try {
    await providerBootstrap.provider.ensureRows?.(meta, timeframe, requiredCount);
    const sourceRows = providerBootstrap.provider.getRows(meta, timeframe, requiredCount);
    const rows = (countback > 0 ? sourceRows.filter((row) => row.time < to).slice(-count) : sourceRows.filter((row) => row.time >= from && row.time < to));
    return response.json(udfHistoryPayload(rows));
  } catch (error) {
    logger.warn({ event: "udf_history_unavailable", symbol: meta.symbol, timeframe, message: error.message });
    return response.json({ s: "no_data" });
  }
});

app.get("/udf/time", (_request, response) => response.type("text/plain").send(String(Math.floor(Date.now() / 1000))));

app.get("/udf/quotes", async (request, response) => {
  const requested = String(request.query.symbols ?? "").split(",").map((symbol) => symbol.trim()).filter(Boolean);
  const metas = requested.map(findUdfMeta).filter(Boolean);
  const quotePayload = await providerBootstrap.provider.getQuotes(metas);
  const quotes = new Map((quotePayload.items ?? []).map((item) => [item.symbol, item]));
  return response.json({
    s: "ok",
    d: requested.map((symbol) => {
      const meta = findUdfMeta(symbol);
      const quote = meta ? quotes.get(meta.symbol) : null;
      if (!meta || !quote) return { s: "error", n: symbol, errmsg: "quote_not_found" };
      return {
        s: "ok",
        n: udfTicker(meta),
        v: {
          ch: quote.absoluteChange ?? null,
          chp: quote.change ?? null,
          short_name: meta.symbol,
          exchange: meta.venue,
          description: quote.companyName ?? meta.symbol,
          lp: quote.price,
          volume: quote.volume ?? null,
        },
      };
    }),
  });
});

app.get("/api/subscription/plans", (_request, response) => response.json(publicSubscriptionPlans()));

app.post("/api/subscription/activate", subscriptionActivationRateLimit, (request, response) => {
  const parsed = subscriptionActivationSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: "invalid_subscription_activation", issues: parsed.error.issues });
  const result = activateSubscription(parsed.data);
  if (!result.ok) {
    const issuedProfile = activateIssuedUser(parsed.data);
    if (!issuedProfile) {
      void appendSecurityAudit({ action: "subscription.activate", actor: "anonymous", subject: parsed.data.requestedTier, outcome: "denied", details: { reason: result.error }, request });
      return response.status(result.status).json({ error: result.error, tier: result.tier });
    }
    const csrfToken = issueUserCookies(response, issuedProfile, request);
    void appendSecurityAudit({ action: "subscription.activate", actor: issuedProfile.userId, subject: issuedProfile.tier, outcome: "success", details: { issuedByAdmin: true }, request });
    return response.status(200).json({ ...issuedProfile, csrfToken, authMode: "user-cookie" });
  }
  const csrfToken = issueUserCookies(response, result.profile, request);
  void appendSecurityAudit({ action: "subscription.activate", actor: result.profile.userId, subject: result.profile.tier, outcome: "success", details: { issuedByAdmin: false }, request });
  return response.status(200).json({ ...result.profile, csrfToken, authMode: "user-cookie" });
});

app.get("/api/subscription/session", (request, response) => {
  const cookies = parseCookies(request.headers.cookie);
  const payload = verifyUserSession(cookies[userCookieName] ?? "", request);
  if (!payload) return response.status(401).json({ error: "user_session_required" });
  return response.json({
    userId: payload.sub,
    tier: payload.tier,
    entitlements: payload.entitlements ?? [],
    status: "active",
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  });
});

app.post("/api/subscription/logout", requireUserAccess("app_access"), requireUserCsrf, (_request, response) => {
  clearUserCookies(response);
  void appendSecurityAudit({ action: "subscription.logout", actor: _request.userSession?.sub ?? "unknown", subject: _request.userSession?.tier ?? null, outcome: "success", request: _request });
  return response.status(200).json({ ok: true });
});

app.post("/api/admin/login", adminLoginRateLimit, (request, response) => {
  const parsed = adminLoginSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: "invalid_admin_login", issues: parsed.error.issues });
  const result = authenticateAdmin(parsed.data);
  if (!result.ok) {
    void appendSecurityAudit({ action: "admin.login", actor: parsed.data.username, outcome: "denied", details: { reason: result.error }, request });
    return response.status(result.status).json({ error: result.error });
  }
  const csrfToken = issueAdminCookies(response, result.profile, request);
  void appendSecurityAudit({ action: "admin.login", actor: result.profile.username, subject: "admin", outcome: "success", request });
  return response.status(200).json({ ...result.profile, csrfToken, authMode: "admin-cookie" });
});

app.post("/api/admin/logout", requireAdminSession, requireAdminCsrf, (_request, response) => {
  clearAdminCookies(response);
  void appendSecurityAudit({ action: "admin.logout", actor: _request.adminSession?.sub ?? "admin", subject: "admin", outcome: "success", request: _request });
  return response.status(200).json({ ok: true });
});

app.get("/api/admin/users", requireAdminSession, (_request, response) => {
  const state = adminUserStore.current();
  return response.json({
    users: (state.users ?? []).map(publicAdminUser),
    total: state.users?.length ?? 0,
    audit: (state.audit ?? []).slice(0, 20),
    checkedAt: new Date().toISOString(),
  });
});

app.post("/api/admin/users", requireAdminSession, requireAdminCsrf, mutationRateLimit, async (request, response) => {
  const parsed = adminUserSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: "invalid_admin_user", issues: parsed.error.issues });
  const user = await createIssuedUser(parsed.data, request.adminSession?.sub || request.headers["x-admin-user"] || "admin");
  await appendSecurityAudit({ action: "admin.user.create", actor: request.adminSession?.sub ?? "admin", subject: user.id, outcome: "success", details: { tier: user.tier, hasBrokerCode: Boolean(user.brokerCode) }, request });
  return response.status(201).json({ user: publicAdminUser(user), accessCode: user.accessCode });
});

app.get("/api/admin/scanner-config", requireAdminSession, (_request, response) => {
  const state = scannerConfigStore.current();
  return response.json({
    config: normalizeScannerConfig(state.config),
    presets: scannerConfigPresets,
    updatedAt: state.updatedAt,
    updatedBy: state.updatedBy,
  });
});

app.get("/api/admin/security-audit", requireAdminSession, async (_request, response) => {
  const limit = Math.min(200, Math.max(1, Number(_request.query.limit ?? 80)));
  return response.json({
    ...(await auditStats()),
    events: await securityAuditStore.list(limit),
    checkedAt: new Date().toISOString(),
  });
});

app.put("/api/admin/scanner-config", requireAdminSession, requireAdminCsrf, mutationRateLimit, async (request, response) => {
  const parsed = scannerConfigSchema.partial().safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: "invalid_scanner_config", issues: parsed.error.issues });
  const config = normalizeScannerConfig({ ...scannerConfigStore.current().config, ...parsed.data });
  const state = { config, updatedAt: new Date().toISOString(), updatedBy: request.adminSession?.sub || request.headers["x-admin-user"] || "admin" };
  await scannerConfigStore.save(state);
  snapshots.setScannerConfig(config);
  await runtimeCache.deletePattern("scanner*").catch(() => 0);
  await appendSecurityAudit({ action: "admin.scanner_config.update", actor: request.adminSession?.sub ?? "admin", subject: "scanner-config", outcome: "success", details: { changedKeys: Object.keys(parsed.data).sort() }, request });
  return response.json({ ...state, cacheInvalidated: true });
});

app.use("/api", requireApiAccess);

const internalTelegramOutcomeJobSchema = z.object({
  reason: z.string().min(1).max(64).default("worker"),
  jobId: z.string().max(160).optional(),
});

app.post("/api/internal/jobs/telegram-outcome-check", requireServiceToken, async (request, response) => {
  const parsed = internalTelegramOutcomeJobSchema.safeParse(request.body ?? {});
  if (!parsed.success) return response.status(400).json({ error: "invalid_internal_job", issues: parsed.error.issues });
  const result = await checkTelegramSignalOutcomes({ reason: parsed.data.reason });
  void appendSecurityAudit({
    action: "internal.job.telegram_outcome_check",
    actor: "service-token",
    subject: parsed.data.jobId ?? "telegram.outcome-check",
    outcome: result?.failed ? "denied" : "success",
    details: result,
    request,
  });
  void realtimeFanout.publish("telegram.outcomes.checked", { jobId: parsed.data.jobId ?? null, ...result });
  return response.json({ job: "telegram.outcome-check", jobId: parsed.data.jobId ?? null, ...result });
});

app.get("/api/system/status", requireUserAccess("security_view"), async (_request, response) => {
  const providerStatus = snapshots.provider.status();
  const status = operationalStatus(providerBootstrap.bootstrap.status, providerStatus).state;
  let scannerDataIntegrity = null;
  try {
    scannerDataIntegrity = snapshots.getScanner(3).dataIntegrity;
  } catch (error) {
    scannerDataIntegrity = { realDataOnly: false, error: String(error.message ?? error).slice(0, 160), checkedAt: new Date().toISOString() };
  }
  return response.json({
    status,
    calculationVersion: CALCULATION_VERSION,
    provider: providerStatus,
    researchEnrichment: {
      vnstock: vnstockSidecar.lastStatus?.value ?? {
        id: vnstockSidecar.id,
        configured: vnstockSidecar.configured(),
        connected: false,
        mode: "research-enrichment",
        executable: false,
        cacheEntries: vnstockSidecar.cache.size,
        checkedAt: null,
      },
    },
    cache: snapshots.stats(providerStatus),
    runtimeCache: runtimeCache.status(),
    persistence: {
      mode: postgresPool ? "postgresql" : "file",
      sharedPersistence: Boolean(postgresPool),
    },
    operations: operations.stats(),
    securityAudit: await auditStats(),
    authHardening: authHardeningStatus(),
    scannerDataIntegrity,
    scale: scaleReadiness(),
    backgroundJobs: backgroundJobs?.status(),
    realtimeFanout: realtimeFanout.status(),
    distributedRateLimit: {
      enabled: rateLimitStores.length > 0,
      stores: rateLimitStores.map((store) => store.status()),
    },
    dataPolicy: dataPolicy(),
    bootstrap: providerBootstrap.bootstrap,
    serverTime: new Date().toISOString(),
  });
});

app.get("/api/events", requireUserAccess("basic_chart"), (request, response) => {
  response.setHeader("Content-Type", "text/event-stream");
  response.setHeader("Cache-Control", "no-cache, no-transform");
  response.setHeader("Connection", "keep-alive");
  response.flushHeaders?.();
  realtimeFanout.addClient(response);
  const keepAlive = setInterval(() => response.write(": keepalive\n\n"), 25_000);
  keepAlive.unref?.();
  request.on("close", () => clearInterval(keepAlive));
});

app.get("/api/ml/status", requireUserAccess("performance_view"), async (_request, response) => {
  const model = inspectMlModelArtifact();
  let runtime = {
    rows: 0,
    probabilitySources: [],
    averageConfidence: 0,
    positiveExpectedR: 0,
    dataRiskRows: 0,
    strongSetups: 0,
    smcConfluenceRows: 0,
    scannerAvailable: false,
  };
  let scannerError = null;
  try {
    const { payload: scanner } = await getCachedScanner(3);
    const rows = (scanner.items ?? []).filter((item) => Number.isFinite(item.ml?.confidence));
    runtime = {
      rows: rows.length,
      probabilitySources: [...new Set(rows.map((item) => item.ml?.probabilitySource).filter(Boolean))].sort(),
      averageConfidence: rows.length ? Math.round(rows.reduce((sum, item) => sum + item.ml.confidence, 0) / rows.length) : 0,
      positiveExpectedR: rows.filter((item) => item.ml.expectedR > 0).length,
      dataRiskRows: rows.filter((item) => item.ml.riskBucket === "DATA_RISK").length,
      strongSetups: rows.filter((item) => item.ml.expectedR > 0 && item.ml.riskBucket !== "DATA_RISK").length,
      smcConfluenceRows: rows.filter((item) => {
        const features = item.ml?.features ?? {};
        return [features.orderBlockAligned, features.freshBosAligned, features.fairValueGapAligned, features.liquiditySweepAligned, features.spartanAligned]
          .filter((value) => value === 1).length >= 3;
      }).length,
      scannerAvailable: true,
    };
  } catch (error) {
    scannerError = error.message;
  }
  const productionReady = Boolean(model.loaderActive && model.artifact?.operatingPolicy?.productionReady !== false);
  return response.json({
    status: productionReady ? "production" : model.configured ? "research_blocked" : "baseline",
    featureVersion: ML_FEATURE_VERSION,
    model,
    runtime,
    scannerError,
    recommendation: productionReady
      ? "trained artifact is active as a decision-support layer"
      : model.configured
        ? "keep rules-calibrated scorer active; review artifact warnings and validation metrics before promotion"
        : "no artifact configured; rules-calibrated scorer is active",
    checkedAt: new Date().toISOString(),
  });
});

app.get("/api/ml/evaluation", requireUserAccess("performance_view"), (_request, response) => {
  try {
    const report = JSON.parse(fs.readFileSync(mlEvaluationReportPath, "utf8"));
    return response.json({
      status: "available",
      path: path.basename(mlEvaluationReportPath),
      generatedAt: report.generatedAt ?? null,
      settings: report.settings ?? null,
      samples: report.samples ?? null,
      summary: report.summary ?? null,
      evaluatedSymbols: report.evaluatedSymbols ?? 0,
      failedSymbols: report.failedSymbols ?? 0,
      caveats: report.caveats ?? [],
      checkedAt: new Date().toISOString(),
    });
  } catch (error) {
    return response.json({
      status: "missing",
      path: path.basename(mlEvaluationReportPath),
      reason: error.code ?? error.name ?? "read_failed",
      summary: null,
      checkedAt: new Date().toISOString(),
    });
  }
});

function simulateRrTrades(analysis, timeframe) {
  const rows = analysis?.rows ?? [];
  const atrValues = analysis?.atrValues ?? [];
  const ema20 = analysis?.ema20 ?? [];
  const ema50 = analysis?.ema50 ?? [];
  const config = analysis?.scannerConfig ?? {};
  const stopMultiplier = Number.isFinite(config.riskAtrStopMultiplier) ? config.riskAtrStopMultiplier : 1.5;
  const tpMultiplier = Number.isFinite(config.riskTp1AtrMultiplier) ? config.riskTp1AtrMultiplier : 2.4;
  const horizon = timeframe === "1M" ? 4 : 8;
  const stride = timeframe === "1M" ? 1 : 2;
  const trades = [];
  for (let index = 50; index < rows.length - horizon; index += stride) {
    const entry = rows[index]?.close;
    const atr = atrValues[index];
    if (!Number.isFinite(entry) || !Number.isFinite(atr) || atr <= 0 || !Number.isFinite(ema20[index]) || !Number.isFinite(ema50[index])) continue;
    const direction = ema20[index] >= ema50[index] ? "bull" : "bear";
    const side = direction === "bear" ? -1 : 1;
    const stop = entry - side * atr * stopMultiplier;
    const target = entry + side * atr * tpMultiplier;
    let outcomeR = 0;
    for (let next = index + 1; next <= index + horizon && next < rows.length; next += 1) {
      const candle = rows[next];
      const stopHit = direction === "bear" ? candle.high >= stop : candle.low <= stop;
      const targetHit = direction === "bear" ? candle.low <= target : candle.high >= target;
      if (stopHit && targetHit) {
        outcomeR = -1;
        break;
      }
      if (targetHit) {
        outcomeR = tpMultiplier / stopMultiplier;
        break;
      }
      if (stopHit) {
        outcomeR = -1;
        break;
      }
      if (next === index + horizon) {
        outcomeR = direction === "bear"
          ? (entry - candle.close) / Math.max(Math.abs(entry - stop), 0.00001)
          : (candle.close - entry) / Math.max(Math.abs(entry - stop), 0.00001);
      }
    }
    trades.push({ outcomeR, direction });
  }
  return trades;
}

function summarizeRrBacktest(symbol, timeframe, analysis) {
  const trades = simulateRrTrades(analysis, timeframe);
  const wins = trades.filter((item) => item.outcomeR > 0).length;
  const losses = trades.filter((item) => item.outcomeR < 0).length;
  const grossWinR = trades.filter((item) => item.outcomeR > 0).reduce((sum, item) => sum + item.outcomeR, 0);
  const grossLossR = trades.filter((item) => item.outcomeR < 0).reduce((sum, item) => sum + item.outcomeR, 0);
  const avgR = trades.length ? trades.reduce((sum, item) => sum + item.outcomeR, 0) / trades.length : 0;
  return {
    symbol,
    timeframe,
    trades: trades.length,
    wins,
    losses,
    winRate: trades.length ? Math.round(wins / trades.length * 100) : 0,
    avgR: Number(avgR.toFixed(3)),
    grossWinR: Number(grossWinR.toFixed(3)),
    grossLossR: Number(grossLossR.toFixed(3)),
    profitFactor: grossLossR ? Number((grossWinR / Math.abs(grossLossR)).toFixed(2)) : null,
    direction: analysis?.score?.direction ?? null,
    score: analysis?.score?.total ?? null,
  };
}

app.get("/api/ml/rr-backtest", requireUserAccess("performance_view"), async (request, response) => {
  const parsed = rrBacktestQuerySchema.safeParse(request.query);
  if (!parsed.success) return response.status(400).json({ error: "invalid_query", issues: parsed.error.issues });
  const requestedSymbols = parsed.data.symbols
    ? new Set(parsed.data.symbols.split(",").map((symbol) => symbol.trim().toUpperCase()).filter(Boolean))
    : null;
  const requestedTimeframes = parsed.data.timeframes.split(",").map((item) => item.trim()).filter((item) => ["1M", "1W"].includes(item));
  const timeframes = requestedTimeframes.length ? requestedTimeframes : ["1M", "1W"];
  const metas = (requestedSymbols ? listSymbolMeta().filter((meta) => requestedSymbols.has(meta.symbol)) : listSymbolMeta()).slice(0, parsed.data.limit);
  const items = [];
  const failures = [];
  for (const meta of metas) {
    if (!canAccessSymbolMarket(request, meta)) continue;
    for (const timeframe of timeframes) {
      try {
        await ensureChartRows(meta, timeframe);
        const analysis = snapshots.getAnalysis(meta.symbol, timeframe, 3);
        items.push(summarizeRrBacktest(meta.symbol, timeframe, analysis));
      } catch (error) {
        failures.push({ symbol: meta.symbol, timeframe, reason: String(error.message ?? error).slice(0, 120) });
      }
    }
  }
  const totalTrades = items.reduce((sum, item) => sum + item.trades, 0);
  const wins = items.reduce((sum, item) => sum + item.wins, 0);
  const grossWinR = items.reduce((sum, item) => sum + item.grossWinR, 0);
  const grossLossR = items.reduce((sum, item) => sum + item.grossLossR, 0);
  return response.json({
    status: "available",
    policy: "HTF EMA20/50 direction, ATR stop, TP1 target, closed candles only",
    timeframes,
    items,
    failures: failures.slice(0, 40),
    summary: {
      symbols: metas.length,
      totalTrades,
      winRate: totalTrades ? Math.round(wins / totalTrades * 100) : 0,
      avgR: totalTrades ? Number((items.reduce((sum, item) => sum + item.avgR * item.trades, 0) / totalTrades).toFixed(3)) : 0,
      profitFactor: grossLossR ? Number((grossWinR / Math.abs(grossLossR)).toFixed(2)) : null,
      failures: failures.length,
    },
    checkedAt: new Date().toISOString(),
  });
});

app.get("/api/insight/vnstock/:symbol", requireUserAccess("basic_chart"), async (request, response) => {
  const symbol = String(request.params.symbol ?? "").toUpperCase();
  const meta = getSymbolMeta(symbol);
  if (!meta?.symbol) return response.status(404).json({ error: "symbol_not_found" });
  if (meta.market === "CRYPTO") return response.status(400).json({ error: "vnstock_only_supports_vietnam_instruments" });
  try {
    const payload = await vnstockSidecar.getEnrichment(meta.symbol);
    return response.json({ ...payload, market: meta.market, venue: meta.venue });
  } catch (error) {
    return response.status(503).json({
      error: "vnstock_research_enrichment_unavailable",
      symbol: meta.symbol,
      reason: error.message,
      source: vnstockSidecar.id,
      executable: false,
    });
  }
});

app.get("/api/market-insight/enrichment", requireUserAccess("basic_chart"), async (request, response) => {
  try {
    const force = request.query.force === "true";
    const payload = await marketInsightEnrichment.getEnrichment({ force });
    return sendSigned(request, response, payload);
  } catch (error) {
    return response.status(503).json({
      error: "market_insight_enrichment_unavailable",
      reason: String(error.message ?? error).slice(0, 160),
      source: marketInsightEnrichment.id,
      executable: false,
    });
  }
});

app.get("/api/data/series", requireUserAccess("basic_chart"), (request, response) => {
  const parsed = seriesQuerySchema.safeParse(request.query);
  if (!parsed.success) return response.status(400).json({ error: "invalid_query", issues: parsed.error.issues });
  const requested = parsed.data.symbols
    ? new Set(parsed.data.symbols.split(",").map((symbol) => symbol.trim().toUpperCase()).filter(Boolean))
    : parsed.data.symbol ? new Set([parsed.data.symbol]) : null;
  const symbols = requested
    ? listSymbolMeta().filter((meta) => requested.has(meta.symbol))
    : listSymbolMeta();
  if (requested && symbols.length !== requested.size) return response.status(404).json({ error: "symbol_not_found" });
  const timeframes = parsed.data.timeframe ? [parsed.data.timeframe] : ["D1", "H4"];
  const provider = providerBootstrap.provider;
  const items = provider.seriesStatuses?.(symbols, timeframes)
    ?? symbols.flatMap((meta) => timeframes.map((timeframe) => ({
      symbol: meta.symbol,
      market: meta.market,
      timeframe,
      provider: provider.id,
      source: provider.sourceFor?.(meta, timeframe) ?? provider.id,
      executable: provider.isExecutable?.(meta, timeframe) ?? false,
    })));
  return response.json({ items, total: items.length, bootstrap: providerBootstrap.bootstrap.status, checkedAt: new Date().toISOString() });
});

app.get("/api/data/diagnostics", requireUserAccess("security_view"), async (request, response) => {
  const parsed = quoteQuerySchema.safeParse(request.query);
  if (!parsed.success) return response.status(400).json({ error: "invalid_query", issues: parsed.error.issues });
  const requested = parsed.data.symbols
    ? new Set(parsed.data.symbols.split(",").map((symbol) => symbol.trim().toUpperCase()).filter(Boolean))
    : null;
  const symbols = requested ? listSymbolMeta().filter((meta) => requested.has(meta.symbol)) : listSymbolMeta();
  if (requested && symbols.length !== requested.size) return response.status(404).json({ error: "symbol_not_found" });
  const cacheKey = `diagnostics:${symbols.map((meta) => meta.symbol).sort().join(",") || "all"}`;
  const cached = await runtimeCache.getJson(cacheKey);
  if (cached) {
    setRuntimeCacheHeader(response, "HIT");
    return response.json(cached);
  }
  const timeframes = ["1M", "1W", "D1", "H4"];
  const provider = providerBootstrap.provider;
  const series = provider.seriesStatuses?.(symbols, timeframes) ?? [];
  const seriesSummary = timeframes.map((timeframe) => {
    const rows = series.filter((item) => item.timeframe === timeframe);
    return {
      timeframe,
      total: rows.length,
      live: rows.filter((item) => item.live).length,
      executable: rows.filter((item) => item.executable).length,
      unavailable: rows.filter((item) => !item.live).length,
    };
  });
  const seriesBySymbol = new Map();
  for (const item of series) {
    const rows = seriesBySymbol.get(item.symbol) ?? [];
    rows.push(item);
    seriesBySymbol.set(item.symbol, rows);
  }
  const eligibilityRows = symbols.map((meta) => {
    const rows = seriesBySymbol.get(meta.symbol) ?? [];
    const h4Status = provider.seriesStatus?.(meta, "H4");
    const required = h4Status?.required ?? rows;
    const missing = required.find((item) => !item.live);
    return {
      symbol: meta.symbol,
      market: meta.market,
      eligible: Boolean(h4Status?.executable ?? provider.isExecutable?.(meta, "H4")),
      blockedTimeframe: missing?.timeframe ?? null,
      reason: missing?.error?.message ?? missing?.state ?? null,
      source: rows.find((item) => item.live)?.source ?? null,
      fallbackPolicy: h4Status?.fallbackPolicy ?? "unknown",
    };
  });
  const eligibilitySummary = Object.fromEntries(["CRYPTO", "VN30", "MIDCAP", "VN_INDEX"].map((market) => {
    const rows = eligibilityRows.filter((item) => item.market === market);
    return [market, {
      total: rows.length,
      eligible: rows.filter((item) => item.eligible).length,
      blocked: rows.filter((item) => !item.eligible).length,
    }];
  }));
  const fallbackSummary = Object.fromEntries(["CRYPTO", "VN30", "MIDCAP", "VN_INDEX"].map((market) => {
    const rows = eligibilityRows.filter((item) => item.market === market && item.fallbackPolicy === "weekly-htf-fallback");
    return [market, rows.length];
  }));
  const quotes = await provider.getQuotes(symbols);
  const researchEnrichment = {
    vnstock: await vnstockSidecar.status().catch((error) => ({
      id: vnstockSidecar.id,
      configured: vnstockSidecar.configured(),
      connected: false,
      mode: "research-enrichment",
      executable: false,
      error: error.message,
      cacheEntries: vnstockSidecar.cache.size,
      checkedAt: new Date().toISOString(),
    })),
    marketInsight: await marketInsightEnrichment.status(),
  };
  const payload = {
    status: operationalStatus(providerBootstrap.bootstrap.status, provider.status()).state,
    provider: provider.status(),
    researchEnrichment,
    seriesSummary,
    eligibilitySummary,
    fallbackSummary,
    eligibleSymbols: eligibilityRows.filter((item) => item.eligible).map((item) => item.symbol),
    blockedExamples: eligibilityRows.filter((item) => !item.eligible).slice(0, 30),
    quoteSummary: {
      requested: symbols.length,
      returned: quotes.items?.length ?? 0,
      indices: quotes.indices?.length ?? 0,
      providers: quotes.providers ?? {},
      sources: [...new Set((quotes.items ?? []).map((item) => item.source).filter(Boolean))],
    },
    dataPolicy: dataPolicy(),
    bootstrap: providerBootstrap.bootstrap.status,
    checkedAt: new Date().toISOString(),
  };
  await runtimeCache.setJson(cacheKey, payload, cacheTtlSeconds("DIAGNOSTICS", 5, 12));
  setRuntimeCacheHeader(response, "MISS");
  return response.json(payload);
});

app.get("/api/quotes", requireUserAccess("basic_chart"), async (request, response) => {
  const parsed = quoteQuerySchema.safeParse(request.query);
  if (!parsed.success) return response.status(400).json({ error: "invalid_query", issues: parsed.error.issues });
  const requested = parsed.data.symbols
    ? new Set(parsed.data.symbols.split(",").map((symbol) => symbol.trim().toUpperCase()).filter(Boolean))
    : null;
  const symbols = requested ? listSymbolMeta().filter((meta) => requested.has(meta.symbol)) : listSymbolMeta();
  if (requested && symbols.length !== requested.size) return response.status(404).json({ error: "symbol_not_found" });
  response.setHeader("Cache-Control", "private, no-cache");
  const cacheKey = `quotes:${symbols.map((meta) => meta.symbol).sort().join(",") || "all"}`;
  const cached = await runtimeCache.getJson(cacheKey);
  if (cached) {
    setRuntimeCacheHeader(response, "HIT");
    return sendSigned(request, response, cached);
  }
  const quotePayload = await providerBootstrap.provider.getQuotes(symbols);
  const metaBySymbol = new Map(symbols.map((meta) => [meta.symbol, meta]));
  quotePayload.items = (quotePayload.items ?? []).map((item) => {
    const meta = metaBySymbol.get(item.symbol);
    return meta ? { ...item, venue: meta.venue, market: meta.market } : item;
  });
  await runtimeCache.setJson(cacheKey, quotePayload, cacheTtlSeconds("QUOTES", 2, 6));
  setRuntimeCacheHeader(response, "MISS");
  return sendSigned(request, response, quotePayload);
});

app.get("/api/scanner", requireUserAccess("scanner_watch"), async (request, response) => {
  const parsed = querySchema.safeParse(request.query);
  if (!parsed.success) return response.status(400).json({ error: "invalid_query", issues: parsed.error.issues });
  const { payload, cache } = await getCachedScanner(parsed.data.confirmationBars);
  void appendSecurityAudit({
    action: "data.scanner.snapshot",
    actor: request.userSession?.sub ?? "api",
    subject: payload.sync?.snapshotId ?? "scanner",
    outcome: payload.dataIntegrity?.realDataOnly ? "success" : "denied",
    details: {
      confirmationBars: parsed.data.confirmationBars,
      total: payload.total,
      unavailable: payload.unavailable?.length ?? 0,
      fixtureRows: payload.dataIntegrity?.fixtureRows ?? 0,
      syntheticRows: payload.dataIntegrity?.syntheticRows ?? 0,
      realDataOnly: payload.dataIntegrity?.realDataOnly ?? false,
      sourceCounts: payload.dataIntegrity?.sourceCounts ?? {},
      dataStateCounts: payload.dataIntegrity?.dataStateCounts ?? {},
    },
    request,
  });
  setRuntimeCacheHeader(response, cache);
  return sendSigned(request, response, payload);
});

app.get("/api/scanner/preview", requireUserAccess("basic_chart"), async (request, response) => {
  const parsed = querySchema.safeParse(request.query);
  if (!parsed.success) return response.status(400).json({ error: "invalid_query", issues: parsed.error.issues });
  const cacheKey = `scanner-preview:${parsed.data.confirmationBars}:${[...freeScannerPreviewSymbols].sort().join(",")}`;
  const cached = await runtimeCache.getJson(cacheKey);
  if (cached) {
    setRuntimeCacheHeader(response, "HIT");
    return sendSigned(request, response, cached);
  }
  const { payload: scanner } = await getCachedScanner(parsed.data.confirmationBars);
  const items = scanner.items
    .filter((item) => freeScannerPreviewSymbols.has(item.symbol))
    .map((item) => ({
      ...item,
      freePreview: true,
      dataState: item.dataState ?? "FREE_PREVIEW",
      previewLabel: "FREE_SIGNAL_PREVIEW",
    }));
  const unavailable = (scanner.unavailable ?? []).filter((item) => freeScannerPreviewSymbols.has(item.symbol));
  const payload = {
    ...scanner,
    items,
    total: items.length,
    universeTotal: freeScannerPreviewSymbols.size,
    unavailable,
    sync: {
      ...scanner.sync,
      preview: true,
      previewLimit: freeScannerPreviewSymbols.size,
      previewSymbols: [...freeScannerPreviewSymbols],
    },
  };
  await runtimeCache.setJson(cacheKey, payload, cacheTtlSeconds("SCANNER_PREVIEW", 2, 8));
  setRuntimeCacheHeader(response, "MISS");
  return sendSigned(request, response, payload);
});

async function ensureChartRows(meta, timeframe) {
  await providerBootstrap.provider.ensureRows?.(meta, timeframe, snapshots.requiredRows(meta.symbol, timeframe));
}

app.get("/api/chart/:symbol", requireUserAccess("basic_chart"), async (request, response) => {
  const parsed = querySchema.safeParse(request.query);
  if (!parsed.success) return response.status(400).json({ error: "invalid_query", issues: parsed.error.issues });
  const meta = getSymbolMeta(request.params.symbol.toUpperCase());
  if (meta.symbol !== request.params.symbol.toUpperCase()) return response.status(404).json({ error: "symbol_not_found" });
  if (!canAccessSymbolMarket(request, meta)) return symbolMarketForbidden(response, meta);
  try {
    const revision = providerBootstrap.provider.getRevision?.() ?? 0;
    const cacheKey = `chart:${meta.symbol}:${parsed.data.timeframe}:${parsed.data.confirmationBars}:${revision}`;
    const cached = await runtimeCache.getJson(cacheKey);
    if (cached) {
      setRuntimeCacheHeader(response, "HIT");
      return sendSigned(request, response, cached);
    }
    await ensureChartRows(meta, parsed.data.timeframe);
    const payload = snapshots.getAnalysis(meta.symbol, parsed.data.timeframe, parsed.data.confirmationBars);
    await runtimeCache.setJson(cacheKey, payload, cacheTtlSeconds("CHART", 2, 6));
    setRuntimeCacheHeader(response, "MISS");
    return sendSigned(request, response, payload);
  } catch (error) {
    if (isMarketDataUnavailable(error)) return marketDataUnavailable(response, meta.symbol, parsed.data.timeframe, error);
    throw error;
  }
});

app.get("/api/workspace/:symbol", requireUserAccess("basic_chart"), async (request, response) => {
  const parsed = querySchema.safeParse(request.query);
  if (!parsed.success) return response.status(400).json({ error: "invalid_query", issues: parsed.error.issues });
  const requestedSymbol = request.params.symbol.toUpperCase();
  const meta = getSymbolMeta(requestedSymbol);
  if (meta.symbol !== requestedSymbol) return response.status(404).json({ error: "symbol_not_found" });
  if (!canAccessSymbolMarket(request, meta)) return symbolMarketForbidden(response, meta);
  try {
    const revision = providerBootstrap.provider.getRevision?.() ?? 0;
    const cacheKey = `workspace:${meta.symbol}:${parsed.data.timeframe}:${parsed.data.confirmationBars}:${revision}`;
    const cached = await runtimeCache.getJson(cacheKey);
    if (cached) {
      setRuntimeCacheHeader(response, "HIT");
      return sendSigned(request, response, cached);
    }
    await ensureChartRows(meta, parsed.data.timeframe);
    const { payload: scanner } = await getCachedScanner(parsed.data.confirmationBars);
    const chart = snapshots.getAnalysis(meta.symbol, parsed.data.timeframe, parsed.data.confirmationBars);
    const workspace = buildWorkspaceFromScanner({ scanner, chart });
    await runtimeCache.setJson(cacheKey, workspace, cacheTtlSeconds("WORKSPACE", 2, 6));
    setRuntimeCacheHeader(response, "MISS");
    return sendSigned(request, response, workspace);
  } catch (error) {
    if (isMarketDataUnavailable(error)) return marketDataUnavailable(response, meta.symbol, parsed.data.timeframe, error);
    throw error;
  }
});

app.post("/api/alerts", requireUserAccess("app_alert"), requireUserCsrf, mutationRateLimit, async (request, response) => {
  const schema = z.object({ symbol: z.string().min(2).max(20), mode: z.enum(["confirmed", "watch"]), channels: z.array(z.enum(["app", "email", "telegram"])).min(1) });
  const parsed = schema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: "invalid_alert", issues: parsed.error.issues });
  const policy = parsed.data.mode === "confirmed" ? "ARROW+BOS+ATR+MTF" : "CIRCLE_ONLY_WATCH";
  const result = await operations.createAlert({ policy, ...parsed.data }, request.headers["idempotency-key"]);
  response.setHeader("Idempotency-Replayed", String(result.replayed));
  return response.status(result.replayed ? 200 : 201).json(result.item);
});

app.get("/api/alerts", requireUserAccess("app_alert"), (_request, response) => response.json({ items: operations.listAlerts(), total: operations.listAlerts().length }));

app.delete("/api/alerts/:id", requireUserAccess("app_alert"), requireUserCsrf, mutationRateLimit, async (request, response) => {
  const alert = await operations.disableAlert(request.params.id);
  return alert ? response.json(alert) : response.status(404).json({ error: "alert_not_found" });
});

const aPlusTelegramSchema = z.object({
  symbol: z.string().min(2).max(20).transform((value) => value.toUpperCase()),
  timeframe: z.enum(["1M", "1W", "D1", "H4"]).default("H4"),
  confirmationBars: z.number().int().min(1).max(10).default(3),
  detectedAt: z.number().int().positive().optional(),
});

app.post("/api/notifications/a-plus-telegram", requireUserAccess("telegram_alert"), requireUserCsrf, mutationRateLimit, async (request, response) => {
  const parsed = aPlusTelegramSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: "invalid_a_plus_notification", issues: parsed.error.issues });
  const meta = getSymbolMeta(parsed.data.symbol);
  if (meta.symbol !== parsed.data.symbol) return response.status(404).json({ error: "symbol_not_found" });
  try {
    await ensureChartRows(meta, parsed.data.timeframe);
    const workspace = snapshots.getWorkspace(meta.symbol, parsed.data.timeframe, parsed.data.confirmationBars);
    const row = workspace.selectedScanner;
    if (!row || row.classification !== "A+") {
      return response.status(409).json({ error: "symbol_not_a_plus", symbol: meta.symbol, classification: row?.classification ?? "NONE" });
    }
    const quotePayload = await providerBootstrap.provider.getQuotes([meta]).catch(() => ({ items: [] }));
    const quote = quotePayload.items?.find((item) => item.symbol === meta.symbol) ?? null;
    const key = `${workspace.scanner.sync.snapshotId}:${meta.symbol}:A+`;
    const payload = buildAPlusTelegramPayload({ row, analysis: workspace.chart, quote, snapshotId: workspace.scanner.sync.snapshotId });
    const telegramResult = await telegram.sendAPlus({ key, message: payload.message });
    if (telegramResult.sent) await trackTelegramSignal(payload.plan, key);
    logger.info({ event: "a_plus_telegram_notification", symbol: meta.symbol, sent: telegramResult.sent, reason: telegramResult.reason });
    return response.status(telegramResult.sent ? 201 : 200).json({
      symbol: meta.symbol,
      notification: "telegram",
      ...telegramResult,
      configured: telegram.configured,
      snapshotId: workspace.scanner.sync.snapshotId,
      tracked: telegramResult.sent,
    });
  } catch (error) {
    if (isMarketDataUnavailable(error)) return marketDataUnavailable(response, meta.symbol, parsed.data.timeframe, error);
    logger.error({ event: "a_plus_telegram_failed", symbol: meta.symbol, message: error.message });
    return response.status(502).json({ error: "telegram_notification_failed", message: error.message });
  }
});

const journalSchema = z.object({
  symbol: z.string().min(2).max(20),
  timeframe: z.enum(["1M", "1W", "D1", "H4"]),
  score: z.number().int().min(0).max(100),
  classification: z.enum(["A+", "A", "B", "C"]),
  signal: z.string().min(2).max(40),
  snapshotId: z.string().min(6).max(80).nullable().optional(),
  notes: z.string().max(2000).optional(),
});

app.get("/api/journal", requireUserAccess("journal"), (_request, response) => response.json({ items: operations.listJournal(), total: operations.listJournal().length }));

app.post("/api/journal", requireUserAccess("journal"), requireUserCsrf, mutationRateLimit, async (request, response) => {
  const parsed = journalSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: "invalid_journal_entry", issues: parsed.error.issues });
  const result = await operations.createJournalEntry(parsed.data, request.headers["idempotency-key"]);
  response.setHeader("Idempotency-Replayed", String(result.replayed));
  return response.status(result.replayed ? 200 : 201).json(result.item);
});

app.delete("/api/journal", requireUserAccess("journal"), requireUserCsrf, mutationRateLimit, async (_request, response) => response.json({ removed: await operations.clearJournal() }));

const dist = path.resolve(__dirname, "../dist");
app.use(express.static(dist, {
  immutable: true,
  maxAge: "1y",
  index: false,
  setHeaders: (response, filePath) => {
    if (filePath.includes(`${path.sep}assets${path.sep}`)) {
      response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    }
  },
}));
app.get("/{*path}", (_request, response) => {
  response.setHeader("Cache-Control", "no-cache");
  response.sendFile(path.join(dist, "index.html"));
});
app.use((error, _request, response, next) => {
  if (response.headersSent) return next(error);
  logger.error({ event: "request_failed", requestId: response.getHeader("X-Request-Id"), message: error.message });
  return response.status(500).json({ error: "internal_error", requestId: response.getHeader("X-Request-Id") });
});

const server = app.listen(port, host, () => {
  logger.info({ event: "server_started", host, port, provider: process.env.DATA_PROVIDER ?? "hybrid" });
});

async function shutdown() {
  const forceExit = setTimeout(() => process.exit(1), 5_000);
  forceExit.unref();
  providerBootstrap.provider.stopAutoRefresh?.();
  await operations.flush().catch(() => {});
  await backgroundJobs?.close().catch(() => {});
  await realtimeFanout.close().catch(() => {});
  await Promise.allSettled(rateLimitStores.map((store) => store.close()));
  await runtimeCache.close().catch(() => {});
  await closePostgresPool(postgresPool);
  server.close(() => {
    clearTimeout(forceExit);
    process.exit(0);
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
