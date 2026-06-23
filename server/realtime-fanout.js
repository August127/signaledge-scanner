import Redis from "ioredis";
import { logger } from "./logger.js";

export function realtimeFanoutEnabled(env = process.env) {
  return env.REDIS_FANOUT_ENABLED === "true" && Boolean(env.REDIS_URL);
}

export class RealtimeFanout {
  constructor({ env = process.env } = {}) {
    this.enabled = realtimeFanoutEnabled(env);
    this.channel = env.REDIS_FANOUT_CHANNEL || "signaledge:events";
    this.clients = new Set();
    this.errors = 0;
    if (this.enabled) {
      this.publisher = new Redis(env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1, enableOfflineQueue: false });
      this.subscriber = new Redis(env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1, enableOfflineQueue: false });
      this.subscriber.on("message", (_channel, payload) => this.broadcastRaw(payload));
      this.publisher.on("error", (error) => this.recordError("publisher", error));
      this.subscriber.on("error", (error) => this.recordError("subscriber", error));
      this.connect();
    }
  }

  recordError(side, error) {
    this.errors += 1;
    logger.warn({ event: "realtime_fanout_error", side, message: error.message });
  }

  async connect() {
    if (!this.enabled) return false;
    try {
      await Promise.all([this.publisher.connect(), this.subscriber.connect()]);
      await this.subscriber.subscribe(this.channel);
      return true;
    } catch (error) {
      this.recordError("connect", error);
      return false;
    }
  }

  addClient(response) {
    this.clients.add(response);
    response.on("close", () => this.clients.delete(response));
    this.send(response, "hello", { channel: this.channel, shared: this.enabled, at: new Date().toISOString() });
  }

  send(response, event, data) {
    response.write(`event: ${event}\n`);
    response.write(`data: ${JSON.stringify(data)}\n\n`);
  }

  broadcastRaw(payload) {
    for (const response of this.clients) response.write(`data: ${payload}\n\n`);
  }

  publish(type, payload = {}) {
    const event = JSON.stringify({ type, payload, at: new Date().toISOString() });
    if (this.enabled && this.publisher?.status === "ready") {
      return this.publisher.publish(this.channel, event).catch((error) => {
        this.recordError("publish", error);
        this.broadcastRaw(event);
      });
    }
    this.broadcastRaw(event);
    return Promise.resolve(0);
  }

  status() {
    return {
      enabled: this.enabled,
      channel: this.channel,
      clients: this.clients.size,
      connected: this.enabled ? this.publisher?.status === "ready" && this.subscriber?.status === "ready" : false,
      errors: this.errors,
    };
  }

  async close() {
    for (const response of this.clients) response.end();
    this.clients.clear();
    if (!this.enabled) return;
    await Promise.allSettled([this.publisher.quit(), this.subscriber.quit()]);
  }
}
