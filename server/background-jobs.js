import { Queue, Worker } from "bullmq";
import IORedis from "ioredis";
import { logger } from "./logger.js";

export function backgroundJobsEnabled(env = process.env) {
  return env.BULLMQ_ENABLED === "true" && Boolean(env.REDIS_URL);
}

export function backgroundWorkerMode(env = process.env) {
  return String(env.BACKGROUND_WORKER_MODE || "inline").toLowerCase();
}

export class BackgroundJobs {
  constructor({ env = process.env, handlers = {} } = {}) {
    this.enabled = backgroundJobsEnabled(env);
    this.handlers = handlers;
    this.queueName = env.BULLMQ_QUEUE_NAME || "signaledge-background";
    this.workerMode = backgroundWorkerMode(env);
    this.errors = 0;
    if (this.enabled) {
      const queueConnection = new IORedis(env.REDIS_URL, { maxRetriesPerRequest: null });
      this.connections = [queueConnection];
      this.queue = new Queue(this.queueName, { connection: queueConnection });
      if (this.workerMode === "inline") {
        const workerConnection = new IORedis(env.REDIS_URL, { maxRetriesPerRequest: null });
        this.connections.push(workerConnection);
        this.worker = new Worker(this.queueName, async (job) => this.run(job.name, job.data), { connection: workerConnection });
        this.worker.on("failed", (job, error) => {
          this.errors += 1;
          logger.warn({ event: "background_job_failed", job: job?.name, id: job?.id, message: error.message });
        });
      }
    }
  }

  async run(name, data = {}) {
    const handler = this.handlers[name];
    if (!handler) throw new Error(`unknown_background_job:${name}`);
    return handler(data);
  }

  async enqueue(name, data = {}, options = {}) {
    if (!this.enabled) return { queued: false, reason: "disabled" };
    const job = await this.queue.add(name, data, {
      removeOnComplete: 200,
      removeOnFail: 500,
      attempts: Number(options.attempts ?? 3),
      backoff: { type: "exponential", delay: Number(options.backoffMs ?? 1000) },
      jobId: options.jobId,
    });
    return { queued: true, id: job.id, name };
  }

  status() {
    return {
      enabled: this.enabled,
      queue: this.queueName,
      workerMode: this.workerMode,
      inlineWorker: Boolean(this.worker),
      errors: this.errors,
    };
  }

  async close() {
    await Promise.allSettled([
      this.worker?.close(),
      this.queue?.close(),
      ...(this.connections ?? []).map((connection) => connection.quit()),
    ].filter(Boolean));
  }
}
