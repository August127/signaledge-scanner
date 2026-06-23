import test from "node:test";
import assert from "node:assert/strict";
import { dataPolicy, scaleReadiness } from "./scale-readiness.js";

test("scale readiness does not claim horizontal capacity before shared infrastructure exists", () => {
  const status = scaleReadiness({ INSTANCE_COUNT: "4", DEPLOYMENT_MODE: "cluster" });
  assert.equal(status.horizontalReady, false);
  assert.equal(status.requestedInstances, 4);
  assert.ok(status.blockers.length >= 4);
});

test("scale readiness becomes horizontal-ready with Redis Postgres queue fanout and stateless API enabled", () => {
  const status = scaleReadiness({
    INSTANCE_COUNT: "3",
    DEPLOYMENT_MODE: "cluster",
    DATABASE_URL: "postgres://signaledge:secret@db/signaledge",
    REDIS_URL: "redis://redis:6379/0",
    DISTRIBUTED_RATE_LIMIT_ENABLED: "true",
    BULLMQ_ENABLED: "true",
    BACKGROUND_WORKER_MODE: "external",
    REDIS_FANOUT_ENABLED: "true",
    STATELESS_API_ENABLED: "true",
  });
  assert.equal(status.horizontalReady, true);
  assert.deepEqual(status.blockers, []);
  assert.equal(status.capabilities.distributedRateLimit, true);
  assert.equal(status.capabilities.backgroundWorkers, true);
  assert.equal(status.capabilities.realtimeFanout, true);
  assert.equal(status.capabilities.statelessApi, true);
});

test("hybrid market data policy forbids synthetic data", () => {
  assert.equal(dataPolicy({ DATA_PROVIDER: "hybrid" }).syntheticAllowed, false);
  assert.equal(dataPolicy({ DATA_PROVIDER: "fixture", ALLOW_FIXTURE_DATA: "false" }).syntheticAllowed, false);
  assert.equal(dataPolicy({ NODE_ENV: "production", DATA_PROVIDER: "fixture", ALLOW_FIXTURE_DATA: "true" }).syntheticAllowed, false);
  assert.equal(dataPolicy({ NODE_ENV: "production", DATA_PROVIDER: "fixture", ALLOW_FIXTURE_DATA: "true" }).productionSafe, false);
  assert.equal(dataPolicy({ NODE_ENV: "test", DATA_PROVIDER: "fixture" }).syntheticAllowed, true);
});
