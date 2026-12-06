import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";
import express from "express";

/** GET /api/models carries the one-image credit hints of the fal lane, and the client parser keeps only well-formed ones (P3-S). */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-models-hint-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_LOG_LEVEL = "silent";
const { config } = await import("../config.ts");
config.storage.configDir = DIR;
const { registerModelsRoutes } = await import("../routes/models.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const { parseLaneCatalog } = await import("../ui/src/lib/api-comfy.ts");
const { FAL_DEFAULT_MODEL } = await import("../lib/fal/models.ts");

const servers = new Set<Server>();
afterEach(async () => {
  await Promise.all([...servers].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  servers.clear();
});
after(() => rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

async function modelsBody(distribution: "product" | "development"): Promise<any> {
  const app = express();
  const ctx = createTestRuntimeContext({ config, distribution, kieApiKey: "kie-fixture-key" });
  registerModelsRoutes(app, ctx, {
    detectAgyInstalled: async () => false, listComfyWorkflows: async () => [],
    probeComfyOrigins: async (origins) => new Map(origins.map((origin) => [origin, { ok: false, reason: "fixture offline" }])),
  });
  const server = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  servers.add(server);
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/models`);
  assert.equal(response.status, 200);
  return response.json();
}

test("the fal lane carries credit hints keyed by model id, each a positive amount with a firm or provisional basis", async () => {
  const body = await modelsBody("development");
  const hints = body.lanes.fal.creditHints as Record<string, { amount: unknown; basis: unknown }>;
  assert.deepEqual(Object.keys(hints), [FAL_DEFAULT_MODEL]);
  const ids = new Set(body.lanes.fal.models.image.map((model: { id: string }) => model.id));
  for (const [model, hint] of Object.entries(hints)) {
    assert.ok(ids.has(model), `${model} is a row of the lane`);
    assert.equal(typeof hint.amount, "number");
    assert.ok(Number.isFinite(hint.amount as number) && (hint.amount as number) > 0);
    assert.ok(hint.basis === "firm" || hint.basis === "provisional");
  }
  assert.deepEqual(Object.keys(hints[FAL_DEFAULT_MODEL]!).sort(), ["amount", "basis"]);
});

test("a product build hints the default model only, and lanes billed to the user's account carry no hints", async () => {
  const body = await modelsBody("product");
  assert.deepEqual(Object.keys(body.lanes.fal.creditHints), [FAL_DEFAULT_MODEL]);
  for (const id of ["oauth", "api", "grok", "kie", "comfy"]) assert.equal(body.lanes[id].creditHints, undefined, id);
});

test("the client parser round-trips the hints and drops a malformed one on its own", async () => {
  const body = await modelsBody("development");
  const parsed = parseLaneCatalog(body);
  assert.deepEqual(parsed.fal!.creditHints, body.lanes.fal.creditHints);
  assert.equal(parsed.oauth!.creditHints, undefined);

  const bad = structuredClone(body);
  const good = Object.keys(bad.lanes.fal.creditHints)[0]!;
  bad.lanes.fal.creditHints = {
    ...bad.lanes.fal.creditHints,
    zero: { amount: 0, basis: "firm" }, negative: { amount: -3, basis: "firm" }, text: { amount: "5", basis: "firm" },
    nan: { amount: null, basis: "firm" }, basis: { amount: 5, basis: "exact" }, missing: {}, scalar: 7, nothing: null,
  };
  const kept = parseLaneCatalog(bad).fal!.creditHints!;
  assert.deepEqual(Object.keys(kept).sort(), Object.keys(body.lanes.fal.creditHints).sort());
  assert.deepEqual(kept[good], body.lanes.fal.creditHints[good]);

  bad.lanes.fal.creditHints = "not a map";
  assert.equal(parseLaneCatalog(bad).fal!.creditHints, undefined);
  assert.equal(parseLaneCatalog(bad).fal!.models.image.length, body.lanes.fal.models.image.length);
});
