import { deployReadiness } from "../server/deploy-readiness.js";

function arg(name, fallback = "") {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const target = arg("target", process.env.DEPLOY_TARGET ?? "single-vps");
const result = deployReadiness(process.env, { target });

console.log(JSON.stringify(result, null, 2));

if (!result.passed) process.exitCode = 1;
