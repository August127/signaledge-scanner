import test from "node:test";
import assert from "node:assert/strict";
import { VnstockSidecarClient } from "./vnstock-sidecar.js";

function response(payload, ok = true, status = 200) {
  return { ok, status, text: async () => JSON.stringify(payload) };
}

test("VNStock sidecar status is research-only and cached", async () => {
  const previousFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return response({ status: "healthy", service: "VNStock Data Collector" });
  };
  try {
    const client = new VnstockSidecarClient({ baseUrl: "http://vnstock.test", now: () => 1_000_000 });
    const first = await client.status();
    const second = await client.status();
    assert.equal(first.connected, true);
    assert.equal(first.executable, false);
    assert.equal(first.mode, "research-enrichment");
    assert.equal(second.connected, true);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("VNStock sidecar enrichment tolerates partial endpoint failures", async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const path = new URL(url).pathname;
    if (path === "/health") return response({ status: "healthy" });
    if (path.endsWith("/overview")) return response({ success: true, data: { symbol: "FPT", current_price_info: [] } });
    if (path.endsWith("/fa/interpret")) return response({ success: false, error: "fa_unavailable" });
    if (path.endsWith("/ta/analyze")) return response({ success: true, data: { symbol: "FPT", indicators: { rsi: 55 } } });
    return response({ error: "not_found" }, false, 404);
  };
  try {
    const client = new VnstockSidecarClient({ baseUrl: "http://vnstock.test", now: () => 1_000_000 });
    const enrichment = await client.getEnrichment("FPT");
    assert.equal(enrichment.symbol, "FPT");
    assert.equal(enrichment.executable, false);
    assert.equal(enrichment.available, true);
    assert.equal(enrichment.overview.symbol, "FPT");
    assert.equal(enrichment.fundamental, null);
    assert.equal(enrichment.technical.indicators.rsi, 55);
    assert.equal(enrichment.errors.fundamental, "fa_unavailable");
  } finally {
    globalThis.fetch = previousFetch;
  }
});
