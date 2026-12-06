/**
 * The whole-request body limit (server.bodyLimit, 50mb) did not move with the GPT reference cap (5 to 16). Sixteen references that are
 * each within the per-reference limit (7MiB) can still add up past it; that is refused by the body parser server.ts puts in front of
 * every route (HTTP 413, before a handler or an upstream call), exactly as it was at five references. The per-reference and count
 * gates are in tests/oauth-ref-size-limits.test.ts (the route harness there has its own fixed parser).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import express from "express";
import { config } from "../config.ts";

test("sixteen references that together pass server.bodyLimit are refused with a 413 before any route runs", async () => {
  assert.equal(config.server.bodyLimit, "50mb", "the whole-request limit is unchanged");
  assert.equal(config.limits.maxRefB64Bytes, 7 * 1024 * 1024, "the per-reference limit is unchanged");
  assert.match(readFileSync(new URL("../server.ts", import.meta.url), "utf8"), /app\.use\(express\.json\(\{ limit: ctx\.config\.server\.bodyLimit \}\)\);/);
  let routeCalls = 0;
  const app = express();
  app.use(express.json({ limit: config.server.bodyLimit }));
  app.post("/api/generate", (_req, res) => { routeCalls += 1; res.json({ ok: true }); });
  app.use((error: { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => { res.status(error.status ?? 500).json({ error: "body parser" }); });
  const server = await new Promise<import("node:http").Server>((resolve) => { const listening = app.listen(0, "127.0.0.1", () => resolve(listening)); });
  try {
    const url = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/api/generate`;
    const post = (references: string[]) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ references }) });
    const eachJustUnderTheReferenceLimit = "A".repeat(config.limits.maxRefB64Bytes);
    const refused = await post(Array(16).fill(eachJustUnderTheReferenceLimit));
    assert.equal(refused.status, 413);
    assert.equal(routeCalls, 0);
    const accepted = await post(Array(16).fill("A".repeat(1024)));
    assert.equal(accepted.status, 200);
    assert.equal(routeCalls, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
