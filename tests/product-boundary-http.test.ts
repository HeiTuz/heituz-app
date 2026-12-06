import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { config } from "../config.js";
import { createTestRuntimeContext } from "../lib/runtimeContext.js";
import { buildApp } from "../server.js";

type Distribution = "product" | "development";
type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any; text: string }>;
const PRODUCT_CODE = /^PRODUCT_/;

async function withServer(distribution: Distribution, run: (call: Call) => Promise<void>): Promise<void> {
  const server = createServer(buildApp(createTestRuntimeContext({ config, distribution })));
  const base = await new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve("http://127.0.0.1:" + String((server.address() as { port: number }).port))));
  const call: Call = async (method, path, body) => {
    const response = await fetch(base + path, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: response.status, json, text };
  };
  try { await run(call); } finally { await new Promise((resolve) => server.close(resolve)); }
}

const codeOf = (json: any): string | undefined => json?.code ?? json?.error?.code;

test("a product server refuses outbound MCP, BYOK key storage and every video lane except the Grok subscription over HTTP", async () => {
  await withServer("product", async (call) => {
    for (const [method, path, body] of [
      ["POST", "/api/mcp/generate", { provider: "runway", prompt: "x" }],
      ["POST", "/api/mcp/providers/runway/connect", {}],
      ["POST", "/api/mcp/media-action", {}],
      ["POST", "/api/mcp/multishot", {}],
      ["POST", "/api/mcp/tasks/t1/recover", {}],
    ] as const) {
      const r = await call(method, path, body);
      assert.equal(r.status, 409, path);
      assert.equal(r.json?.error?.code, "PRODUCT_OUTBOUND_MCP_UNAVAILABLE", path);
      assert.equal(r.json?.code, "PRODUCT_OUTBOUND_MCP_UNAVAILABLE", path);
    }
    for (const path of ["/api/keys/openai", "/api/keys/vertex", "/api/keys/xai"]) {
      const r = await call("PUT", path, { key: "synthetic-not-a-key" });
      assert.equal(r.status, 409, path);
      assert.equal(r.json?.code, "PRODUCT_BYOK_UNAVAILABLE", path);
    }
    for (const path of ["/api/video/generate", "/api/video/edit", "/api/video/extend", "/api/video/extend/native"]) {
      for (const provider of ["grok-api", "comfy"]) {
        const r = await call("POST", path, { prompt: "x", provider });
        assert.equal(r.status, 409, path + " " + provider);
        assert.equal(r.json?.code, "PRODUCT_VIDEO_UNAVAILABLE", path);
      }
      const credit = await call("POST", path, { prompt: "x", provider: "fal" });
      assert.equal(credit.status, 409, path);
      assert.equal(credit.json?.code, "PRODUCT_CREDIT_UNAVAILABLE", path);
    }
  });
});

test("a product server lets Grok subscription video submissions reach the real handlers", async () => {
  await withServer("product", async (call) => {
    for (const path of ["/api/video/generate", "/api/video/edit", "/api/video/extend", "/api/video/extend/native"]) {
      for (const provider of ["grok", "auto", undefined]) {
        const r = await call("POST", path, { async: true, ...(provider ? { provider } : {}) });
        assert.equal(r.status, 400, path + " " + String(provider));
        assert.doesNotMatch(codeOf(r.json) ?? "", PRODUCT_CODE, path + " " + String(provider));
        assert.doesNotMatch(r.text, /PRODUCT_[A-Z_]+_UNAVAILABLE/, path + " " + String(provider));
      }
    }
  });
});

test("a product server refuses image lanes outside the subscriptions through the shared option resolution", async () => {
  await withServer("product", async (call) => {
    for (const [provider, code] of [["api", "PRODUCT_BYOK_UNAVAILABLE"], ["grok-api", "PRODUCT_BYOK_UNAVAILABLE"], ["kie", "PRODUCT_LANE_UNAVAILABLE"]] as const) {
      const r = await call("POST", "/api/generate", { prompt: "x", provider });
      assert.equal(r.status, 409, provider);
      assert.equal(codeOf(r.json), code, provider);
    }
    const fal = await call("POST", "/api/generate", { prompt: "x", provider: "fal" });
    assert.equal(fal.status, 400);
    assert.equal(codeOf(fal.json), "FAL_SURFACE_UNSUPPORTED");
  });
});

test("a product server keeps subscription images, the app's own control surface, and reads, lookups and cancels of earlier results", async () => {
  await withServer("product", async (call) => {
    const health = await call("GET", "/api/health");
    assert.equal(health.status, 200);
    assert.equal(health.json?.app, "imggen2");
    // Outbound MCP providers are gone from the app altogether, so the listing route no longer exists.
    assert.equal((await call("GET", "/api/mcp/providers")).status, 404);
    for (const [method, path, body] of [
      ["GET", "/api/inflight", undefined], ["DELETE", "/api/inflight/none", undefined], ["GET", "/api/history", undefined],
      ["POST", "/api/video/fal/quote", { provider: "fal" }], ["GET", "/api/video/fal/jobs/abc", undefined],
      ["POST", "/api/video/fal/jobs/abc/lookup", {}], ["POST", "/api/video/fal/jobs/abc/cancel", {}],
      ["POST", "/api/video/frame", {}], ["POST", "/api/generate", { provider: "oauth" }], ["POST", "/api/generate", { provider: "grok" }],
      ["POST", "/api/generate", { provider: "auto" }], ["POST", "/api/generate", {}],
    ] as const) {
      const r = await call(method, path, body);
      assert.doesNotMatch(codeOf(r.json) ?? "", PRODUCT_CODE, method + " " + path);
      assert.notEqual(r.status, 409, method + " " + path);
    }
  });
});

test("a development server never answers with a product refusal", async () => {
  await withServer("development", async (call) => {
    for (const [method, path, body] of [
      ["POST", "/api/mcp/generate", {}], ["POST", "/api/video/generate", {}], ["POST", "/api/video/edit", {}],
      ["POST", "/api/generate", { provider: "api" }], ["POST", "/api/generate", { provider: "fal" }],
    ] as const) {
      const r = await call(method, path, body);
      assert.doesNotMatch(r.text, /PRODUCT_[A-Z_]+_UNAVAILABLE/, method + " " + path);
    }
  });
});
