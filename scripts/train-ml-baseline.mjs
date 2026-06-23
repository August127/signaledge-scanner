import fs from "node:fs/promises";
import path from "node:path";
import { extractMlFeatureVectorFromRow, ML_FEATURE_NAMES, ML_FEATURE_VERSION } from "../server/ml-features.js";

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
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

function round(value, digits = 6) {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
}

function sigmoid(value) {
  return 1 / (1 + Math.exp(-Math.max(-40, Math.min(40, value))));
}

function labelFor(row) {
  const value = row.labels?.hitTp1BeforeSlWithin10H4 ?? row.hitTp1BeforeSlWithin10H4 ?? row.label;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value === 1 || value === "1" || value === "true" || value === "tp1") return 1;
  if (value === 0 || value === "0" || value === "false" || value === "sl" || value === "timeout") return 0;
  return null;
}

async function readJsonl(filePath) {
  const text = await fs.readFile(filePath, "utf8");
  return text.split(/\r?\n/).filter(Boolean).map((line, index) => {
    try {
      return JSON.parse(line);
    } catch (error) {
      throw new Error(`${filePath}:${index + 1}:${error.message}`);
    }
  });
}

function vectorize(row) {
  const vector = extractMlFeatureVectorFromRow(row);
  return vector.values.map((value) => Number.isFinite(value) ? value : 0);
}

function splitRows(rows, validationRatio) {
  const sorted = [...rows].sort((left, right) => {
    const leftParsed = Number.isFinite(Number(left.asOf)) ? Number(left.asOf) : Date.parse(left.exportedAt) / 1000;
    const rightParsed = Number.isFinite(Number(right.asOf)) ? Number(right.asOf) : Date.parse(right.exportedAt) / 1000;
    const leftTime = Number.isFinite(leftParsed) ? leftParsed : 0;
    const rightTime = Number.isFinite(rightParsed) ? rightParsed : 0;
    return leftTime - rightTime;
  });
  const validationSize = Math.max(1, Math.floor(sorted.length * validationRatio));
  return {
    trainRows: sorted.slice(0, Math.max(1, sorted.length - validationSize)),
    validationRows: sorted.slice(Math.max(1, sorted.length - validationSize)),
  };
}

function standardize(samples) {
  const means = Array(ML_FEATURE_NAMES.length).fill(0);
  const scales = Array(ML_FEATURE_NAMES.length).fill(0);
  for (const sample of samples) sample.x.forEach((value, index) => { means[index] += value; });
  means.forEach((sum, index) => { means[index] = sum / Math.max(samples.length, 1); });
  for (const sample of samples) sample.x.forEach((value, index) => { scales[index] += (value - means[index]) ** 2; });
  scales.forEach((sum, index) => {
    const variance = sum / Math.max(samples.length - 1, 1);
    scales[index] = Math.sqrt(variance) || 1;
  });
  const apply = (x) => x.map((value, index) => (value - means[index]) / scales[index]);
  return {
    means,
    scales,
    apply,
    named: {
      mean: Object.fromEntries(ML_FEATURE_NAMES.map((name, index) => [name, round(means[index])])),
      scale: Object.fromEntries(ML_FEATURE_NAMES.map((name, index) => [name, round(scales[index])])),
    },
  };
}

function trainLogistic(samples, { epochs, learningRate, l2 }) {
  const weights = Array(ML_FEATURE_NAMES.length).fill(0);
  let intercept = 0;
  const positives = samples.filter((sample) => sample.y === 1).length;
  const negatives = samples.length - positives;
  const positiveWeight = positives ? samples.length / (2 * positives) : 1;
  const negativeWeight = negatives ? samples.length / (2 * negatives) : 1;
  for (let epoch = 0; epoch < epochs; epoch += 1) {
    const gradient = Array(weights.length).fill(0);
    let interceptGradient = 0;
    for (const sample of samples) {
      const logit = intercept + sample.x.reduce((sum, value, index) => sum + value * weights[index], 0);
      const probability = sigmoid(logit);
      const sampleWeight = sample.y ? positiveWeight : negativeWeight;
      const error = (probability - sample.y) * sampleWeight;
      interceptGradient += error;
      sample.x.forEach((value, index) => { gradient[index] += error * value; });
    }
    intercept -= learningRate * interceptGradient / samples.length;
    for (let index = 0; index < weights.length; index += 1) {
      weights[index] -= learningRate * ((gradient[index] / samples.length) + l2 * weights[index]);
    }
  }
  return { intercept, weights };
}

function scoreSamples(samples, model, probabilityFor = null) {
  const scored = samples.map((sample) => {
    const logit = probabilityFor == null
      ? model.intercept + sample.x.reduce((sum, value, index) => sum + value * model.weights[index], 0)
      : null;
    return { ...sample, probability: probabilityFor == null ? sigmoid(logit) : probabilityFor };
  });
  const epsilon = 1e-9;
  const brier = scored.reduce((sum, sample) => sum + (sample.probability - sample.y) ** 2, 0) / Math.max(scored.length, 1);
  const logLoss = scored.reduce((sum, sample) => {
    const p = Math.max(epsilon, Math.min(1 - epsilon, sample.probability));
    return sum - (sample.y * Math.log(p) + (1 - sample.y) * Math.log(1 - p));
  }, 0) / Math.max(scored.length, 1);
  const accuracy = scored.filter((sample) => (sample.probability >= 0.5 ? 1 : 0) === sample.y).length / Math.max(scored.length, 1);
  const positives = scored.filter((sample) => sample.y === 1);
  const negatives = scored.filter((sample) => sample.y === 0);
  let wins = 0;
  let ties = 0;
  for (const pos of positives) {
    for (const neg of negatives) {
      if (pos.probability > neg.probability) wins += 1;
      else if (pos.probability === neg.probability) ties += 1;
    }
  }
  const auc = positives.length && negatives.length ? (wins + ties * 0.5) / (positives.length * negatives.length) : null;
  return {
    samples: scored.length,
    positives: positives.length,
    negatives: negatives.length,
    positiveRate: round(positives.length / Math.max(scored.length, 1), 4),
    brier: round(brier, 6),
    logLoss: round(logLoss, 6),
    accuracy: round(accuracy, 4),
    auc: round(auc, 4),
  };
}

function scoreConstantSamples(samples, probability) {
  const clamped = Math.max(0.01, Math.min(0.99, probability));
  return scoreSamples(samples, { intercept: 0, weights: [] }, clamped);
}

function sampleDistribution(rows) {
  const groups = {};
  for (const row of rows) {
    const market = row.market ?? "UNKNOWN";
    groups[market] ??= { samples: 0, positives: 0, negatives: 0 };
    groups[market].samples += 1;
    if (labelFor(row)) groups[market].positives += 1;
    else groups[market].negatives += 1;
  }
  return groups;
}

function candidateConfigs({ epochs, learningRate, l2, autoTune }) {
  if (!autoTune) return [{ epochs, learningRate, l2 }];
  const configs = [
    { epochs, learningRate, l2 },
    { epochs: 500, learningRate: 0.04, l2: 0.03 },
    { epochs: 700, learningRate: 0.04, l2: 0.08 },
    { epochs: 900, learningRate: 0.03, l2: 0.12 },
    { epochs: 1200, learningRate: 0.02, l2: 0.2 },
    { epochs: 700, learningRate: 0.08, l2: 0.05 },
  ];
  const seen = new Set();
  return configs.filter((config) => {
    const key = `${config.epochs}:${config.learningRate}:${config.l2}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function compareCandidates(left, right) {
  const leftAuc = left.validation.auc ?? -1;
  const rightAuc = right.validation.auc ?? -1;
  if (leftAuc !== rightAuc) return rightAuc - leftAuc;
  if (left.validation.logLoss !== right.validation.logLoss) return left.validation.logLoss - right.validation.logLoss;
  return left.validation.brier - right.validation.brier;
}

const input = arg("in", "data/ml-training.jsonl");
const out = arg("out", "models/ml-baseline-latest.json");
const epochs = Math.max(10, numberArg("epochs", 700));
const learningRate = Math.max(0.001, numberArg("learningRate", 0.08));
const validationRatio = Math.min(0.45, Math.max(0.1, numberArg("validationRatio", 0.25)));
const l2 = Math.max(0, numberArg("l2", 0.015));
const minRows = Math.max(10, numberArg("minRows", 50));
const minValidationAuc = Math.min(0.9, Math.max(0.5, numberArg("minValidationAuc", 0.55)));
const autoTune = boolArg("autoTune", true);
const marketFilter = String(arg("market", "ALL"))
  .split(",")
  .map((item) => item.trim().toUpperCase())
  .filter(Boolean);
const filterAllMarkets = marketFilter.length === 0 || marketFilter.includes("ALL");

const rawRows = await readJsonl(input);
const filteredRawRows = filterAllMarkets ? rawRows : rawRows.filter((row) => marketFilter.includes(String(row.market ?? "").toUpperCase()));
const rows = filteredRawRows
  .map((row) => ({ row, y: labelFor(row) }))
  .filter((item) => item.y === 0 || item.y === 1)
  .map(({ row, y }) => ({ row, y, x: vectorize(row) }));

if (rows.length < minRows) {
  throw new Error(`Need at least ${minRows} labeled rows, got ${rows.length}. Export a wider dataset before training.`);
}

const { trainRows, validationRows } = splitRows(rows.map((item) => item.row), validationRatio);
const trainBase = trainRows.map((row) => ({ row, y: labelFor(row), x: vectorize(row) })).filter((item) => item.y === 0 || item.y === 1);
const validationBase = validationRows.map((row) => ({ row, y: labelFor(row), x: vectorize(row) })).filter((item) => item.y === 0 || item.y === 1);
const standardizer = standardize(trainBase);
const trainSamples = trainBase.map((sample) => ({ ...sample, x: standardizer.apply(sample.x) }));
const validationSamples = validationBase.map((sample) => ({ ...sample, x: standardizer.apply(sample.x) }));
const trainPositiveRate = trainSamples.filter((sample) => sample.y === 1).length / Math.max(trainSamples.length, 1);
const baselineValidationMetrics = scoreConstantSamples(validationSamples, trainPositiveRate);
const candidates = candidateConfigs({ epochs, learningRate, l2, autoTune }).map((config) => {
  const candidateModel = trainLogistic(trainSamples, config);
  return {
    config,
    model: candidateModel,
    training: scoreSamples(trainSamples, candidateModel),
    validation: scoreSamples(validationSamples, candidateModel),
  };
}).sort(compareCandidates);
const selected = candidates[0];
const model = selected.model;
const trainMetrics = scoreSamples(trainSamples, model);
const validationMetrics = scoreSamples(validationSamples, model);
const warnings = [];
if (validationMetrics.samples < 50) warnings.push(`validation_sample_small:${validationMetrics.samples}`);
if (validationMetrics.positives < 5) warnings.push(`validation_positive_sample_small:${validationMetrics.positives}`);
if (validationMetrics.negatives < 5) warnings.push(`validation_negative_sample_small:${validationMetrics.negatives}`);
if (validationMetrics.auc == null) warnings.push("validation_auc_unavailable");
else if (validationMetrics.auc < minValidationAuc) warnings.push(`validation_auc_below_min:${validationMetrics.auc}<${minValidationAuc}`);
if (baselineValidationMetrics.logLoss != null && validationMetrics.logLoss >= baselineValidationMetrics.logLoss) {
  warnings.push(`validation_logloss_not_better_than_constant:${validationMetrics.logLoss}>=${baselineValidationMetrics.logLoss}`);
}
if (baselineValidationMetrics.brier != null && validationMetrics.brier >= baselineValidationMetrics.brier) {
  warnings.push(`validation_brier_not_better_than_constant:${validationMetrics.brier}>=${baselineValidationMetrics.brier}`);
}
const productionReady = warnings.length === 0;

const artifact = {
  modelVersion: `logistic-meta-scorer-${new Date().toISOString().slice(0, 10)}`,
  modelType: "logistic-regression-tabular",
  target: "hitTp1BeforeSlWithin10H4",
  featureVersion: ML_FEATURE_VERSION,
  featureNames: ML_FEATURE_NAMES,
  trainedAt: new Date().toISOString(),
  training: {
    input,
    epochs: selected.config.epochs,
    learningRate: selected.config.learningRate,
    l2: selected.config.l2,
    validationRatio,
    autoTune,
    marketFilter: filterAllMarkets ? ["ALL"] : marketFilter,
    sampleDistribution: sampleDistribution(rows.map((item) => item.row)),
    ...trainMetrics,
  },
  validation: validationMetrics,
  baseline: {
    type: "constant-train-positive-rate",
    probability: round(trainPositiveRate, 6),
    validation: baselineValidationMetrics,
  },
  candidateSearch: candidates.map((candidate) => ({
    config: candidate.config,
    training: candidate.training,
    validation: candidate.validation,
  })),
  warnings,
  intercept: round(model.intercept, 10),
  weights: Object.fromEntries(ML_FEATURE_NAMES.map((name, index) => [name, round(model.weights[index], 10)])),
  standardization: standardizer.named,
  operatingPolicy: {
    use: "decision-support confidence only",
    failSafe: "scanner falls back to rules-calibrated meta scorer if artifact is missing or invalid",
    cannotBypassExecutabilityGates: true,
    minValidationAuc,
    mustBeatConstantBaseline: true,
    productionReady,
  },
};

await fs.mkdir(path.dirname(path.resolve(out)), { recursive: true });
await fs.writeFile(out, `${JSON.stringify(artifact, null, 2)}\n`, "utf8");
console.log(JSON.stringify({
  out,
  training: artifact.training,
  validation: artifact.validation,
  baseline: artifact.baseline,
  selectedConfig: selected.config,
  warnings,
  productionReady,
}, null, 2));
