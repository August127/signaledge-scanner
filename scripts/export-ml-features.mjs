import fs from "node:fs/promises";

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

function numberArg(name, fallback) {
  const value = Number(arg(name, fallback));
  return Number.isFinite(value) ? value : fallback;
}

async function wait(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function signedJson(url, { retries = 4, retryDelayMs = 1200 } = {}) {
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

function exportRow({ scannerRow, workspace, timeframe }) {
  const analysis = workspace.chart;
  const score = analysis.score ?? {};
  const evidence = score.evidence ?? {};
  const ml = analysis.ml ?? scannerRow.ml ?? {};
  return {
    exportedAt: new Date().toISOString(),
    symbol: scannerRow.symbol,
    market: scannerRow.market,
    venue: scannerRow.venue,
    timeframe,
    snapshotId: analysis.sync?.snapshotId,
    source: analysis.sync?.source,
    score: score.total,
    rawScore: score.rawTotal,
    classification: score.classification,
    direction: score.direction,
    aligned: analysis.aligned,
    mtfComplete: analysis.mtfComplete,
    mtf: analysis.mtf,
    components: score.components,
    evidence: {
      trendAligned: evidence.trendAligned,
      structureAligned: evidence.structureAligned,
      crystal: evidence.crystal,
      barsToConfirm: evidence.barsToConfirm,
      volumePercentile: evidence.volumePercentile,
      atrPercentile: evidence.atrPercentile,
      bodyAtr: evidence.bodyAtr,
      emaSlopeAtr: evidence.emaSlopeAtr,
      retestQuality: evidence.retestQuality,
      rejection: evidence.rejection,
      spartan123: evidence.spartan123,
      liquiditySweep: evidence.liquiditySweep,
    },
    ml: {
      modelVersion: ml.modelVersion,
      confidence: ml.confidence,
      edgeScore: ml.edgeScore,
      expectedR: ml.expectedR,
      riskBucket: ml.riskBucket,
      rr: ml.rr,
      features: ml.features,
    },
  };
}

const baseUrl = String(arg("url", "http://127.0.0.1:8787")).replace(/\/$/, "");
const limit = numberArg("limit", 50);
const delayMs = numberArg("requestDelayMs", 250);
const timeframe = String(arg("timeframe", "H4")).toUpperCase();
const out = arg("out", "");

const scanner = await signedJson(`${baseUrl}/api/scanner?confirmationBars=3`);
const sample = scanner.items
  .filter((item) => item.classification !== "DATA")
  .slice(0, limit > 0 ? limit : scanner.items.length);

const rows = [];
const errors = [];
for (const scannerRow of sample) {
  try {
    const workspace = await signedJson(`${baseUrl}/api/workspace/${scannerRow.symbol}?timeframe=${timeframe}&confirmationBars=3`);
    if (workspace.chart?.sync?.executionBlocked) throw new Error("execution_blocked");
    rows.push(exportRow({ scannerRow, workspace, timeframe }));
  } catch (error) {
    errors.push({ symbol: scannerRow.symbol, error: String(error?.message ?? error) });
  }
  if (delayMs) await wait(delayMs);
}

const content = rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : "");
if (out) await fs.writeFile(out, content, "utf8");
else process.stdout.write(content);

process.stderr.write(JSON.stringify({
  exported: rows.length,
  failed: errors.length,
  errors: errors.slice(0, 20),
  out: out || "stdout",
}, null, 2));
process.stderr.write("\n");
