import Redis from "ioredis";
import { logger } from "./logger.js";

export function distributedRateLimitEnabled(env = process.env) {
  return env.DISTRIBUTED_RATE_LIMIT_ENABLED === "true" && Boolean(env.REDIS_URL);
}

export class RedisRateLimitStore {
  constructor({ url, prefix = "signaledge:ratelimit:", name = "global" }) {
    this.prefix = prefix.endsWith(":") ? prefix : `${prefix}:`;
    this.name = name;
    this.windowMs = 60_000;
    this.errors = 0;
    this.client = new Redis(url, {
      keyPrefix: this.prefix,
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    this.client.on("error", (error) => {
      this.errors += 1;
      logger.warn({ event: "distributed_rate_limit_error", name: this.name, message: error.message });
    });
  }

  init(options = {}) {
    this.windowMs = Number(options.windowMs ?? this.windowMs);
  }

  async ensureConnected() {
    if (this.client.status === "ready" || this.client.status === "connect") return true;
    try {
      await this.client.connect();
      return true;
    } catch (error) {
      this.errors += 1;
      logger.warn({ event: "distributed_rate_limit_connect_failed", name: this.name, message: error.message });
      return false;
    }
  }

  keyFor(key) {
    return `${this.name}:${key}`;
  }

  async increment(key) {
    const resetTime = new Date(Date.now() + this.windowMs);
    if (!(await this.ensureConnected())) return { totalHits: 1, resetTime };
    const redisKey = this.keyFor(key);
    try {
      const totalHits = await this.client.incr(redisKey);
      if (totalHits === 1) await this.client.pexpire(redisKey, this.windowMs);
      const ttl = await this.client.pttl(redisKey);
      return {
        totalHits,
        resetTime: new Date(Date.now() + (ttl > 0 ? ttl : this.windowMs)),
      };
    } catch (error) {
      this.errors += 1;
      logger.warn({ event: "distributed_rate_limit_increment_failed", name: this.name, message: error.message });
      return { totalHits: 1, resetTime };
    }
  }

  async decrement(key) {
    if (!(await this.ensureConnected())) return;
    try {
      await this.client.decr(this.keyFor(key));
    } catch {}
  }

  async resetKey(key) {
    if (!(await this.ensureConnected())) return;
    try {
      await this.client.del(this.keyFor(key));
    } catch {}
  }

  async close() {
    try {
      await this.client.quit();
    } catch {
      this.client.disconnect();
    }
  }

  status() {
    return {
      enabled: true,
      name: this.name,
      connected: this.client.status === "ready",
      status: this.client.status,
      errors: this.errors,
    };
  }
}

export function createRateLimitStore(name, env = process.env) {
  if (!distributedRateLimitEnabled(env)) return undefined;
  return new RedisRateLimitStore({
    url: env.REDIS_URL,
    prefix: env.REDIS_RATE_LIMIT_PREFIX || `${env.REDIS_KEY_PREFIX || "signaledge:"}ratelimit:`,
    name,
  });
}
