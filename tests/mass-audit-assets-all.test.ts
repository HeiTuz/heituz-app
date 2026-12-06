import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEST_DIR = mkdtempSync(join(tmpdir(), "imggen2-assets-all-"));
process.env.IMGGEN2_CONFIG_DIR = TEST_DIR;
process.env.IMGGEN2_DB_PATH = join(TEST_DIR, "sessions.db");
const GENERATED_DIR = join(TEST_DIR, "generated");
mkdirSync(GENERATED_DIR, { recursive: true });
writeFileSync(join(GENERATED_DIR, "keep.png"), "fixture");

const { registerAssetsRoutes } = await import("../routes/assets.ts");
const store = await import("../lib/assetsStore.ts");
const db = await import("../lib/db.ts");

after(() => {
  db.closeDb();
  rmSync(TEST_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("mass audit assets clear-all route", () => {
  it("clears asset and tag rows while preserving generated files", async () => {
    const app = express();
    app.use(express.json());
    registerAssetsRoutes(app, {});
    const server = await new Promise<import("node:http").Server>((resolve) => {
      const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
    });
    const address = server.address() as import("node:net").AddressInfo;
    try {
      store.createAsset({ kind: "image", name: "fixture", filePath: "keep.png", tags: ["audit-tag"] });
      store.createAsset({ kind: "preset", name: "fixture preset", tags: ["audit-tag"] });
      const response = await fetch(`http://127.0.0.1:${address.port}/api/assets/all`, { method: "DELETE" });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ok: true, deletedCount: 2 });
      assert.deepEqual(store.listAssets().assets, []);
      assert.deepEqual(store.listTags(), []);
      assert.equal(existsSync(join(GENERATED_DIR, "keep.png")), true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
