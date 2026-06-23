import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_TTL_MS = 10 * 60_000;
const DEFAULT_TIMEOUT_MS = 4500;
const DEFAULT_HISTORY_DAYS = 90;

const sources = {
  foreignFlow: "https://24hmoney.vn/indices/vn-index/giao-dich-khoi-ngoai",
  foreignTop: "https://24hmoney.vn/recommend/top-foreign",
  proprietaryFlow: "https://24hmoney.vn/indices/vn-index/giao-dich-tu-doanh",
  proprietaryList: "https://24hmoney.vn/recommend/tu-doanh",
  vietstock: "https://finance.vietstock.vn/",
};

function boolEnv(value, fallback) {
  if (value == null || value === "") return fallback;
  return !["0", "false", "no", "off"].includes(String(value).toLowerCase());
}

function htmlToText(html) {
  return String(html ?? "")
    .replace(/<script[\s\S]*?<\/script>/gi, "\n")
    .replace(/<style[\s\S]*?<\/style>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|td|th|h[1-6]|section|article)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/\s+\n/g, "\n")
    .replace(/\n\s+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function foldText(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

function normalizedLines(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function parseNumber(value) {
  const raw = String(value ?? "").trim();
  if (!raw || raw === "-" || raw === "--") return null;
  let normalized = raw.replace(/[^\d,.\-+]/g, "");
  if (!normalized || normalized === "-" || normalized === "+") return null;
  const hasComma = normalized.includes(",");
  const hasDot = normalized.includes(".");
  if (hasComma && hasDot) normalized = normalized.replaceAll(",", "");
  else if (hasComma) {
    const [, fraction = ""] = normalized.split(",");
    normalized = fraction.length === 3 ? normalized.replaceAll(",", "") : normalized.replace(",", ".");
  }
  const number = Number(normalized.replace(/^\+/, ""));
  return Number.isFinite(number) ? number : null;
}

function matchMetric(text, label) {
  const folded = foldText(text);
  const escaped = foldText(label).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`${escaped}\\s*([+\\-]?[\\d.,]+)`, "i");
  return parseNumber(folded.match(pattern)?.[1]);
}

function matchText(text, pattern) {
  const found = String(text ?? "").match(pattern);
  return found?.[1]?.trim() ?? null;
}

function flowBias(value) {
  if (!Number.isFinite(value)) return "NO FEED";
  if (value > 0) return "NET BUY";
  if (value < 0) return "NET SELL";
  return "NEUTRAL";
}

function flowTone(value) {
  if (!Number.isFinite(value)) return "missing";
  if (value > 0) return "positive";
  if (value < 0) return "negative";
  return "neutral";
}

function isSymbolLine(line) {
  return /^[A-Z][A-Z0-9]{1,9}$/.test(line) && !["HOSE", "HNX", "UPCOM"].includes(line);
}

function isNumericCell(line) {
  return line === "-" || /^[+\-]?\d+(?:[.,]\d+)?$/.test(line);
}

function parseForeignTopRows(html, url) {
  const text = htmlToText(html);
  const compact = foldText(text).replace(/\s+/g, " ");
  const start = compact.search(/Top mua rong\s+Top ban rong\s+Ma\s+KL mua rong\s+Ma\s+KL ban rong/i);
  const tableText = start >= 0 ? compact.slice(start) : compact;
  const rowPattern = /\b([A-Z][A-Z0-9]{1,9})\b\s+([+\-]?\d[\d,.]*)\s+\b([A-Z][A-Z0-9]{1,9})\b\s+([+\-]?\d[\d,.]*)/g;
  const topNetBuy = [];
  const topNetSell = [];
  for (const match of tableText.matchAll(rowPattern)) {
    if (isSymbolLine(match[1])) topNetBuy.push({ symbol: match[1], netVolume: parseNumber(match[2]) });
    if (isSymbolLine(match[3])) topNetSell.push({ symbol: match[3], netVolume: parseNumber(match[4]) });
    if (topNetBuy.length >= 10 && topNetSell.length >= 10) break;
  }
  return {
    source: "24hmoney-research",
    url,
    available: topNetBuy.length > 0 || topNetSell.length > 0,
    unit: "shares",
    topNetBuy: topNetBuy.filter((row) => Number.isFinite(row.netVolume)).slice(0, 10),
    topNetSell: topNetSell.filter((row) => Number.isFinite(row.netVolume)).slice(0, 10),
    note: "Top mua/ban rong khoi ngoai theo khoi luong.",
  };
}

function parseProprietaryRows(text) {
  const compact = foldText(text).replace(/\s+/g, " ");
  const tableOffset = compact.search(/Ma\s+Gia tri mua rong/i);
  const tableText = tableOffset >= 0 ? compact.slice(tableOffset) : compact;
  const rowPattern = /\b([A-Z][A-Z0-9]{1,9})\b\s+(.{0,140}?)\s+(-|[+\-]?\d+(?:[.,]\d+)?)\s+(-|[+\-]?\d+(?:[.,]\d+)?)\s+(-|[+\-]?\d+(?:[.,]\d+)?)(?=\s+\b[A-Z][A-Z0-9]{1,9}\b\s+|\s+Xem\s|$)/g;
  const compactRows = [];
  for (const match of tableText.matchAll(rowPattern)) {
    const symbol = match[1];
    if (!isSymbolLine(symbol)) continue;
    compactRows.push({
      symbol,
      company: match[2].trim().slice(0, 120),
      matchedBillion: parseNumber(match[3]),
      negotiatedBillion: parseNumber(match[4]),
      netBillion: parseNumber(match[5]),
    });
  }

  const lines = normalizedLines(text);
  const foldedLines = lines.map(foldText);
  const headerStart = foldedLines.findIndex((line) => line.includes("Gia tri mua rong (Khop"));
  const start = headerStart >= 0 ? headerStart : Math.max(0, foldedLines.findIndex((line) => line === "Ma"));
  const rows = [];
  for (let index = start + 1; index < lines.length && rows.length < 120; index += 1) {
    const symbol = lines[index];
    if (!isSymbolLine(symbol)) continue;
    let cursor = index + 1;
    const company = lines[cursor] && !isSymbolLine(lines[cursor]) && !isNumericCell(lines[cursor]) ? lines[cursor++] : "";
    const values = [];
    while (cursor < lines.length && values.length < 3) {
      if (isNumericCell(lines[cursor])) values.push(parseNumber(lines[cursor]));
      cursor += 1;
    }
    if (values.length === 3) {
      rows.push({
        symbol,
        company,
        matchedBillion: values[0],
        negotiatedBillion: values[1],
        netBillion: values[2],
      });
      index = cursor - 1;
    }
  }
  return compactRows.length > rows.length ? compactRows : rows;
}

function parseForeignFlow(html, topHtml, url, topUrl) {
  const text = htmlToText(html);
  const netValueBillion = matchMetric(text, "Giá trị Khối ngoại mua/bán ròng (tỷ)");
  const top = topHtml ? parseForeignTopRows(topHtml, topUrl) : null;
  const payload = {
    key: "foreign-flow",
    label: "Khối ngoại",
    source: "24hmoney-research",
    url,
    executable: false,
    usage: "research-enrichment-only",
    available: Number.isFinite(netValueBillion),
    updatedAtText: matchText(text, /Cập nhật lúc:\s*([^\n]+)/i),
    metrics: {
      buyValueBillion: matchMetric(text, "Giá trị Khối ngoại mua (tỷ)"),
      sellValueBillion: matchMetric(text, "Giá trị Khối ngoại bán (tỷ)"),
      netValueBillion,
      buyVolume: matchMetric(text, "KL Khối ngoại mua (CP)"),
      sellVolume: matchMetric(text, "KL Khối ngoại bán (CP)"),
    },
    bias: flowBias(netValueBillion),
    tone: flowTone(netValueBillion),
    topNetBuy: top?.topNetBuy ?? [],
    topNetSell: top?.topNetSell ?? [],
    top,
  };
  payload.note = payload.available ? "Research feed only, khong dung lam dieu kien scan." : "Khong doc duoc so lieu khoi ngoai.";
  return payload;
}

function parseProprietaryFlow(html, listHtml, url, listUrl) {
  const text = htmlToText(html);
  const listText = htmlToText(listHtml);
  const totalNetBillion = matchMetric(text, "Tổng GT mua ròng");
  const rows = parseProprietaryRows(listText);
  const validRows = rows.filter((row) => Number.isFinite(row.netBillion));
  const topNetBuy = validRows.toSorted((left, right) => right.netBillion - left.netBillion).slice(0, 5);
  const topNetSell = validRows.toSorted((left, right) => left.netBillion - right.netBillion).slice(0, 5);
  const payload = {
    key: "proprietary-flow",
    label: "Tự doanh",
    source: "24hmoney-research",
    url,
    listUrl,
    executable: false,
    usage: "research-enrichment-only",
    available: Number.isFinite(totalNetBillion) || validRows.length > 0,
    tradeDateText: matchText(text, /Dữ liệu ngày\s*([^\n]+)/i),
    updatedAtText: matchText(listText, /Cập nhật lúc:\s*([^\n]+)/i) ?? matchText(text, /Cập nhật lúc:\s*([^\n]+)/i),
    metrics: {
      matchedNetBillion: matchMetric(text, "GT mua ròng (Khớp lệnh)"),
      negotiatedNetBillion: matchMetric(text, "GT mua ròng (Thỏa thuận)"),
      totalNetBillion,
    },
    bias: flowBias(totalNetBillion),
    tone: flowTone(totalNetBillion),
    topNetBuy,
    topNetSell,
    rowCount: validRows.length,
  };
  payload.note = payload.available ? "Research feed only, khong dung lam dieu kien scan." : "Khong doc duoc so lieu tu doanh.";
  return payload;
}

function parseVietstock(html, url) {
  const text = htmlToText(html);
  const title = matchText(html, /<title[^>]*>([\s\S]*?)<\/title>/i)?.replace(/\s+/g, " ") ?? "VietstockFinance";
  const available = /Vietstock/i.test(text) || /Dữ liệu tài chính/i.test(text);
  return {
    key: "vietstock-public",
    label: "Vietstock",
    source: "vietstock-public-research",
    url,
    executable: false,
    usage: "research-enrichment-only",
    available,
    title,
    note: available
      ? "Nguon doi chieu cho ban do thi truong, nganh va du lieu nen; can DataFeed neu dua vao san pham online."
      : "Khong ket noi duoc Vietstock public.",
  };
}

function dayKey(nowMs) {
  return new Date(nowMs + 7 * 3600_000).toISOString().slice(0, 10);
}

function finiteOrNull(value) {
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function buildHistorySnapshot(payload, nowMs) {
  return {
    date: dayKey(nowMs),
    fetchedAt: payload.fetchedAt,
    foreignNetBillion: finiteOrNull(payload.foreignFlow?.metrics?.netValueBillion),
    foreignBuyBillion: finiteOrNull(payload.foreignFlow?.metrics?.buyValueBillion),
    foreignSellBillion: finiteOrNull(payload.foreignFlow?.metrics?.sellValueBillion),
    proprietaryNetBillion: finiteOrNull(payload.proprietaryFlow?.metrics?.totalNetBillion),
    proprietaryMatchedBillion: finiteOrNull(payload.proprietaryFlow?.metrics?.matchedNetBillion),
    proprietaryNegotiatedBillion: finiteOrNull(payload.proprietaryFlow?.metrics?.negotiatedNetBillion),
    foreignTopBuy: payload.foreignFlow?.topNetBuy ?? [],
    foreignTopSell: payload.foreignFlow?.topNetSell ?? [],
    proprietaryTopBuy: payload.proprietaryFlow?.topNetBuy ?? [],
    proprietaryTopSell: payload.proprietaryFlow?.topNetSell ?? [],
  };
}

function sumField(rows, field) {
  const values = rows.map((row) => Number(row[field])).filter(Number.isFinite);
  if (!values.length) return null;
  return Number(values.reduce((sum, value) => sum + value, 0).toFixed(2));
}

function aggregateTopRows(snapshots, field, valueKey) {
  const totals = new Map();
  for (const snapshot of snapshots) {
    for (const row of snapshot[field] ?? []) {
      const value = Number(row[valueKey]);
      if (!row.symbol || !Number.isFinite(value)) continue;
      totals.set(row.symbol, (totals.get(row.symbol) ?? 0) + value);
    }
  }
  return [...totals.entries()]
    .map(([symbol, value]) => ({ symbol, [valueKey]: Number(value.toFixed(2)) }))
    .toSorted((left, right) => Math.abs(right[valueKey]) - Math.abs(left[valueKey]))
    .slice(0, 8);
}

function buildHistoryWindows(snapshots, nowMs) {
  const sorted = snapshots.toSorted((left, right) => String(left.date).localeCompare(String(right.date)));
  const current = sorted.at(-1) ?? null;
  const windows = [1, 7, 28].map((days) => {
    const cutoff = dayKey(nowMs - (days - 1) * 86400_000);
    const rows = sorted.filter((snapshot) => snapshot.date >= cutoff).slice(-days);
    return {
      key: `${days}D`,
      days,
      observations: rows.length,
      coverage: `${rows.length}/${days}`,
      startDate: rows[0]?.date ?? null,
      endDate: rows.at(-1)?.date ?? null,
      foreignNetBillion: sumField(rows, "foreignNetBillion"),
      proprietaryNetBillion: sumField(rows, "proprietaryNetBillion"),
      foreignTopBuy: aggregateTopRows(rows, "foreignTopBuy", "netVolume"),
      proprietaryTopBuy: aggregateTopRows(rows, "proprietaryTopBuy", "netBillion"),
    };
  });
  return {
    mode: "daily-snapshot-cache",
    note: "7D/28D dung snapshot hang ngay do SignalEdge luu lai; khong suy dien tu anh chart ngoai.",
    current,
    windows,
    totalSnapshots: sorted.length,
    updatedAt: current?.fetchedAt ?? null,
  };
}

export class MarketInsightEnrichmentClient {
  constructor({
    enabled = boolEnv(process.env.MARKET_INSIGHT_ENRICHMENT_ENABLED, true),
    ttlMs = Number(process.env.MARKET_INSIGHT_ENRICHMENT_TTL_MS ?? DEFAULT_TTL_MS),
    timeoutMs = Number(process.env.MARKET_INSIGHT_ENRICHMENT_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS),
    historyPath = process.env.MARKET_INSIGHT_HISTORY_PATH ?? path.resolve(process.cwd(), ".data/market-insight-history.json"),
    historyDays = Number(process.env.MARKET_INSIGHT_HISTORY_DAYS ?? DEFAULT_HISTORY_DAYS),
    now = () => Date.now(),
    fetchImpl = globalThis.fetch,
  } = {}) {
    this.id = "market-insight-enrichment-v1";
    this.enabled = enabled;
    this.ttlMs = Math.max(60_000, ttlMs);
    this.timeoutMs = Math.max(1000, timeoutMs);
    this.historyPath = historyPath;
    this.historyDays = Math.max(28, historyDays);
    this.now = now;
    this.fetchImpl = fetchImpl;
    this.cache = null;
    this.inflight = null;
  }

  configured() {
    return Boolean(this.enabled && this.fetchImpl);
  }

  async fetchText(url) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(url, {
        signal: controller.signal,
        headers: {
          "User-Agent": "SignalEdge/1.0 research-enrichment",
          Accept: "text/html,application/xhtml+xml",
        },
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`http_${response.status}`);
      return text;
    } finally {
      clearTimeout(timeout);
    }
  }

  async readHistory() {
    try {
      const raw = await fs.readFile(this.historyPath, "utf8");
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed.snapshots) ? parsed.snapshots : [];
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  }

  async updateHistory(payload) {
    const snapshot = buildHistorySnapshot(payload, this.now());
    const existing = await this.readHistory().catch(() => []);
    const snapshots = [...existing.filter((item) => item.date !== snapshot.date), snapshot]
      .toSorted((left, right) => String(left.date).localeCompare(String(right.date)))
      .slice(-this.historyDays);
    await fs.mkdir(path.dirname(this.historyPath), { recursive: true });
    await fs.writeFile(this.historyPath, JSON.stringify({ snapshots, updatedAt: new Date(this.now()).toISOString() }, null, 2));
    return buildHistoryWindows(snapshots, this.now());
  }

  async loadFresh() {
    if (!this.configured()) {
      return {
        id: this.id,
        status: "disabled",
        executable: false,
        usage: "research-enrichment-only",
        sources,
        flows: [],
        issues: ["market_insight_enrichment_disabled"],
        checkedAt: new Date(this.now()).toISOString(),
      };
    }
    const settled = await Promise.allSettled([
      this.fetchText(sources.foreignFlow),
      this.fetchText(sources.foreignTop),
      this.fetchText(sources.proprietaryFlow),
      this.fetchText(sources.proprietaryList),
      this.fetchText(sources.vietstock),
    ]);
    const valueOf = (index) => settled[index].status === "fulfilled" ? settled[index].value : "";
    const errorOf = (index, label) => settled[index].status === "rejected"
      ? `${label}:${String(settled[index].reason?.message ?? settled[index].reason).slice(0, 80)}`
      : null;
    const issues = [
      errorOf(0, "24hmoney_foreign"),
      errorOf(1, "24hmoney_foreign_top"),
      errorOf(2, "24hmoney_proprietary"),
      errorOf(3, "24hmoney_proprietary_list"),
      errorOf(4, "vietstock"),
    ].filter(Boolean);
    const foreignFlow = valueOf(0) ? parseForeignFlow(valueOf(0), valueOf(1), sources.foreignFlow, sources.foreignTop) : null;
    const proprietaryFlow = valueOf(2) || valueOf(3)
      ? parseProprietaryFlow(valueOf(2), valueOf(3), sources.proprietaryFlow, sources.proprietaryList)
      : null;
    const vietstock = valueOf(4) ? parseVietstock(valueOf(4), sources.vietstock) : null;
    const flows = [foreignFlow, proprietaryFlow].filter(Boolean);
    const liveSources = [
      foreignFlow?.available ? "24hmoney-foreign" : null,
      foreignFlow?.top?.available ? "24hmoney-foreign-top" : null,
      proprietaryFlow?.available ? "24hmoney-proprietary" : null,
      vietstock?.available ? "vietstock-public" : null,
    ].filter(Boolean);
    const score = Math.round(liveSources.length / 4 * 100);
    const payload = {
      id: this.id,
      status: liveSources.length >= 2 ? "available" : liveSources.length ? "partial" : "unavailable",
      executable: false,
      usage: "research-enrichment-only",
      policy: "Market Insight la research context rieng; scanner scoring van chi dua vao OHLCV/SMC/ML gated.",
      separation: {
        marketInsight: "context-only",
        scanner: "signal-filter-only",
        coupling: "none",
      },
      confidence: {
        score,
        label: score >= 75 ? "GOOD ENRICHMENT" : score >= 50 ? "PARTIAL ENRICHMENT" : "NO ENRICHMENT",
        liveSources,
      },
      flows,
      foreignFlow,
      proprietaryFlow,
      vietstock,
      sources,
      issues,
      fetchedAt: new Date(this.now()).toISOString(),
      ttlSeconds: Math.round(this.ttlMs / 1000),
    };
    payload.history = await this.updateHistory(payload).catch((error) => ({
      mode: "daily-snapshot-cache",
      error: String(error.message ?? error).slice(0, 120),
      windows: [],
      totalSnapshots: 0,
    }));
    return payload;
  }

  async getEnrichment({ force = false } = {}) {
    if (!force && this.cache && this.now() - this.cache.observedAtMs < this.ttlMs) return this.cache.value;
    if (this.inflight) return this.inflight;
    this.inflight = this.loadFresh()
      .then((value) => {
        this.cache = { observedAtMs: this.now(), value };
        return value;
      })
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }

  async status() {
    const enrichment = await this.getEnrichment().catch((error) => ({
      id: this.id,
      status: "unavailable",
      executable: false,
      usage: "research-enrichment-only",
      confidence: { score: 0, label: "NO ENRICHMENT", liveSources: [] },
      issues: [String(error.message ?? error).slice(0, 120)],
      fetchedAt: new Date(this.now()).toISOString(),
    }));
    return {
      id: this.id,
      configured: this.configured(),
      connected: enrichment.status !== "unavailable",
      mode: "research-enrichment",
      executable: false,
      status: enrichment.status,
      confidence: enrichment.confidence,
      history: {
        mode: enrichment.history?.mode ?? "daily-snapshot-cache",
        totalSnapshots: enrichment.history?.totalSnapshots ?? 0,
        updatedAt: enrichment.history?.updatedAt ?? null,
      },
      cacheEntries: this.cache ? 1 : 0,
      checkedAt: new Date(this.now()).toISOString(),
    };
  }
}

export const marketInsightEnrichment = new MarketInsightEnrichmentClient();
