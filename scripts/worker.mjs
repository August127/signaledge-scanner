import "../server/env.js";
import { Worker } from "bullmq";
import IORedis from "ioredis";

const queueName = process.env.BULLMQ_QUEUE_NAME || "signaledge-background";
const baseUrl = String(process.env.WORKER_APP_BASE_URL || `http://${process.env.HOST || "127.0.0.1"}:${process.env.PORT || 8787}`).replace(/\/$/, "");
const token = process.env.SCANNER_API_TOKEN || "";

if (!process.env.REDIS_URL) throw new Error("REDIS_URL_required_for_worker");
if (!token) throw new Error("SCANNER_API_TOKEN_required_for_worker");

async function fetchJson(path, { method = "GET", body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new Error(`worker_http_${response.status}:${await response.text()}`);
  return response.json();
}

const worker = new Worker(queueName, async (job) => {
  if (job.name === "scanner.prewarm") {
    const confirmationBars = Number(job.data?.confirmationBars ?? 3);
    const payload = await fetchJson(`/api/scanner?confirmationBars=${confirmationBars}`);
    return {
      snapshotId: payload.data?.sync?.snapshotId,
      total: payload.data?.total,
      reason: job.data?.reason ?? "worker",
    };
  }
  if (job.name === "telegram.outcome-check") {
    return fetchJson("/api/internal/jobs/telegram-outcome-check", {
      method: "POST",
      body: {
        reason: job.data?.reason ?? "worker",
        jobId: job.id,
      },
    });
  }
  throw new Error(`unknown_worker_job:${job.name}`);
}, {
  connection: new IORedis(process.env.REDIS_URL, { maxRetriesPerRequest: null }),
  concurrency: Math.max(1, Number(process.env.BULLMQ_WORKER_CONCURRENCY ?? 2)),
});

worker.on("completed", (job, result) => {
  console.log(JSON.stringify({ event: "worker_job_completed", job: job.name, id: job.id, result }));
});
worker.on("failed", (job, error) => {
  console.error(JSON.stringify({ event: "worker_job_failed", job: job?.name, id: job?.id, message: error.message }));
});

async function shutdown() {
  await worker.close();
  process.exit(0);
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
