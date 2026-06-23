import { performance } from "node:perf_hooks";
import fs from "node:fs/promises";
import path from "node:path";
import { analyzeSymbol } from "../server/engine.js";
import { defaultScannerConfig } from "../server/scanner-config.js";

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

function pct(value) {
  return Number.isFinite(value) ? Number((value * 100).toFixed(2)) : 0;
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
    if (![429, 500, 502, 503].includes(response.status) || attempt === retries) break;
    await wait(retryDelayMs * (attempt + 1));
  }
  throw new Error(`${response?.status ?? "network"}:${response ? await response.text() : "no_response"}`);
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
  if (!futureRows.length || !Number.isFinite(entry) || stopDistance <= 0 || tpDistance <= 0) return { result: "invalid", r: 0 };
  const tp = direction === "bull" ? entry + tpDistance : entry - tpDistance;
  const sl = direction === "bull" ? entry - stopDistance : entry + stopDistance;
  for (const row of futureRows) {
    const hitTp = direction === "bull" ? row.high >= tp : row.low <= tp;
    const hitSl = direction === "bull" ? row.low <= sl : row.high >= sl;
    if (hitTp && hitSl) return { result: "sl", r: -1 };
    if (hitTp) return { result: "tp1", r: tpDistance / stopDistance };
    if (hitSl) return { result: "sl", r: -1 };
  }
  const close = futureRows.at(-1).close;
  const signedMove = direction === "bull" ? close - entry : entry - close;
  return { result: "timeout", r: signedMove / stopDistance };
}

function emptyBucket() {
  return { signals: 0, tp1: 0, sl: 0, timeout: 0, invalid: 0, rSum: 0, scoreSum: 0, mlSum: 0, edgeSum: 0 };
}

function addSignal(bucket, signal) {
  bucket.signals += 1;
  bucket[signal.outcome.result] = (bucket[signal.outcome.result] ?? 0) + 1;
  bucket.rSum += signal.outcome.r;
  bucket.scoreSum += signal.score;
  bucket.mlSum += signal.mlConfidence;
  bucket.edgeSum += signal.edgeScore;
}

function finalize(bucket) {
  return {
    signals: bucket.signals,
    tp1: bucket.tp1,
    sl: bucket.sl,
    timeout: bucket.timeout,
    invalid: bucket.invalid,
    winRateTp1: pct(bucket.signals ? bucket.tp1 / bucket.signals : 0),
    stopRate: pct(bucket.signals ? bucket.sl / bucket.signals : 0),
    timeoutRate: pct(bucket.signals ? bucket.timeout / bucket.signals : 0),
    avgScore: round(bucket.signals ? bucket.scoreSum / bucket.signals : 0, 2),
    avgMl: round(bucket.signals ? bucket.mlSum / bucket.signals : 0, 2),
    avgEdge: round(bucket.signals ? bucket.edgeSum / bucket.signals : 0, 2),
    expectancyR: round(bucket.signals ? bucket.rSum / bucket.signals : 0, 3),
  };
}

function groupOf(market) {
  if (market === "CRYPTO") return "crypto";
  if (market === "VN_INDEX") return "vn_index";
  return "vn_stock";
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
  return {
    source: chartsByTf.H4?.sync?.source,
    rowsByTf: Object.fromEntries(EVALUATION_TIMEFRAMES.map((timeframe) => [timeframe, normalizeRows(chartsByTf[timeframe]?.rows)])),
  };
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

async function evaluateSymbol({ baseUrl, meta, stride, horizon, minRuleScore }) {
  const { rowsByTf, source } = await fetchRowsByTf(baseUrl, meta.symbol);
  const rows = rowsByTf.H4;
  if (rows.length < 140) throw new Error(`insufficient_history:${rows.length}`);
  const rowSource = sourceFor(rowsByTf);
  const signals = [];
  const warmup = Math.min(rows.length - horizon - 1, Math.max(90, Math.floor(rows.length * 0.38)));
  for (let index = warmup; index < rows.length - horizon; index += stride) {
    const asOf = rows[index].time;
    let analysis;
    try {
      analysis = analyzeSymbol(meta, "H4", 3, asOf, rowSource, { config: defaultScannerConfig, allowPartialMtf: false });
    } catch {
      continue;
    }
    const candidate =
      analysis.score.classification === "A+" ||
      analysis.score.classification === "A" ||
      analysis.score.evidence.crystal === "confirmed" ||
      (analysis.score.rawTotal ?? analysis.score.total ?? 0) >= minRuleScore;
    if (!candidate) continue;
    const last = analysis.rows.at(-1);
    const atrValue = analysis.atrValues.at(-1);
    const futureRows = rows.filter((row) => row.time > asOf).slice(0, horizon);
    const outcome = outcomeFor({
      direction: analysis.score.direction,
      entry: last.close,
      stopDistance: atrValue * defaultScannerConfig.riskAtrStopMultiplier,
      tpDistance: atrValue * defaultScannerConfig.riskTp1AtrMultiplier,
      futureRows,
    });
    if (outcome.result === "invalid") continue;
    signals.push({
      symbol: meta.symbol,
      market: meta.market,
      group: groupOf(meta.market),
      asOf,
      source,
      score: analysis.score.total,
      rawScore: analysis.score.rawTotal ?? analysis.score.total,
      classification: analysis.score.classification,
      executable: Boolean(analysis.score.executability?.executable),
      crystal: analysis.score.evidence.crystal,
      aligned: Boolean(analysis.aligned),
      mlConfidence: analysis.ml?.confidence ?? 0,
      expectedR: analysis.ml?.expectedR ?? 0,
      edgeScore: analysis.ml?.edgeScore ?? 0,
      riskBucket: analysis.ml?.riskBucket ?? "UNKNOWN",
      probabilitySource: analysis.ml?.probabilitySource ?? "unknown",
      orderBlockAligned: analysis.ml?.features?.orderBlockAligned === 1,
      freshBosAligned: analysis.ml?.features?.freshBosAligned === 1,
      fairValueGapAligned: analysis.ml?.features?.fairValueGapAligned === 1,
      smcConfluence: [
        analysis.ml?.features?.orderBlockAligned === 1,
        analysis.ml?.features?.freshBosAligned === 1,
        analysis.ml?.features?.fairValueGapAligned === 1,
        analysis.ml?.features?.liquiditySweepAligned === 1,
        analysis.ml?.features?.spartanAligned === 1,
      ].filter(Boolean).length,
      outcome,
    });
  }
  return { symbol: meta.symbol, market: meta.market, rows: rows.length, signals };
}

function summarize(signals, predicate) {
  const buckets = Object.fromEntries(["all", "vn_stock", "vn_index", "crypto"].map((group) => [group, emptyBucket()]));
  for (const signal of signals) {
    if (!predicate(signal)) continue;
    addSignal(buckets.all, signal);
    addSignal(buckets[signal.group], signal);
  }
  return Object.fromEntries(Object.entries(buckets).map(([group, bucket]) => [group, finalize(bucket)]));
}

function summarizeTopN(signals, topN) {
  const selected = [];
  const byTime = new Map();
  for (const signal of signals) {
    const rows = byTime.get(signal.asOf) ?? [];
    rows.push(signal);
    byTime.set(signal.asOf, rows);
  }
  for (const rows of byTime.values()) {
    selected.push(...rows
      .filter((signal) => signal.riskBucket !== "DATA_RISK")
      .sort((left, right) => right.edgeScore - left.edgeScore || right.mlConfidence - left.mlConfidence || right.score - left.score)
      .slice(0, topN));
  }
  return summarize(selected, () => true);
}

function bestVariantSummary(variants) {
  return Object.entries(variants)
    .map(([name, value]) => ({ name, signals: value.all.signals, expectancyR: value.all.expectancyR, winRateTp1: value.all.winRateTp1 }))
    .filter((item) => item.signals > 0)
    .sort((left, right) => right.expectancyR - left.expectancyR || right.signals - left.signals)
    .slice(0, 5);
}

const baseUrl = String(arg("url", "http://127.0.0.1:8787")).replace(/\/$/, "");
const limit = numberArg("limit", 0);
const stride = Math.max(1, numberArg("stride", 8));
const horizon = Math.max(1, numberArg("horizon", 10));
const concurrency = Math.max(1, numberArg("concurrency", 2));
const requestDelayMs = Math.max(0, numberArg("requestDelayMs", 450));
const minRuleScore = Math.max(1, numberArg("minRuleScore", 58));
const topN = Math.max(1, numberArg("topN", 5));
const eligibleOnly = boolArg("eligibleOnly", true);
const out = arg("out", "");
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

const evaluations = await mapLimit(sample, concurrency, requestDelayMs, async (meta) => {
  try {
    return await evaluateSymbol({ baseUrl, meta, stride, horizon, minRuleScore });
  } catch (error) {
    return { symbol: meta.symbol, market: meta.market, error: String(error?.message ?? error), signals: [] };
  }
});

const ok = evaluations.filter((item) => !item.error);
const failed = evaluations.filter((item) => item.error);
const signals = ok.flatMap((item) => item.signals);
const probabilitySources = [...new Set(signals.map((signal) => signal.probabilitySource))].sort();
const variants = {
  ruleCandidates: summarize(signals, () => true),
  executableAPlus: summarize(signals, (signal) => signal.classification === "A+" && signal.executable),
  aWatch: summarize(signals, (signal) => signal.classification === "A"),
  crystalArrow: summarize(signals, (signal) => signal.crystal === "confirmed"),
  mlConfidence60: summarize(signals, (signal) => signal.mlConfidence >= 60 && signal.riskBucket !== "DATA_RISK"),
  mlConfidence70: summarize(signals, (signal) => signal.mlConfidence >= 70 && signal.riskBucket !== "DATA_RISK"),
  mlExpectedRPositive: summarize(signals, (signal) => signal.expectedR > 0 && signal.riskBucket !== "DATA_RISK"),
  mlLowOrMediumRisk: summarize(signals, (signal) => ["LOW", "MEDIUM"].includes(signal.riskBucket)),
  ruleAWithMlPositive: summarize(signals, (signal) => ["A+", "A"].includes(signal.classification) && signal.expectedR > 0 && signal.riskBucket !== "DATA_RISK"),
  smcFvgAligned: summarize(signals, (signal) => signal.fairValueGapAligned && signal.riskBucket !== "DATA_RISK"),
  smcObBosAligned: summarize(signals, (signal) => signal.orderBlockAligned && signal.freshBosAligned && signal.riskBucket !== "DATA_RISK"),
  smcConfluence3: summarize(signals, (signal) => signal.smcConfluence >= 3 && signal.riskBucket !== "DATA_RISK"),
  ruleAWithSmcConfluence: summarize(signals, (signal) => ["A+", "A"].includes(signal.classification) && signal.smcConfluence >= 3 && signal.riskBucket !== "DATA_RISK"),
  topNByMlEdgePerBar: summarizeTopN(signals, topN),
};

const bestVariants = bestVariantSummary(variants);
const ruleExpectancy = variants.ruleCandidates.all.expectancyR;
const bestExpectancy = bestVariants[0]?.expectancyR ?? 0;
const report = {
  generatedAt: new Date().toISOString(),
  baseUrl,
  evaluatedSymbols: ok.length,
  failedSymbols: failed.length,
  failed: failed.slice(0, 20).map(({ symbol, market, error }) => ({ symbol, market, error })),
  settings: { stride, horizon, concurrency, requestDelayMs, limit: limit || "all", minRuleScore, topN, eligibleOnly },
  samples: {
    totalSignals: signals.length,
    probabilitySources,
    modelMode: probabilitySources.includes("trained-artifact") ? "trained-artifact" : "baseline-meta",
  },
  variants,
  summary: {
    bestVariants,
    ruleExpectancyR: ruleExpectancy,
    bestExpectancyR: bestExpectancy,
    bestImprovementR: round(bestExpectancy - ruleExpectancy, 3),
    promotionDecision: probabilitySources.includes("trained-artifact")
      ? "trained artifact evaluated; verify validation and live gates before promotion"
      : "baseline scorer evaluated; use SMC/ML variants as routing filters only",
  },
  elapsedMs: round(performance.now() - startedAt, 2),
  caveats: [
    "Research-only rule-plus-ML ranking evaluation; production scanner gates are unchanged.",
    "Uses closed H4 candles returned by the local API and conservative SL-first same-bar handling.",
    "No fees, tax, slippage, liquidity constraints, or exchange-calendar edge cases are included.",
  ],
};

if (out) {
  await fs.mkdir(path.dirname(path.resolve(out)), { recursive: true });
  await fs.writeFile(out, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

console.log(JSON.stringify({ ...report, out: out || null }, null, 2));
