import fs from "node:fs";
import path from "node:path";
import { ML_FEATURE_NAMES, ML_FEATURE_VERSION } from "./ml-features.js";

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const sigmoid = (value) => 1 / (1 + Math.exp(-value));

let configuredModel;
let configuredPath;

function validationIssues(artifact, { allowResearch = process.env.ML_ALLOW_RESEARCH_MODEL === "true" } = {}) {
  const issues = [];
  if (!artifact || typeof artifact !== "object") return ["artifact_not_object"];
  if (artifact.operatingPolicy?.productionReady === false && !allowResearch) issues.push("research_artifact_blocked");
  if (artifact.featureVersion !== ML_FEATURE_VERSION) issues.push("feature_version_mismatch");
  if (!Array.isArray(artifact.featureNames)) issues.push("feature_names_missing");
  else if (artifact.featureNames.join("|") !== ML_FEATURE_NAMES.join("|")) issues.push("feature_names_mismatch");
  if (!Number.isFinite(artifact.intercept)) issues.push("intercept_invalid");
  if (!artifact.weights || typeof artifact.weights !== "object") issues.push("weights_missing");
  if (!artifact.standardization || typeof artifact.standardization !== "object") issues.push("standardization_missing");
  if (artifact.weights && typeof artifact.weights === "object") {
    const missingWeights = ML_FEATURE_NAMES.filter((name) => !Number.isFinite(artifact.weights[name]));
    if (missingWeights.length) issues.push(`weights_invalid:${missingWeights.slice(0, 5).join(",")}`);
  }
  return issues;
}

function validateModel(artifact) {
  return validationIssues(artifact).length === 0;
}

export function loadMlModelArtifact(filePath = process.env.ML_MODEL_PATH) {
  if (!filePath) return null;
  const resolved = path.resolve(filePath);
  if (configuredModel !== undefined && configuredPath === resolved) return configuredModel;
  configuredPath = resolved;
  try {
    const artifact = JSON.parse(fs.readFileSync(resolved, "utf8"));
    configuredModel = validateModel(artifact) ? artifact : null;
  } catch {
    configuredModel = null;
  }
  return configuredModel;
}

export function resetMlModelCache() {
  configuredModel = undefined;
  configuredPath = undefined;
}

export function inspectMlModelArtifact(filePath = process.env.ML_MODEL_PATH) {
  const allowResearch = process.env.ML_ALLOW_RESEARCH_MODEL === "true";
  if (!filePath) {
    return {
      configured: false,
      mode: "baseline-meta",
      featureVersion: ML_FEATURE_VERSION,
      researchAllowed: allowResearch,
      loaderActive: false,
      issues: ["model_path_not_configured"],
    };
  }
  const resolved = path.resolve(filePath);
  try {
    const artifact = JSON.parse(fs.readFileSync(resolved, "utf8"));
    const issues = validationIssues(artifact, { allowResearch });
    const loaderActive = issues.length === 0;
    return {
      configured: true,
      mode: loaderActive ? "trained-artifact" : "baseline-meta",
      path: path.basename(resolved),
      featureVersion: ML_FEATURE_VERSION,
      researchAllowed: allowResearch,
      loaderActive,
      issues,
      artifact: {
        modelVersion: artifact.modelVersion ?? null,
        modelType: artifact.modelType ?? null,
        featureVersion: artifact.featureVersion ?? null,
        trainedAt: artifact.trainedAt ?? null,
        target: artifact.target ?? null,
        warnings: artifact.warnings ?? [],
        training: artifact.training ?? null,
        validation: artifact.validation ?? null,
        baseline: artifact.baseline ?? null,
        operatingPolicy: artifact.operatingPolicy ?? null,
      },
    };
  } catch (error) {
    return {
      configured: true,
      mode: "baseline-meta",
      path: path.basename(resolved),
      featureVersion: ML_FEATURE_VERSION,
      researchAllowed: allowResearch,
      loaderActive: false,
      issues: [`artifact_read_failed:${error.code ?? error.name ?? "error"}`],
    };
  }
}

export function predictMlProbability(artifact, vector) {
  if (!validateModel(artifact) || vector?.featureVersion !== ML_FEATURE_VERSION) return null;
  let logit = artifact.intercept;
  for (const name of artifact.featureNames) {
    const raw = Number(vector.features[name]);
    const mean = Number(artifact.standardization.mean?.[name] ?? 0);
    const scale = Number(artifact.standardization.scale?.[name] ?? 1) || 1;
    logit += ((Number.isFinite(raw) ? raw : 0) - mean) / scale * artifact.weights[name];
  }
  const probability = clamp(sigmoid(logit), 0.01, 0.99);
  return {
    probability,
    confidence: Math.round(probability * 100),
    logit,
    modelVersion: artifact.modelVersion,
    modelType: artifact.modelType ?? "logistic-regression-tabular",
    trainedAt: artifact.trainedAt,
    training: artifact.training,
    validation: artifact.validation,
  };
}
