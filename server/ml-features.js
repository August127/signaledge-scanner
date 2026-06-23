import { classifyMlCase } from "./ml-case-library.js";

export const ML_FEATURE_VERSION = "ml-tabular-features-v0.5";

export const ML_FEATURE_NAMES = [
  "scoreTotal",
  "rawScore",
  "structureScore",
  "momentumScore",
  "entryScore",
  "classificationAPlus",
  "classificationA",
  "directionBull",
  "trendAligned",
  "structureAligned",
  "crystalConfirmed",
  "crystalEarly",
  "aligned",
  "mtfComplete",
  "mtfAlignedRatio",
  "longTermAligned",
  "volumePercentile",
  "atrPercentile",
  "bodyAtr",
  "directionalEmaSlopeAtr",
  "retestQuality",
  "rejection",
  "orderBlockAligned",
  "freshBosAligned",
  "freshChochAgainstDirection",
  "structureEventFreshness",
  "fairValueGapAligned",
  "fairValueGapFreshness",
  "fairValueGapAtr",
  "spartanAligned",
  "liquiditySweepAligned",
  "moneyFlowAligned",
  "hotMoney",
  "bigBoyFlow",
  "retailFlow",
  "moneyFlowNet",
  "moneyFlowAccumulation",
  "moneyFlowDistribution",
  "marketCrypto",
  "marketVnStock",
  "marketVnIndex",
];

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const bool = (value) => value ? 1 : 0;
const round = (value, digits = 4) => Number.isFinite(value) ? Number(value.toFixed(digits)) : 0;

function mtfStats(mtf = [], direction, policy = null) {
  const requiredTimeframes = policy?.requiredTimeframes ?? mtf.map((item) => item?.timeframe);
  const scoped = mtf.filter((item) => requiredTimeframes.includes(item?.timeframe));
  const available = scoped.filter((item) => item?.available !== false);
  const aligned = available.filter((item) => item.direction === direction).length;
  const longTerm = scoped.filter((item) => ["1M", "1W"].includes(item?.timeframe) && item.available !== false);
  return {
    complete: policy?.complete ?? (scoped.length > 0 && available.length === scoped.length),
    alignedRatio: available.length ? aligned / available.length : 0,
    longTermAligned: longTerm.length > 0 && longTerm.every((item) => item.direction === direction),
  };
}

function marketFlags(market) {
  return {
    marketCrypto: bool(market === "CRYPTO"),
    marketVnIndex: bool(market === "VN_INDEX"),
    marketVnStock: bool(["VN30", "MIDCAP"].includes(market)),
  };
}

function namedVector(source) {
  const values = {};
  for (const name of ML_FEATURE_NAMES) values[name] = round(finite(source[name]), 5);
  return {
    featureVersion: ML_FEATURE_VERSION,
    names: ML_FEATURE_NAMES,
    values: ML_FEATURE_NAMES.map((name) => values[name]),
    features: values,
  };
}

export function extractMlFeatureVector({ analysis, meta = analysis?.meta } = {}) {
  const score = analysis?.score ?? {};
  const evidence = score.evidence ?? {};
  const direction = score.direction === "bear" ? "bear" : "bull";
  const mtf = mtfStats(analysis?.mtf, direction, analysis?.mtfPolicy);
  const market = meta?.market ?? analysis?.meta?.market ?? "UNKNOWN";
  const spartanAligned = evidence.spartan123 && evidence.spartan123 !== "none" && evidence.spartan123 === direction;
  const liquiditySweepAligned = evidence.liquiditySweep && evidence.liquiditySweep !== "none" && evidence.liquiditySweep === direction;
  const orderBlockAligned = analysis?.orderBlock?.valid && analysis.orderBlock.direction === direction;
  const latestStructure = analysis?.structure?.events?.at?.(-1);
  const lastIndex = Array.isArray(analysis?.rows) ? analysis.rows.length - 1 : null;
  const structureAge = Number.isFinite(lastIndex) && Number.isFinite(latestStructure?.index) ? Math.max(0, lastIndex - latestStructure.index) : 999;
  const structureFreshness = latestStructure ? clamp(1 - structureAge / 60, 0, 1) : 0;
  const freshBosAligned = latestStructure?.type === "BOS" && latestStructure.direction === direction && structureAge <= 45;
  const freshChochAgainstDirection = latestStructure?.type === "CHOCH" && latestStructure.direction !== direction && structureAge <= 45;
  const latestFvg = analysis?.fairValueGaps?.filter?.((zone) => !zone.mitigatedAt)?.at?.(-1);
  const fvgAge = Number.isFinite(lastIndex) && Number.isFinite(latestFvg?.index) ? Math.max(0, lastIndex - latestFvg.index) : 999;
  const fairValueGapAligned = latestFvg?.direction === direction && fvgAge <= 45;
  const fairValueGapFreshness = latestFvg ? clamp(1 - fvgAge / 45, 0, 1) : 0;
  const emaSlope = finite(evidence.emaSlopeAtr);
  const moneyFlowBias = evidence.moneyFlowBias ?? analysis?.moneyFlow?.summary?.bias ?? "neutral";
  const moneyFlowAligned = evidence.moneyFlowAligned ?? (
    direction === "bull"
      ? moneyFlowBias === "accumulation"
      : moneyFlowBias === "distribution"
  );
  const hotMoney = finite(evidence.hotMoney ?? analysis?.moneyFlow?.summary?.hotMoney) / 100;
  const bigBoyFlow = finite(evidence.bigBoy ?? analysis?.moneyFlow?.summary?.bigBoy) / 100;
  const retailFlow = finite(evidence.retailFlow ?? analysis?.moneyFlow?.summary?.retail) / 100;
  const moneyFlowNet = finite(evidence.moneyFlowNet ?? analysis?.moneyFlow?.summary?.net, 50) / 100;
  return namedVector({
    scoreTotal: clamp(finite(score.total) / 100, 0, 1),
    rawScore: clamp(finite(score.rawTotal ?? score.total) / 100, 0, 1),
    structureScore: clamp(finite(score.components?.structure) / 40, 0, 1),
    momentumScore: clamp(finite(score.components?.momentum) / 30, 0, 1),
    entryScore: clamp(finite(score.components?.entry) / 30, 0, 1),
    classificationAPlus: bool(score.classification === "A+"),
    classificationA: bool(score.classification === "A"),
    directionBull: bool(direction === "bull"),
    trendAligned: bool(evidence.trendAligned),
    structureAligned: bool(evidence.structureAligned),
    crystalConfirmed: bool(evidence.crystal === "confirmed"),
    crystalEarly: bool(evidence.crystal === "early"),
    aligned: bool(analysis?.aligned),
    mtfComplete: bool(analysis?.mtfComplete ?? mtf.complete),
    mtfAlignedRatio: clamp(mtf.alignedRatio, 0, 1),
    longTermAligned: bool(mtf.longTermAligned),
    volumePercentile: clamp(finite(evidence.volumePercentile), 0, 1),
    atrPercentile: clamp(finite(evidence.atrPercentile), 0, 1),
    bodyAtr: clamp(finite(evidence.bodyAtr) / 1.5, 0, 2),
    directionalEmaSlopeAtr: clamp(direction === "bull" ? emaSlope : -emaSlope, -4, 4),
    retestQuality: clamp(finite(evidence.retestQuality) / 10, 0, 1),
    rejection: bool(evidence.rejection),
    orderBlockAligned: bool(orderBlockAligned),
    freshBosAligned: bool(freshBosAligned),
    freshChochAgainstDirection: bool(freshChochAgainstDirection),
    structureEventFreshness: structureFreshness,
    fairValueGapAligned: bool(fairValueGapAligned),
    fairValueGapFreshness,
    fairValueGapAtr: clamp(finite(latestFvg?.gapAtr) / 1.5, 0, 2),
    spartanAligned: bool(spartanAligned),
    liquiditySweepAligned: bool(liquiditySweepAligned),
    moneyFlowAligned: bool(moneyFlowAligned),
    hotMoney: clamp(hotMoney, 0, 1),
    bigBoyFlow: clamp(bigBoyFlow, 0, 1),
    retailFlow: clamp(retailFlow, 0, 1),
    moneyFlowNet: clamp(moneyFlowNet, 0, 1),
    moneyFlowAccumulation: bool(moneyFlowBias === "accumulation"),
    moneyFlowDistribution: bool(moneyFlowBias === "distribution"),
    ...marketFlags(market),
  });
}

export function extractMlFeatureVectorFromRow(row = {}) {
  if (row.features && ML_FEATURE_NAMES.every((name) => Number.isFinite(Number(row.features[name])))) {
    return namedVector(row.features);
  }
  const score = {
    total: row.score,
    rawTotal: row.rawScore,
    classification: row.classification,
    direction: row.direction,
    components: row.components,
    evidence: row.evidence,
  };
  return extractMlFeatureVector({
    analysis: {
      score,
      mtf: row.mtf,
      aligned: row.aligned,
      mtfComplete: row.mtfComplete,
      meta: { market: row.market },
    },
    meta: { market: row.market },
  });
}

export function buildMlTrainingRow({ analysis, meta = analysis?.meta, timeframe = analysis?.timeframe, asOf, horizon, outcome, source }) {
  const vector = extractMlFeatureVector({ analysis, meta });
  const caseProfile = classifyMlCase(analysis);
  const labels = outcome ? {
    target: "hitTp1BeforeSlWithin10H4",
    hitTp1BeforeSlWithin10H4: outcome.result === "tp1",
    realizedR10H4: round(outcome.r, 5),
    maxAdverseExcursionR: round(outcome.maxAdverseExcursionR, 5),
    maxFavorableExcursionR: round(outcome.maxFavorableExcursionR, 5),
    outcome: outcome.result,
    horizonH4: horizon,
  } : undefined;
  return {
    exportedAt: new Date().toISOString(),
    featureVersion: ML_FEATURE_VERSION,
    symbol: meta?.symbol,
    market: meta?.market,
    venue: meta?.venue,
    timeframe,
    asOf,
    source,
    score: analysis?.score?.total,
    rawScore: analysis?.score?.rawTotal,
    classification: analysis?.score?.classification,
    direction: analysis?.score?.direction,
    aligned: analysis?.aligned,
    mtfComplete: analysis?.mtfComplete,
    mtf: analysis?.mtf,
    components: analysis?.score?.components,
    evidence: analysis?.score?.evidence,
    moneyFlow: analysis?.moneyFlow ? {
      id: analysis.moneyFlow.id,
      source: analysis.moneyFlow.source,
      executable: analysis.moneyFlow.executable,
      summary: analysis.moneyFlow.summary,
    } : null,
    caseProfile,
    features: vector.features,
    labels,
  };
}
