import { extractMlFeatureVector } from "./ml-features.js";
import { loadMlModelArtifact, predictMlProbability } from "./ml-model.js";

const MODEL_VERSION = "meta-scorer-v0.1";

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const round = (value, digits = 2) => Number.isFinite(value) ? Number(value.toFixed(digits)) : 0;

function sigmoid(value) {
  return 1 / (1 + Math.exp(-value));
}

function factor(label, impact, detail) {
  return { label, impact, detail };
}

function mtfScore(mtf = [], direction, policy = null) {
  const requiredTimeframes = policy?.requiredTimeframes ?? mtf.map((item) => item.timeframe);
  const scoped = mtf.filter((item) => requiredTimeframes.includes(item.timeframe));
  const available = scoped.filter((item) => item.available !== false);
  if (!available.length) return { available: 0, aligned: 0, longTermAligned: false, complete: false };
  const aligned = available.filter((item) => item.direction === direction).length;
  const longTerm = scoped.filter((item) => ["1M", "1W"].includes(item.timeframe) && item.available !== false);
  const longTermAligned = longTerm.length > 0 && longTerm.every((item) => item.direction === direction);
  return {
    available: available.length,
    aligned,
    ratio: aligned / available.length,
    longTermAligned,
    complete: policy?.complete ?? available.length === scoped.length,
  };
}

function rrPlan(score, scannerConfig, aligned) {
  const stopMultiplier = Number.isFinite(scannerConfig?.riskAtrStopMultiplier) ? scannerConfig.riskAtrStopMultiplier : 1.5;
  const tp1Multiplier = Number.isFinite(scannerConfig?.riskTp1AtrMultiplier) ? scannerConfig.riskTp1AtrMultiplier : 2.4;
  const baseRR = tp1Multiplier / Math.max(stopMultiplier, 0.00001);
  const highQualityRetest = (score?.evidence?.retestQuality ?? 0) >= 7 && score?.evidence?.structureAligned;
  const strongTrend = aligned && score?.evidence?.trendAligned && score?.evidence?.atrPercentile >= 0.45;
  const suggestedStopAtr = highQualityRetest ? 1.15 : score?.evidence?.rejection ? 1.25 : 1.35;
  const suggestedTp1Atr = strongTrend ? 2.8 : 2.45;
  const suggestedRR = suggestedTp1Atr / suggestedStopAtr;
  return {
    baseRR: round(baseRR, 2),
    suggestedRR: round(suggestedRR, 2),
    suggestedStopAtr: round(suggestedStopAtr, 2),
    suggestedTp1Atr: round(suggestedTp1Atr, 2),
    improvement: round(suggestedRR - baseRR, 2),
  };
}

export function buildMlSignal({ analysis, meta = analysis?.meta, scannerConfig = analysis?.scannerConfig, modelArtifact = loadMlModelArtifact() } = {}) {
  const score = analysis?.score ?? {};
  const evidence = score.evidence ?? {};
  const gates = score.executability?.gates ?? {};
  const mtf = mtfScore(analysis?.mtf, score.direction, analysis?.mtfPolicy);
  const dataRisk = gates.marketData === false || analysis?.mtfComplete === false || !mtf.complete;
  const rr = rrPlan(score, scannerConfig, analysis?.aligned && !dataRisk);
  const featureVector = extractMlFeatureVector({ analysis, meta });

  const volume = clamp(evidence.volumePercentile ?? 0, 0, 1);
  const atr = clamp(evidence.atrPercentile ?? 0, 0, 1);
  const bodyAtr = clamp((evidence.bodyAtr ?? 0) / 1.2, 0, 1);
  const retest = clamp((evidence.retestQuality ?? 0) / 10, 0, 1);
  const rawScore = clamp((score.rawTotal ?? score.total ?? 0) / 100, 0, 1);
  const orderBlockAligned = featureVector.features.orderBlockAligned === 1;
  const freshBosAligned = featureVector.features.freshBosAligned === 1;
  const freshChochAgainstDirection = featureVector.features.freshChochAgainstDirection === 1;
  const fairValueGapAligned = featureVector.features.fairValueGapAligned === 1;
  const moneyFlowAligned = featureVector.features.moneyFlowAligned === 1;
  const hotMoney = clamp(featureVector.features.hotMoney ?? 0, 0, 1);
  const bigBoyFlow = clamp(featureVector.features.bigBoyFlow ?? 0, 0, 1);
  const retailFlow = clamp(featureVector.features.retailFlow ?? 0, 0, 1);
  const logit =
    -1.2 +
    rawScore * 1.35 +
    (evidence.trendAligned ? 0.58 : -0.38) +
    (evidence.structureAligned ? 0.5 : -0.28) +
    (evidence.crystal === "confirmed" ? 0.72 : evidence.crystal === "early" ? 0.08 : -0.42) +
    (analysis?.aligned ? 0.68 : -0.22) +
    (mtf.longTermAligned ? 0.35 : -0.1) +
    (atr - 0.38) * 0.7 +
    (volume - 0.45) * 0.35 +
    (bodyAtr - 0.22) * 0.28 +
    (retest - 0.6) * 0.36 +
    (evidence.rejection ? 0.18 : 0) +
    (orderBlockAligned ? 0.18 : 0) +
    (freshBosAligned ? 0.16 : 0) +
    (freshChochAgainstDirection ? -0.35 : 0) +
    (fairValueGapAligned && (orderBlockAligned || freshBosAligned) ? 0.14 : fairValueGapAligned ? 0.03 : 0) +
    (moneyFlowAligned ? 0.16 : -0.04) +
    (hotMoney - 0.5) * 0.16 +
    (bigBoyFlow - retailFlow) * 0.18 +
    (gates.marketData === false ? -1.2 : 0);

  const rawProbability = clamp(sigmoid(logit), 0.03, 0.94);
  const modelPrediction = predictMlProbability(modelArtifact, featureVector);
  const artifactProbability = modelPrediction?.probability;
  const sourceProbability = Number.isFinite(artifactProbability) ? artifactProbability : rawProbability;
  const probability = dataRisk ? Math.min(sourceProbability, 0.54) : sourceProbability;
  const confidence = Math.round(probability * 100);
  const expectedR = round(probability * rr.baseRR - (1 - probability), 2);
  const edgeScore = Math.round(clamp((confidence * 0.62) + ((expectedR + 1) * 18) + (analysis?.aligned ? 8 : 0), 0, 100));
  const riskBucket = dataRisk
    ? "DATA_RISK"
    : expectedR >= 0.45 && analysis?.aligned
      ? "LOW"
      : expectedR >= 0.1
        ? "MEDIUM"
        : "HIGH";

  const factors = [
    evidence.crystal === "confirmed"
      ? factor("Crystal confirmed", "positive", "Entry has closed-candle confirmation")
      : factor("Crystal not confirmed", "negative", "Wait for arrow before promoting"),
    analysis?.aligned
      ? factor(analysis?.mtfPolicy?.monthlyFallbackToWeekly ? "1W/D1/H4 aligned" : "1M/1W/D1/H4 aligned", "positive", analysis?.mtfPolicy?.monthlyFallbackToWeekly ? "Monthly candle unavailable; weekly regime is used as high-timeframe filter" : "Top-down direction agrees")
      : factor("MTF mixed", "negative", "Long-term or swing context conflicts"),
    evidence.structureAligned
      ? factor("Structure aligned", "positive", "BOS/structure supports the signal")
      : factor("Structure weak", "negative", "Setup lacks strong structural confirmation"),
    orderBlockAligned
      ? factor("Order block aligned", "positive", "Latest valid OB agrees with the signal")
      : factor("Order block not aligned", "neutral", "OB context is absent or not fresh enough"),
    fairValueGapAligned
      ? factor("FVG aligned", "positive", "Unmitigated FVG supports the signal")
      : factor("FVG not aligned", "neutral", "No fresh unmitigated FVG confluence"),
    moneyFlowAligned
      ? factor("MDCX-style flow aligned", "positive", `Hot money ${Math.round(hotMoney * 100)} / Big Boy ${Math.round(bigBoyFlow * 100)}`)
      : factor("MDCX-style flow neutral", "neutral", `Retail pressure ${Math.round(retailFlow * 100)}; source is derived from real OHLCV`),
    atr >= 0.38
      ? factor("Volatility tradable", "positive", "ATR percentile is above production gate")
      : factor("Volatility thin", "negative", "Reward can be capped without range expansion"),
  ];

  const rrAdvice = [
    `Prefer entries near EMA20/retest zone before chasing; target stop ${rr.suggestedStopAtr} ATR.`,
    `Only stretch TP1 to ${rr.suggestedTp1Atr} ATR when high-timeframe context and H4 stay aligned.`,
    "Skip trades where ML expected R is negative or the risk bucket is DATA_RISK.",
  ];

  return {
    modelVersion: modelPrediction?.modelVersion ?? MODEL_VERSION,
    modelType: modelPrediction?.modelType ?? "rules-calibrated-meta-scorer",
    featureVersion: featureVector.featureVersion,
    probabilitySource: modelPrediction ? "trained-artifact" : "rule-calibrated",
    baselineConfidence: Math.round(rawProbability * 100),
    confidence,
    edgeScore,
    expectedR,
    riskBucket,
    rr,
    features: { ...featureVector.features, market: meta?.market ?? "UNKNOWN" },
    factors,
    rrAdvice,
  };
}
