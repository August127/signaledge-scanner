import fs from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { analyzeSymbol } from "../server/engine.js";
import { defaultScannerConfig } from "../server/scanner-config.js";
import { buildMlTrainingRow } from "../server/ml-features.js";

const EVALUATION_TIMEFRAMES = ["1M", "1W", "D1", "H4"];

function arg(name, fallback) {
  const index = process.argv.lastIndexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

function numberArg(name, fallback) {
  const value = Number(arg(name, fallback));
  return Number.isFinite(value) ? value : fallback;
}

function boolArg(name, fallback) {
  const value = arg(name, String(fallback));
  return !["0", "false", "no", "off"].includes(String(value).toLowerCase());
}

function round(value, digits = 4) {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
}

async function wait(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function signedJson(url, { retries = 5, retryDelayMs = 1400 } = {}) {
  let response;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    response = await fetch(url);
    if (response.ok) {
      const payload = await response.json();
      return payload.data ?? payload;
    }
    if (response.status !== 429 || attempt === retries) break;
    await wait(retryDelayMs * (attempt + 1));
  }
  throw new Error(`${response.status}:${await response.text()}`);
}

function normalizeRows(rows = []) {
  return rows
    .map((row) => ({
      time: Number(row.time),
      open: Number(row.open),
      high: Number(row.high),
      low: Number(row.low),
      close: Number(row.close),
      volume: Number(row.volume ?? 0),
    }))
    .filter((row) => [row.time, row.open, row.high, row.low, row.close, row.volume].every(Number.isFinite))
    .sort((a, b) => a.time - b.time);
}

function sourceFor(rowsByTf) {
  return (_meta, timeframe, count, asOfSeconds) => {
    const rows = rowsByTf[timeframe] ?? [];
    const available = rows.filter((row) => row.time <= asOfSeconds);
    if (available.length < Math.min(count, 80)) throw new Error(`insufficient_${timeframe}_rows:${available.length}`);
    return available.slice(-count);
  };
}

function outcomeFor({ direction, entry, stopDistance, tpDistance, futureRows }) {
  if (!futureRows.length || !Number.isFinite(entry) || stopDistance <= 0 || tpDistance <= 0) {
    return { result: "invalid", r: 0, maxAdverseExcursionR: 0, maxFavorableExcursionR: 0 };
  }
  const tp = direction === "bull" ? entry + tpDistance : entry - tpDistance;
  const sl = direction === "bull" ? entry - stopDistance : entry + stopDistance;
  let maxAdverse = 0;
  let maxFavorable = 0;
  for (const row of futureRows) {
    const adverse = direction === "bull" ? entry - row.low : row.high - entry;
    const favorable = direction === "bull" ? row.high - entry : entry - row.low;
    maxAdverse = Math.max(maxAdverse, adverse / stopDistance);
    maxFavorable = Math.max(maxFavorable, favorable / stopDistance);
    const hitTp = direction === "bull" ? row.high >= tp : row.low <= tp;
    const hitSl = direction === "bull" ? row.low <= sl : row.high >= sl;
    if (hitTp && hitSl) return { result: "sl", r: -1, maxAdverseExcursionR: maxAdverse, maxFavorableExcursionR: maxFavorable };
    if (hitTp) return { result: "tp1", r: tpDistance / stopDistance, maxAdverseExcursionR: maxAdverse, maxFavorableExcursionR: maxFavorable };
    if (hitSl) return { result: "sl", r: -1, maxAdverseExcursionR: maxAdverse, maxFavorableExcursionR: maxFavorable };
  }
  const close = futureRows.at(-1).close;
  const signedMove = direction === "bull" ? close - entry : entry - close;
  return { result: "timeout", r: signedMove / stopDistance, maxAdverseExcursionR: maxAdverse, maxFavorableExcursionR: maxFavorable };
}

function isCandidate(analysis) {
  const score = analysis.score ?? {};
  return score.classification === "A+" ||
    score.classification === "A" ||
    score.evidence?.crystal === "confirmed" ||
    (score.rawTotal ?? score.total ?? 0) >= 58;
}

async function fetchRowsByTf(baseUrl, symbol) {
  const workspaces = await Promise.all(EVALUATION_TIMEFRAMES.map(async (timeframe) => [
    timeframe,
    await signedJson(`${baseUrl}/api/workspace/${symbol}?timeframe=${timeframe}&confirmationBars=3`),
  ]));
  const chartsByTf = Object.fromEntries(workspaces.map(([timeframe, workspace]) => [timeframe, workspace.chart]));
  const blocked = EVALUATION_TIMEFRAMES.find((timeframe) => chartsByTf[timeframe]?.sync?.executionBlocked);
  if (blocked) throw new Error(`execution_blocked:${blocked}`);
  const fixture = EVALUATION_TIMEFRAMES.find((timeframe) => String(chartsByTf[timeframe]?.sync?.source ?? "").includes("fixture"));
  if (fixture) throw new Error(`fixture_source_blocked:${fixture}`);
  const rowsByTf = Object.fromEntries(EVALUATION_TIMEFRAMES.map((timeframe) => [timeframe, normalizeRows(chartsByTf[timeframe]?.rows)]));
  return { rowsByTf, source: chartsByTf.H4?.sync?.source };
}

async function mapLimit(items, limit, delayMs, worker) {
  const results = [];
  let cursor = 0;
  async function run() {
    while (cursor < items.length) {
      const index = cursor++;
      if (delayMs) await wait(delayMs);
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

async function exportSymbol({ baseUrl, meta, stride, horizon, source }) {
  const { rowsByTf, source: dataSource } = await fetchRowsByTf(baseUrl, meta.symbol);
  const rows = rowsByTf.H4;
  if (rows.length < 140) throw new Error(`insufficient_history:${rows.length}`);
  const rowSource = sourceFor(rowsByTf);
  const warmup = Math.min(rows.length - horizon - 1, Math.max(90, Math.floor(rows.length * 0.38)));
  const items = [];
  for (let index = warmup; index < rows.length - horizon; index += stride) {
    const asOf = rows[index].time;
    let analysis;
    try {
      analysis = analyzeSymbol(meta, "H4", 3, asOf, rowSource, { config: defaultScannerConfig, allowPartialMtf: false });
    } catch {
      continue;
    }
    if (!isCandidate(analysis)) continue;
    const last = analysis.rows.at(-1);
    const atrValue = analysis.atrValues.at(-1);
    const outcome = outcomeFor({
      direction: analysis.score.direction,
      entry: last.close,
      stopDistance: atrValue * defaultScannerConfig.riskAtrStopMultiplier,
      tpDistance: atrValue * defaultScannerConfig.riskTp1AtrMultiplier,
      futureRows: rows.filter((row) => row.time > asOf).slice(0, horizon),
    });
    if (outcome.result === "invalid") continue;
    items.push(buildMlTrainingRow({ analysis, meta, timeframe: "H4", asOf, horizon, outcome, source: dataSource ?? source }));
  }
  return { symbol: meta.symbol, market: meta.market, rows: items };
}

const baseUrl = String(arg("url", "http://127.0.0.1:8787")).replace(/\/$/, "");
const out = arg("out", "data/ml-training.jsonl");
const limit = numberArg("limit", 0);
const stride = Math.max(1, numberArg("stride", 8));
const horizon = Math.max(1, numberArg("horizon", 10));
const concurrency = Math.max(1, numberArg("concurrency", 2));
const requestDelayMs = Math.max(0, numberArg("requestDelayMs", 450));
const eligibleOnly = boolArg("eligibleOnly", true);
const startedAt = performance.now();

const scanner = await signedJson(`${baseUrl}/api/scanner?confirmationBars=3`);
let universe = scanner.items
  .map((item) => ({ symbol: item.symbol, venue: item.venue, market: item.market }))
  .filter((item) => ["CRYPTO", "VN30", "MIDCAP", "VN_INDEX"].includes(item.market));
if (eligibleOnly) {
  try {
    const diagnostics = await signedJson(`${baseUrl}/api/data/diagnostics`);
    const eligible = new Set(diagnostics.eligibleSymbols ?? []);
    universe = universe.filter((item) => eligible.has(item.symbol));
  } catch {
    // Older servers do not expose eligibility; fall back to request-time filtering.
  }
}
const sample = limit > 0 ? universe.slice(0, limit) : universe;
const exported = await mapLimit(sample, concurrency, requestDelayMs, async (meta) => {
  try {
    return await exportSymbol({ baseUrl, meta, stride, horizon, source: scanner.sync?.source });
  } catch (error) {
    return { symbol: meta.symbol, market: meta.market, error: String(error?.message ?? error), rows: [] };
  }
});
const rows = exported.flatMap((item) => item.rows);
await fs.mkdir(path.dirname(path.resolve(out)), { recursive: true });
await fs.writeFile(out, rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : ""), "utf8");
const failed = exported.filter((item) => item.error);

console.error(JSON.stringify({
  out,
  rows: rows.length,
  symbols: exported.length - failed.length,
  failedSymbols: failed.length,
  failed: failed.slice(0, 20).map(({ symbol, market, error }) => ({ symbol, market, error })),
  settings: { stride, horizon, concurrency, requestDelayMs, limit: limit || "all", eligibleOnly },
  elapsedMs: round(performance.now() - startedAt, 2),
}, null, 2));
