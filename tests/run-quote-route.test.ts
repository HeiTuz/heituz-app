import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import express from "express";
import type { QuoteView } from "../ui/src/lib/accountStatus.ts";
import type { RunQuote } from "../shared/run/quote.ts";
import { FakeFalQueue } from "./_fakeFalQueue.ts";
import { tinyPng } from "./_fakeProvider.ts";

/**
 * POST /api/runs/quote (P3-S, decisions-extra E10): the price of a form run, read only. It leaves no row and no file, never reaches a provider or
 * an account, and answers while the same run is in flight (which makes the plan route's dry run refuse with a hold).
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-run-quote-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";
const realFetch = globalThis.fetch;
const outbound: string[] = [];
const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
config.storage.configDir = DIR;
const { registerRunRoutes } = await import("../routes/runs.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const { creditHintsFor } = await import("../lib/engine/creditHint.ts");
const { FAL_PRICE_CATALOG } = await import("../lib/credits/falPriceCatalog.ts");
const dbModule = await import("../lib/db.ts");
const service = await import("../lib/engine/service.ts");

let fake: FakeFalQueue, upstream: Server, app: Server, base = "";
let providerHits = 0;
let hang = false;

before(async () => {
  fake = await FakeFalQueue.start(await tinyPng());
  const up = express();
  up.use((_req, _res, next) => { providerHits++; next(); });
  up.use((_req, res) => { if (!hang) res.status(500).end(); });
  upstream = await new Promise<Server>((resolve) => { const s = up.listen(0, "127.0.0.1", () => resolve(s)); });
  const ctx = createTestRuntimeContext({ apiKey: "sk-fixture", oauthReadyState: "ready", rootDir: DIR, falPort: fake.port(), falPollDelayMs: 0,
    oauthUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
    config: { ...config, storage: { ...config.storage, generatedDir: join(DIR, "generated") } } });
  const server = express();
  server.use(express.json({ limit: "16mb" }));
  registerRunRoutes(server, ctx);
  app = await new Promise<Server>((resolve) => { const s = server.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  // Anything the server asks of another host is counted; the test's own calls to the server under test are not.
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" || input instanceof URL ? input : input.url);
    if (!url.startsWith(base)) outbound.push(url);
    return realFetch(input, init);
  }) as typeof fetch;
});

after(async () => {
  globalThis.fetch = realFetch;
  service.stopEngineMaintenanceForTests();
  await new Promise<void>((resolve) => app.close(() => resolve()));
  upstream.closeAllConnections?.();
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
  await fake.close();
  dbModule.closeDb();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function rowCounts(): Record<string, number> {
  const db = dbModule.getDb();
  const out: Record<string, number> = {};
  for (const { name } of db.prepare("select name from sqlite_master where type='table' and name not like 'sqlite_%'").all() as { name: string }[]) {
    out[name] = (db.prepare(`select count(*) c from "${name}"`).get() as { c: number }).c;
  }
  return out;
}

/** Every file under the data directory except the database and its journal, which change with any read. */
function files(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) files(path, acc);
    else if (!/(-wal|-shm|sessions\.db)$/.test(path)) acc.push(path.slice(DIR.length));
  }
  return acc.sort();
}

const send = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const quote = (bindings: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  send("/api/runs/quote", { template: { id: "basic-image", bindings }, ...extra });

const FAL = { prompt: "a harbour at dusk", mpwEnabled: false, provider: "fal", model: "seedream-5-5", size: "fal:1:1:1K", quality: "medium", format: "png", promptMode: "direct" };
const OAUTH = { prompt: "a harbour at dusk", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low", format: "png", moderation: "low" };
const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

test("20 quotes leave no row, no file, no request to a provider and no outbound call", async () => {
  const rows = rowCounts(), filesBefore = files(DIR), hits = providerHits, posts = fake.posts.length, calls = outbound.length;
  for (let i = 0; i < 20; i++) {
    for (const bindings of i % 2 ? [OAUTH] : [FAL, { ...FAL, references: [PIXEL, PIXEL] }]) {
      const res = await quote(bindings);
      assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
    }
  }
  assert.deepEqual(rowCounts(), rows);
  assert.deepEqual(files(DIR), filesBefore);
  assert.equal(providerHits - hits, 0);
  assert.equal(fake.posts.length - posts, 0);
  assert.deepEqual(outbound.slice(calls), []);
});

test("a fixed-price model quotes exact credits, the same figure its model row hints", async () => {
  const body = await (await quote(FAL)).json() as RunQuote;
  assert.equal(body.billing, "credits");
  assert.equal(body.basis, "exact");
  assert.equal(body.unavailable, false);
  const hint = creditHintsFor(createTestRuntimeContext({ config }), ["seedream-5-5"])["seedream-5-5"]!;
  assert.equal(body.credits, hint.amount);
});

test("a token-priced model quotes provisional", async () => {
  // No catalog row is token-billed any more, so the one row is made provisional for this test only (restored in finally).
  const row = FAL_PRICE_CATALOG.find((entry) => entry.modelId === "seedream-5-5") as { pricing: string };
  const original = row.pricing;
  row.pricing = "token-provisional";
  try {
    const body = await (await quote(FAL)).json() as RunQuote;
    assert.equal(body.basis, "provisional");
    assert.equal(body.billing, "credits");
    assert.ok(typeof body.credits === "number" && body.credits > 0);
  } finally {
    row.pricing = original;
  }
});

test("references raise the price of a model that charges for them, and are only counted", async () => {
  const none = await (await quote(FAL)).json() as RunQuote;
  const two = await (await quote({ ...FAL, references: [PIXEL, PIXEL] })).json() as RunQuote;
  assert.ok(none.credits !== null && two.credits !== null && two.credits > none.credits);
});

test("a price the table does not have is an answer, not an error", async () => {
  // The table's cells are emptied for this test only (restored in finally): the one model has a price at every offered size.
  const row = FAL_PRICE_CATALOG.find((entry) => entry.modelId === "seedream-5-5") as { costs: unknown };
  const original = row.costs;
  row.costs = {};
  try {
    const res = await quote(FAL);
    assert.equal(res.status, 200);
    const body = await res.json() as RunQuote;
    assert.equal(body.unavailable, true);
    assert.equal(body.credits, null);
    assert.equal(body.billing, "credits");
  } finally {
    row.costs = original;
  }
});

test("a run on the user's own account quotes no credits", async () => {
  const body = await (await quote(OAUTH)).json() as RunQuote;
  assert.deepEqual(body, { credits: null, basis: "exact", billing: "subscription", unavailable: false });
});

test("an empty or missing prompt is priced with a stand-in, and a prompt-writing step adds no credits", async () => {
  const withPrompt = await (await quote(FAL)).json() as RunQuote;
  for (const bindings of [{ ...FAL, prompt: "" }, { ...FAL, prompt: "   " }, (({ prompt: _omitted, ...rest }) => rest)(FAL)]) {
    const res = await quote(bindings);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), withPrompt);
  }
  const mpw = await quote({ ...FAL, mpwEnabled: true, mpwEngine: "codex" });
  assert.equal(mpw.status, 200);
  assert.equal((await mpw.json() as RunQuote).credits, withPrompt.credits);
});

test("a quote is answered while the same run is in flight, where a dry run is refused as a hold", async () => {
  hang = true;
  const started = await send("/api/runs", { template: { id: "basic-image", bindings: OAUTH }, requestId: "quote-test-real-1" });
  assert.equal(started.status, 202, JSON.stringify(await started.clone().json()));
  const dry = await send("/api/runs", { template: { id: "basic-image", bindings: OAUTH }, requestId: "quote-test-dry-1", dryRun: true });
  assert.equal(dry.status, 409, "the hold is what the quote must not be stopped by");
  const rows = rowCounts();
  const res = await quote(OAUTH, { requestId: "quote-test-during-1" });
  assert.equal(res.status, 200);
  assert.equal((await res.json() as RunQuote).billing, "subscription");
  assert.deepEqual(rowCounts(), rows);
  const cancel = await send("/api/runs/quote-test-real-1/cancel", {});
  assert.equal(cancel.status, 200);
  hang = false;
});

test("fields that make a run real are dropped, and a request id is never stored", async () => {
  const rows = rowCounts();
  const res = await quote(FAL, { requestId: "quote-test-ids-1", dryRun: false, expectedPlanHash: "x", spendCap: 1, supersedesAttemptId: "a1", async: true, reuse: "if-same-input" });
  assert.equal(res.status, 200);
  assert.deepEqual(rowCounts(), rows);
  assert.equal((await fetch(`${base}/api/runs/quote-test-ids-1`)).status, 404);
});

test("a saved-graph submission, a malformed body and an unknown template are refused without a plan", async () => {
  const graph = { sessionId: "s1", graphVersion: 1, targets: ["n1"], mode: "node" };
  for (const body of [
    { template: { id: "basic-image", bindings: FAL }, ...graph },
    { ...graph, requestId: "quote-test-graph-1" },
    { template: { id: "basic-image", bindings: FAL }, targets: ["n1"] },
    {}, { template: { id: "basic-image" } }, { template: { id: "basic-image", bindings: FAL }, requestId: "has space" },
    { template: { id: "basic-image", bindings: FAL }, count: 1 }, [],
  ]) {
    const res = await send("/api/runs/quote", body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, "RUN_REQUEST_INVALID");
  }
  const unknown = await send("/api/runs/quote", { template: { id: "no-such-template", bindings: {} } });
  assert.equal(unknown.status, 404);
});

test("the answer is assignable to the cost line's QuoteView", async () => {
  const body = await (await quote(FAL)).json() as RunQuote;
  const view: QuoteView = body;
  assert.deepEqual(Object.keys(view).sort(), ["basis", "billing", "credits", "unavailable"]);
});
