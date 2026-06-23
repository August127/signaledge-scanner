import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createAuditSinks, createSecurityAuditStore } from "./security-audit-store.js";

function baseEvent(action = "admin.login") {
  return {
    id: crypto.randomUUID(),
    at: new Date("2026-06-21T09:00:00.000Z").toISOString(),
    action,
    actor: "admin",
    subject: "admin",
    outcome: "success",
    details: {},
    request: { requestId: "test-request" },
  };
}

test("security audit store mirrors append-only events to WORM and SIEM sinks", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "scanner-security-audit-"));
  const wormDir = path.join(directory, "worm");
  const requests = [];
  const fetcher = async (url, options) => {
    requests.push({ url, headers: options.headers, body: JSON.parse(options.body) });
    return { ok: true, status: 202 };
  };
  const store = await createSecurityAuditStore({
    filePath: path.join(directory, "security-audit.jsonl"),
    maxEvents: 10,
    auditSinks: createAuditSinks({
      wormDir,
      siemUrl: "https://siem.local/audit",
      siemToken: "siem-token",
      fetcher,
    }),
  });

  const event = await store.append(baseEvent());
  const stats = store.stats();
  const wormFiles = await fs.readdir(wormDir);
  const primaryLines = (await fs.readFile(path.join(directory, "security-audit.jsonl"), "utf8")).trim().split("\n");

  assert.equal(event.sequence, 1);
  assert.equal(event.prevHash, "GENESIS");
  assert.equal(event.hash.length, 64);
  assert.equal(stats.headHash, event.hash);
  assert.equal(primaryLines.length, 1);
  assert.deepEqual(wormFiles, [`000000000001-${event.hash}.json`]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://siem.local/audit");
  assert.equal(requests[0].headers.Authorization, "Bearer siem-token");
  assert.equal(requests[0].body.event.hash, event.hash);
});

test("security audit append remains durable when SIEM forwarding fails", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "scanner-security-audit-"));
  const warnings = [];
  const store = await createSecurityAuditStore({
    filePath: path.join(directory, "security-audit.jsonl"),
    maxEvents: 10,
    auditSinks: createAuditSinks({
      siemUrl: "https://siem.local/audit",
      fetcher: async () => ({ ok: false, status: 503 }),
      logger: { warn: (payload) => warnings.push(payload) },
    }),
  });

  const event = await store.append(baseEvent("admin.scanner_config.update"));
  const lines = (await fs.readFile(path.join(directory, "security-audit.jsonl"), "utf8")).trim().split("\n");

  assert.equal(event.sequence, 1);
  assert.equal(lines.length, 1);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].event, "security_audit_sink_failed");
  assert.equal(warnings[0].hash, event.hash);
});
