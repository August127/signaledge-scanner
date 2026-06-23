export function scaleReadiness(env = process.env) {
  const requestedInstances = Math.max(1, Number(env.INSTANCE_COUNT ?? 1));
  const sharedCache = Boolean(env.REDIS_URL);
  const sharedPersistence = Boolean(env.DATABASE_URL);
  const distributedRateLimit = env.DISTRIBUTED_RATE_LIMIT_ENABLED === "true" && sharedCache;
  const backgroundWorkers = env.BULLMQ_ENABLED === "true" && sharedCache && ["inline", "external"].includes(String(env.BACKGROUND_WORKER_MODE ?? "inline").toLowerCase());
  const realtimeFanout = env.REDIS_FANOUT_ENABLED === "true" && sharedCache;
  const statelessRequested = env.STATELESS_API_ENABLED === "true";
  const statelessApi = statelessRequested && sharedCache && sharedPersistence && distributedRateLimit && backgroundWorkers && realtimeFanout;
  const capabilities = {
    sharedCache,
    sharedPersistence,
    distributedRateLimit,
    backgroundWorkers,
    realtimeFanout,
    statelessApi,
  };
  const blockers = [];
  if (!capabilities.sharedCache) blockers.push("Redis shared cache is not configured");
  if (!capabilities.sharedPersistence) blockers.push("PostgreSQL persistence is not configured");
  if (!capabilities.distributedRateLimit) blockers.push("Rate limiting is process-local; set DISTRIBUTED_RATE_LIMIT_ENABLED=true with Redis");
  if (!capabilities.backgroundWorkers) blockers.push("Background jobs are not queued; set BULLMQ_ENABLED=true with Redis");
  if (!capabilities.realtimeFanout) blockers.push("No shared realtime fanout layer; set REDIS_FANOUT_ENABLED=true with Redis");
  if (!capabilities.statelessApi) blockers.push("Stateless API mode is not enabled; set STATELESS_API_ENABLED=true after Redis/PostgreSQL/queue/fanout are active");
  return {
    deploymentMode: env.DEPLOYMENT_MODE ?? "single-node",
    requestedInstances,
    singleNodeReady: true,
    horizontalReady: blockers.length === 0,
    target: "10k-concurrent-users",
    capabilities,
    blockers,
  };
}

export function dataPolicy(env = process.env) {
  const fixtureExplicitlyAllowed = env.NODE_ENV === "test" || env.ALLOW_FIXTURE_DATA === "true";
  const fixtureRequested = (env.DATA_PROVIDER ?? "hybrid") === "fixture";
  const productionFixtureMisconfigured = env.NODE_ENV === "production" && (fixtureRequested || env.ALLOW_FIXTURE_DATA === "true");
  return {
    mode: env.DATA_PROVIDER ?? "hybrid",
    syntheticAllowed: fixtureRequested && fixtureExplicitlyAllowed && !productionFixtureMisconfigured,
    productionFailClosed: true,
    fixtureRequested,
    fixtureExplicitlyAllowed,
    productionFixtureMisconfigured,
    productionSafe: !productionFixtureMisconfigured,
  };
}
