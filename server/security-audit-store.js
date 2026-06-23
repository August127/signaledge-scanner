import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function hashEvent(event) {
  return crypto.createHash("sha256").update(`${event.prevHash}:${stableJson(event)}`).digest("hex");
}

async function ensureAuditTable(pool) {
  await pool.query(`
    create table if not exists signaledge_security_audit (
      sequence bigint primary key,
      id uuid unique not null,
      at timestamptz not null,
      action text not null,
      actor text,
      subject text,
      outcome text not null,
      details jsonb not null default '{}'::jsonb,
      request jsonb,
      prev_hash text not null,
      hash text not null unique
    )
  `);
  await pool.query("create index if not exists signaledge_security_audit_at_idx on signaledge_security_audit (at desc)");
  await pool.query("create index if not exists signaledge_security_audit_action_idx on signaledge_security_audit (action)");
}

function summarize(events) {
  const latest = events[0] ?? null;
  return {
    events: events.length,
    sequence: latest?.sequence ?? 0,
    headHash: latest?.hash ?? "GENESIS",
    latestAt: latest?.at ?? null,
    latestAction: latest?.action ?? null,
  };
}

function auditFileName(event) {
  const sequence = String(event.sequence ?? 0).padStart(12, "0");
  return `${sequence}-${event.hash}.json`;
}

export class WormDirectoryAuditSink {
  constructor({ directory }) {
    this.directory = directory;
  }

  async write(event) {
    await fs.mkdir(this.directory, { recursive: true });
    const filePath = path.join(this.directory, auditFileName(event));
    await fs.writeFile(filePath, `${stableJson(event)}\n`, { encoding: "utf8", flag: "wx" });
  }
}

export class SiemWebhookAuditSink {
  constructor({ url, token = "", timeoutMs = 1500, fetcher = globalThis.fetch }) {
    this.url = url;
    this.token = token;
    this.timeoutMs = timeoutMs;
    this.fetcher = fetcher;
  }

  async write(event) {
    if (!this.fetcher) throw new Error("siem_fetch_unavailable");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const headers = {
        "Content-Type": "application/json",
        "X-SignalEdge-Audit-Hash": event.hash,
        "X-SignalEdge-Audit-Sequence": String(event.sequence),
      };
      if (this.token) headers.Authorization = `Bearer ${this.token}`;
      const response = await this.fetcher(this.url, {
        method: "POST",
        headers,
        body: JSON.stringify({ source: "signaledge-scanner", event }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`siem_http_${response.status}`);
    } catch (error) {
      if (error.name === "AbortError") throw new Error("siem_timeout");
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}

export class AuditSinkFanout {
  constructor({ sinks = [], logger = null } = {}) {
    this.sinks = sinks;
    this.logger = logger;
  }

  async publish(event) {
    if (!this.sinks.length) return;
    const results = await Promise.allSettled(this.sinks.map((sink) => sink.write(event)));
    for (const result of results) {
      if (result.status === "rejected") {
        this.logger?.warn?.({ event: "security_audit_sink_failed", sequence: event.sequence, hash: event.hash, message: result.reason?.message ?? String(result.reason) });
      }
    }
  }
}

export class JsonlSecurityAuditStore {
  constructor({ filePath, legacyJsonPath = null, maxEvents = 5000, auditSinks = new AuditSinkFanout() }) {
    this.filePath = filePath;
    this.legacyJsonPath = legacyJsonPath;
    this.maxEvents = maxEvents;
    this.auditSinks = auditSinks;
    this.events = [];
    this.writeQueue = Promise.resolve();
  }

  async load() {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    let content = "";
    try {
      content = await fs.readFile(this.filePath, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await this.loadLegacy();
      return this.current();
    }
    this.events = content.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line)).sort((a, b) => b.sequence - a.sequence).slice(0, this.maxEvents);
    return this.current();
  }

  async loadLegacy() {
    if (!this.legacyJsonPath) {
      this.events = [];
      return;
    }
    try {
      const legacy = JSON.parse(await fs.readFile(this.legacyJsonPath, "utf8"));
      this.events = (legacy.events ?? []).sort((a, b) => b.sequence - a.sequence).slice(0, this.maxEvents);
      if (this.events.length) {
        await fs.writeFile(this.filePath, `${this.events.slice().reverse().map((event) => JSON.stringify(event)).join("\n")}\n`, "utf8");
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      this.events = [];
    }
  }

  current() {
    return {
      events: structuredClone(this.events),
      sequence: this.events[0]?.sequence ?? 0,
      headHash: this.events[0]?.hash ?? "GENESIS",
    };
  }

  stats() {
    return summarize(this.events);
  }

  list(limit = 80) {
    return structuredClone(this.events.slice(0, limit));
  }

  async append(baseEvent) {
    return this.enqueue(async () => {
      const prevHash = this.events[0]?.hash ?? "GENESIS";
      const sequence = (this.events[0]?.sequence ?? 0) + 1;
      const event = { ...baseEvent, sequence, prevHash };
      const nextEvent = { ...event, hash: hashEvent(event) };
      await fs.appendFile(this.filePath, `${JSON.stringify(nextEvent)}\n`, "utf8");
      this.events = [nextEvent, ...this.events].slice(0, this.maxEvents);
      await this.auditSinks.publish(nextEvent);
      return structuredClone(nextEvent);
    });
  }

  enqueue(factory) {
    const operation = this.writeQueue.then(factory);
    this.writeQueue = operation.catch(() => {});
    return operation;
  }
}

export class PostgresSecurityAuditStore {
  constructor({ pool, maxEvents = 5000, auditSinks = new AuditSinkFanout() }) {
    this.pool = pool;
    this.maxEvents = maxEvents;
    this.auditSinks = auditSinks;
    this.head = { sequence: 0, hash: "GENESIS" };
    this.writeQueue = Promise.resolve();
  }

  async load() {
    await ensureAuditTable(this.pool);
    const result = await this.pool.query("select sequence, hash from signaledge_security_audit order by sequence desc limit 1");
    this.head = result.rowCount ? { sequence: Number(result.rows[0].sequence), hash: result.rows[0].hash } : { sequence: 0, hash: "GENESIS" };
    return this.stats();
  }

  current() {
    return { events: [], sequence: this.head.sequence, headHash: this.head.hash };
  }

  async list(limit = 80) {
    const result = await this.pool.query(
      `select sequence, id, at, action, actor, subject, outcome, details, request, prev_hash as "prevHash", hash
       from signaledge_security_audit
       order by sequence desc
       limit $1`,
      [Math.min(this.maxEvents, Math.max(1, limit))],
    );
    return result.rows.map((row) => ({ ...row, sequence: Number(row.sequence), at: row.at instanceof Date ? row.at.toISOString() : row.at }));
  }

  async stats() {
    const result = await this.pool.query(
      `select count(*)::int as events,
              max(sequence)::bigint as sequence,
              (array_agg(hash order by sequence desc))[1] as "headHash",
              (array_agg(at order by sequence desc))[1] as "latestAt",
              (array_agg(action order by sequence desc))[1] as "latestAction"
       from signaledge_security_audit`,
    );
    const row = result.rows[0] ?? {};
    return {
      events: Number(row.events ?? 0),
      sequence: Number(row.sequence ?? 0),
      headHash: row.headHash ?? "GENESIS",
      latestAt: row.latestAt instanceof Date ? row.latestAt.toISOString() : row.latestAt ?? null,
      latestAction: row.latestAction ?? null,
    };
  }

  async append(baseEvent) {
    return this.enqueue(async () => {
      await ensureAuditTable(this.pool);
      const latest = await this.pool.query("select sequence, hash from signaledge_security_audit order by sequence desc limit 1");
      const prevHash = latest.rowCount ? latest.rows[0].hash : "GENESIS";
      const sequence = latest.rowCount ? Number(latest.rows[0].sequence) + 1 : 1;
      const event = { ...baseEvent, sequence, prevHash };
      const nextEvent = { ...event, hash: hashEvent(event) };
      await this.pool.query(
        `insert into signaledge_security_audit
         (sequence, id, at, action, actor, subject, outcome, details, request, prev_hash, hash)
         values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11)`,
        [
          nextEvent.sequence,
          nextEvent.id,
          nextEvent.at,
          nextEvent.action,
          nextEvent.actor,
          nextEvent.subject,
          nextEvent.outcome,
          JSON.stringify(nextEvent.details ?? {}),
          JSON.stringify(nextEvent.request ?? null),
          nextEvent.prevHash,
          nextEvent.hash,
        ],
      );
      this.head = { sequence: nextEvent.sequence, hash: nextEvent.hash };
      await this.auditSinks.publish(nextEvent);
      return structuredClone(nextEvent);
    });
  }

  enqueue(factory) {
    const operation = this.writeQueue.then(factory);
    this.writeQueue = operation.catch(() => {});
    return operation;
  }
}

export function createAuditSinks({ wormDir = "", siemUrl = "", siemToken = "", siemTimeoutMs = 1500, fetcher = globalThis.fetch, logger = null } = {}) {
  const sinks = [];
  if (wormDir) sinks.push(new WormDirectoryAuditSink({ directory: wormDir }));
  if (siemUrl) sinks.push(new SiemWebhookAuditSink({ url: siemUrl, token: siemToken, timeoutMs: siemTimeoutMs, fetcher }));
  return new AuditSinkFanout({ sinks, logger });
}

export async function createSecurityAuditStore({ pool, filePath, legacyJsonPath, maxEvents = 5000, auditSinks = new AuditSinkFanout() }) {
  const store = pool
    ? new PostgresSecurityAuditStore({ pool, maxEvents, auditSinks })
    : new JsonlSecurityAuditStore({ filePath, legacyJsonPath, maxEvents, auditSinks });
  await store.load();
  return store;
}
