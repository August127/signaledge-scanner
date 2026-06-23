import { performance } from "node:perf_hooks";

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const token = String(arg("token", process.env.SCANNER_API_TOKEN ?? "")).trim();

async function json(url) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const response = await fetch(url, { headers });
  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { raw: text };
  }
  if (!response.ok) throw new Error(`${response.status}:${text.slice(0, 500)}`);
  return payload.data ?? payload;
}

const baseUrl = String(arg("url", "http://127.0.0.1:8787")).replace(/\/$/, "");
const symbol = String(arg("symbol", "BTCUSDT")).toUpperCase();
const startedAt = performance.now();

const health = await json(`${baseUrl}/api/health`);
const scanner = await json(`${baseUrl}/api/scanner?confirmationBars=3`);
const mlStatus = await json(`${baseUrl}/api/ml/status`);
const mlEvaluation = await json(`${baseUrl}/api/ml/evaluation`);
const diagnostics = await json(`${baseUrl}/api/data/diagnostics`);
const workspace = await json(`${baseUrl}/api/workspace/${symbol}?timeframe=H4&confirmationBars=3`);

const result = {
  baseUrl,
  authenticated: Boolean(token),
  status: health.status,
  ready: health.ready,
  bootstrap: health.bootstrap?.status,
  scanner: {
    total: scanner.total,
    universeTotal: scanner.universeTotal,
    unavailable: scanner.unavailable?.length ?? 0,
    dataQuality: scanner.sync?.dataQuality?.status,
    mlFeatureVersion: scanner.items?.[0]?.ml?.featureVersion ?? null,
  },
  ml: {
    status: mlStatus.status,
    featureVersion: mlStatus.featureVersion,
    mode: mlStatus.model?.mode,
    loaderActive: mlStatus.model?.loaderActive,
    issues: mlStatus.model?.issues ?? [],
    runtimeRows: mlStatus.runtime?.rows ?? 0,
    probabilitySources: mlStatus.runtime?.probabilitySources ?? [],
    smcConfluenceRows: mlStatus.runtime?.smcConfluenceRows ?? 0,
    evaluation: {
      status: mlEvaluation.status,
      generatedAt: mlEvaluation.generatedAt ?? null,
      evaluatedSymbols: mlEvaluation.evaluatedSymbols ?? 0,
      totalSignals: mlEvaluation.samples?.totalSignals ?? 0,
      bestVariant: mlEvaluation.summary?.bestVariants?.[0] ?? null,
    },
  },
  diagnostics: {
    eligibilitySummary: diagnostics.eligibilitySummary,
    researchEnrichment: diagnostics.researchEnrichment,
    blockedExamples: diagnostics.blockedExamples?.slice(0, 8),
  },
  workspace: {
    symbol,
    source: workspace.chart?.sync?.source,
    executionBlocked: workspace.chart?.sync?.executionBlocked,
    fairValueGaps: workspace.chart?.fairValueGaps?.length ?? 0,
    mlFeatureVersion: workspace.chart?.ml?.featureVersion ?? null,
  },
  passed: Boolean(health.ready && scanner.total > 0 && mlStatus.runtime?.rows > 0 && workspace.chart && !workspace.chart.sync?.executionBlocked),
  elapsedMs: Math.round((performance.now() - startedAt) * 100) / 100,
};

console.log(JSON.stringify(result, null, 2));
if (!result.passed) process.exitCode = 1;
