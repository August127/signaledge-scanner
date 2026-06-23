import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ML_FEATURE_NAMES, ML_FEATURE_VERSION } from "./ml-features.js";
import { inspectMlModelArtifact, loadMlModelArtifact, resetMlModelCache } from "./ml-model.js";

function writeArtifact(operatingPolicy = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "scanner-ml-model-"));
  const filePath = path.join(tempDir, "artifact.json");
  const artifact = {
    modelVersion: "logistic-meta-scorer-test",
    modelType: "logistic-regression-tabular",
    featureVersion: ML_FEATURE_VERSION,
    featureNames: ML_FEATURE_NAMES,
    intercept: 0,
    weights: Object.fromEntries(ML_FEATURE_NAMES.map((name) => [name, 0])),
    standardization: {
      mean: Object.fromEntries(ML_FEATURE_NAMES.map((name) => [name, 0])),
      scale: Object.fromEntries(ML_FEATURE_NAMES.map((name) => [name, 1])),
    },
    operatingPolicy,
  };
  fs.writeFileSync(filePath, JSON.stringify(artifact), "utf8");
  return { tempDir, filePath };
}

test("ML model loader rejects research artifacts unless explicitly allowed", () => {
  const previousAllow = process.env.ML_ALLOW_RESEARCH_MODEL;
  const { tempDir, filePath } = writeArtifact({ productionReady: false });
  try {
    delete process.env.ML_ALLOW_RESEARCH_MODEL;
    resetMlModelCache();
    assert.equal(loadMlModelArtifact(filePath), null);

    process.env.ML_ALLOW_RESEARCH_MODEL = "true";
    resetMlModelCache();
    const artifact = loadMlModelArtifact(filePath);
    assert.equal(artifact.modelVersion, "logistic-meta-scorer-test");
  } finally {
    if (previousAllow === undefined) delete process.env.ML_ALLOW_RESEARCH_MODEL;
    else process.env.ML_ALLOW_RESEARCH_MODEL = previousAllow;
    resetMlModelCache();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("ML model inspector reports why an artifact is not production active", () => {
  const previousAllow = process.env.ML_ALLOW_RESEARCH_MODEL;
  const { tempDir, filePath } = writeArtifact({ productionReady: false });
  try {
    delete process.env.ML_ALLOW_RESEARCH_MODEL;
    const blocked = inspectMlModelArtifact(filePath);
    assert.equal(blocked.loaderActive, false);
    assert.equal(blocked.mode, "baseline-meta");
    assert.ok(blocked.issues.includes("research_artifact_blocked"));
    assert.equal(blocked.artifact.operatingPolicy.productionReady, false);

    process.env.ML_ALLOW_RESEARCH_MODEL = "true";
    const allowed = inspectMlModelArtifact(filePath);
    assert.equal(allowed.loaderActive, true);
    assert.equal(allowed.mode, "trained-artifact");
  } finally {
    if (previousAllow === undefined) delete process.env.ML_ALLOW_RESEARCH_MODEL;
    else process.env.ML_ALLOW_RESEARCH_MODEL = previousAllow;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
