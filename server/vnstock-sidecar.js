const DEFAULT_BASE_URL = "http://127.0.0.1:8501";

function boolEnv(value, fallback) {
  if (value == null || value === "") return fallback;
  return !["0", "false", "no", "off"].includes(String(value).toLowerCase());
}

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function compactObject(value, maxKeys = 24) {
  if (!value || typeof value !== "object") return null;
  return Object.fromEntries(Object.entries(value).slice(0, maxKeys));
}

function normalizePayload(payload) {
  if (payload?.success === false) throw new Error(payload.error ?? "vnstock_sidecar_unsuccessful");
  return payload?.data ?? payload;
}

export class VnstockSidecarClient {
  constructor({
    baseUrl = process.env.VNSTOCK_SIDECAR_URL ?? DEFAULT_BASE_URL,
    enabled = boolEnv(process.env.VNSTOCK_SIDECAR_ENABLED, true),
    timeoutMs = Number(process.env.VNSTOCK_SIDECAR_TIMEOUT_MS ?? 3500),
    ttlMs = Number(process.env.VNSTOCK_SIDECAR_TTL_MS ?? 10 * 60_000),
    statusTtlMs = Number(process.env.VNSTOCK_SIDECAR_STATUS_TTL_MS ?? 30_000),
    now = () => Date.now(),
  } = {}) {
    this.id = "vnstock-research-sidecar-v1";
    this.baseUrl = String(baseUrl).replace(/\/$/, "");
    this.enabled = enabled;
    this.timeoutMs = Math.max(500, timeoutMs);
    this.ttlMs = Math.max(30_000, ttlMs);
    this.statusTtlMs = Math.max(5_000, statusTtlMs);
    this.now = now;
    this.cache = new Map();
    this.inflight = new Map();
    this.lastStatus = null;
  }

  configured() {
    return Boolean(this.enabled && this.baseUrl);
  }

  cacheGet(key) {
    const cached = this.cache.get(key);
    if (!cached || this.now() - cached.fetchedAt > cached.ttlMs) return null;
    return cached.value;
  }

  cacheSet(key, value, ttlMs = this.ttlMs) {
    this.cache.set(key, { value, ttlMs, fetchedAt: this.now() });
    while (this.cache.size > 300) this.cache.delete(this.cache.keys().next().value);
    return value;
  }

  async request(pathname, { ttlMs = this.ttlMs } = {}) {
    if (!this.configured()) throw new Error("vnstock_sidecar_disabled");
    const key = pathname;
    const cached = this.cacheGet(key);
    if (cached) return cached;
    if (this.inflight.has(key)) return this.inflight.get(key);
    const promise = (async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const response = await fetch(`${this.baseUrl}${pathname}`, { signal: controller.signal });
        const text = await response.text();
        let payload;
        try {
          payload = JSON.parse(text);
        } catch {
          payload = { raw: text };
        }
        if (!response.ok) throw new Error(`vnstock_sidecar_http_${response.status}`);
        return this.cacheSet(key, normalizePayload(payload), ttlMs);
      } finally {
        clearTimeout(timeout);
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, promise);
    return promise;
  }

  async status({ force = false } = {}) {
    if (!this.configured()) {
      return {
        id: this.id,
        configured: false,
        connected: false,
        mode: "research-enrichment",
        executable: false,
        baseUrl: this.baseUrl,
        cacheEntries: this.cache.size,
        checkedAt: new Date(this.now()).toISOString(),
      };
    }
    if (!force && this.lastStatus && this.now() - this.lastStatus.observedAtMs < this.statusTtlMs) return this.lastStatus.value;
    const startedAt = this.now();
    try {
      const health = await this.request("/health", { ttlMs: this.statusTtlMs });
      const value = {
        id: this.id,
        configured: true,
        connected: health?.status === "healthy",
        mode: "research-enrichment",
        executable: false,
        baseUrl: this.baseUrl,
        health: compactObject(health),
        cacheEntries: this.cache.size,
        latencyMs: this.now() - startedAt,
        checkedAt: new Date(this.now()).toISOString(),
      };
      this.lastStatus = { observedAtMs: this.now(), value };
      return value;
    } catch (error) {
      const value = {
        id: this.id,
        configured: true,
        connected: false,
        mode: "research-enrichment",
        executable: false,
        baseUrl: this.baseUrl,
        error: error.name === "AbortError" ? "timeout" : String(error.message ?? error).slice(0, 160),
        cacheEntries: this.cache.size,
        latencyMs: this.now() - startedAt,
        checkedAt: new Date(this.now()).toISOString(),
      };
      this.lastStatus = { observedAtMs: this.now(), value };
      return value;
    }
  }

  async getEnrichment(symbol) {
    const normalized = String(symbol ?? "").trim().toUpperCase();
    if (!/^[A-Z0-9]{2,10}$/.test(normalized)) throw new Error("invalid_symbol");
    const [overview, fa, ta, sidecarStatus] = await Promise.allSettled([
      this.request(`/stock/${normalized}/overview`),
      this.request(`/stock/${normalized}/fa/interpret`),
      this.request(`/stock/${normalized}/ta/analyze?period_days=365`),
      this.status(),
    ]);
    const resultOf = (settled) => settled.status === "fulfilled" ? settled.value : null;
    const errorOf = (settled) => settled.status === "rejected" ? String(settled.reason?.message ?? settled.reason).slice(0, 160) : null;
    const data = {
      symbol: normalized,
      source: this.id,
      executable: false,
      usage: "research-enrichment-only",
      status: sidecarStatus.status === "fulfilled" ? sidecarStatus.value : await this.status().catch(() => null),
      overview: resultOf(overview),
      fundamental: resultOf(fa),
      technical: resultOf(ta),
      errors: {
        overview: errorOf(overview),
        fundamental: errorOf(fa),
        technical: errorOf(ta),
      },
      checkedAt: new Date(this.now()).toISOString(),
    };
    data.available = Boolean(data.overview || data.fundamental || data.technical);
    return this.cacheSet(`enrichment:${normalized}`, data);
  }
}

export const vnstockSidecar = new VnstockSidecarClient();
