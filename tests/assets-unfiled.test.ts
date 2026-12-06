import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import express from "express";
import { getAssets } from "../ui/src/lib/api-assets.ts";

async function withAssetsRoute(run: (store: typeof import("../lib/assetsStore.ts"), base: string, originalFetch: typeof fetch) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "imggen2-unfiled-"));
  process.env.IMGGEN2_CONFIG_DIR = dir;
  process.env.IMGGEN2_DB_PATH = join(dir, "sessions.db");
  const store = await import("../lib/assetsStore.ts");
  const db = await import("../lib/db.ts");
  const { registerAssetsRoutes } = await import("../routes/assets.ts");
  const app = express();
  registerAssetsRoutes(app, {});
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    assert.ok(typeof input === "string" && /^\/api\/assets(?:\?|$)/.test(input));
    return originalFetch(`${base}${input}`, init);
  };
  try {
    await run(store, base, originalFetch);
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.closeDb();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test("explicit unfiled filters NULL folders while preserving ALL and independent folder constraints", async () =>
  withAssetsRoute(async (store, base, originalFetch) => {
    const folder = store.createFolder({ name: "A" });
    const unfiled = [0, 1, 2].map((i) => store.createAsset({
      kind: "preset", name: `unfiled-fixture-${i}`, tags: ["pick"],
    }));
    const filed = store.createAsset({ kind: "preset", name: "unfiled-fixture-A", folderId: folder.id, tags: ["pick"] });
    const filters = { kind: null, folderId: null, tag: null, q: "unfiled-fixture" };
    const allIds = new Set([...unfiled, filed].map((a) => a.id));
    for (const unfiled of [undefined, false]) {
      assert.deepEqual(new Set((await getAssets({ ...filters, unfiled })).assets.map((a) => a.id)), allIds);
    }
    const first = await getAssets({ ...filters, unfiled: true, limit: 2 });
    assert.equal(first.assets.length, 2);
    assert.ok(first.nextCursor);
    const second = await getAssets({ ...filters, unfiled: true, limit: 2, cursor: first.nextCursor });
    assert.equal(second.nextCursor, null);
    assert.deepEqual(new Set([...first.assets, ...second.assets].map((a) => a.id)), new Set(unfiled.map((a) => a.id)));
    assert.deepEqual((await getAssets({ ...filters, folderId: folder.id })).assets.map((a) => a.id), [filed.id]);
    assert.deepEqual((await getAssets({ ...filters, folderId: folder.id, unfiled: true })).assets, []);
    assert.equal((await getAssets({ ...filters, kind: "preset", tag: "pick", unfiled: true })).assets.length, 3);
    assert.deepEqual((await getAssets({ ...filters, kind: "template", unfiled: true })).assets, []);
    for (const suffix of ["", "&folderId=", "&unfiled=false", "&unfiled=unknown", "&unfiled=True", "&unfiled=", "&unfiled=true&unfiled=false"]) {
      const response = await originalFetch(`${base}/api/assets?q=unfiled-fixture${suffix}`);
      assert.equal(response.status, 200);
      const body: { assets: { id: string }[] } = await response.json();
      assert.deepEqual(new Set(body.assets.map((a) => a.id)), allIds, suffix);
    }
  }));
