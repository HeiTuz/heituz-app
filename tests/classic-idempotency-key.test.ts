import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * What used to be the classic routes' own table of idempotency keys (#151) is now the execution ledger: a key is read here,
 * stored on the run (`runs.idempotency_key`) and a repeat is recognized by the ledger (see classic-generate-ledger.test.ts for the
 * behavior over HTTP). This file covers the key's syntax, what makes two requests "the same", and the retirement of the old table.
 */

const TEST_DIR = mkdtempSync(join(tmpdir(), "imggen2-idempotency-"));
process.env.IMGGEN2_CONFIG_DIR = TEST_DIR;
process.env.IMGGEN2_DB_PATH = join(TEST_DIR, "sessions.db");

const keys = await import("../lib/engine/classic/idempotencyKey.js");
const { classicIntentKey, classicRequestKey, supersedesIdsOf } = await import("../lib/engine/classic/intent.js");
const db = await import("../lib/db.js");

test.after(() => {
  db.closeDb();
  rmSync(TEST_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("a key is read from the header, the body, or neither", () => {
  assert.equal(keys.readIdempotencyKey("key-1", undefined), "key-1");
  assert.equal(keys.readIdempotencyKey(undefined, "key-2"), "key-2");
  assert.equal(keys.readIdempotencyKey(undefined, undefined), null);
  assert.equal(keys.readIdempotencyKey("  key-3  ", undefined), "key-3");
  // Agreeing sources are fine; the check is for disagreement.
  assert.equal(keys.readIdempotencyKey("same", "same"), "same");
});

test("a client that disagrees with itself is an error, not a coin flip", () => {
  assert.throws(() => keys.readIdempotencyKey("from-header", "from-body"), keys.IdempotencyKeyInvalid);
});

test("key syntax is bounded", () => {
  assert.throws(() => keys.readIdempotencyKey("has spaces", undefined), keys.IdempotencyKeyInvalid);
  assert.throws(() => keys.readIdempotencyKey("a".repeat(256), undefined), keys.IdempotencyKeyInvalid);
  assert.equal(keys.readIdempotencyKey("a".repeat(255), undefined), "a".repeat(255));
  assert.equal(keys.readIdempotencyKey("ok_key.v1:2-3", undefined), "ok_key.v1:2-3");
});

test("the intent ignores who asks and how the answer is delivered, and is independent of key order", () => {
  const a = classicIntentKey("generate", { prompt: "cat", requestId: "r1", async: true, clientNodeId: "n1", n: 2, composerPrompt: "c1", idempotencyKey: "k1" });
  const b = classicIntentKey("generate", { async: false, prompt: "cat", requestId: "r2", clientNodeId: "n2", n: 1, composerPrompt: "c2", supersedesAttemptIds: ["att_x"] });
  assert.equal(a, b, "identifiers, transport flags, the count and the composer's own bookkeeping must not change the intent");
  assert.match(a, /^gi-[0-9a-f]{32}$/);
});

test("the intent covers result-affecting options, including new ones", () => {
  const base = { prompt: "cat", model: "gpt-image-2", size: "1024x1024" };
  const baseline = classicIntentKey("generate", base);
  // A whitelist would have to be taught about each of these. A blacklist covers them the day they are added.
  for (const [field, value] of [
    ["quality", "high"], ["moderation", "low"], ["reasoningEffort", "high"], ["webSearchEnabled", true], ["backgroundPreset", "studio"],
    ["elementIds", ["e1"]], ["providerUrl", "https://example.test/x.png"], ["someFutureOption", "whatever"], ["seed", 7],
  ] as Array<[string, unknown]>) {
    assert.notEqual(classicIntentKey("generate", { ...base, [field]: value }), baseline, `${field} changes the result, so it must change the intent`);
  }
  assert.notEqual(classicIntentKey("edit", base), baseline, "the surface is part of the intent");
  assert.notEqual(classicIntentKey("generate", { ...base, prompt: "dog" }), baseline);
});

test("input images count by their bytes, however they are passed", () => {
  const png = Buffer.from("not really a png").toString("base64");
  const base = { prompt: "cat" };
  const asDataUrl = classicIntentKey("generate", { ...base, references: [`data:image/png;base64,${png}`] });
  const asOtherMime = classicIntentKey("generate", { ...base, references: [`data:image/jpeg;base64,${png}`] });
  assert.equal(asDataUrl, asOtherMime, "the bytes decide, not the label");
  assert.notEqual(asDataUrl, classicIntentKey("generate", { ...base, references: [`data:image/png;base64,${Buffer.from("other").toString("base64")}`] }));
  const withImage = classicIntentKey("edit", { ...base, image: `data:image/png;base64,${png}` });
  assert.notEqual(withImage, classicIntentKey("edit", { ...base, image: `data:image/png;base64,${Buffer.from("different").toString("base64")}` }));
  assert.notEqual(withImage, classicIntentKey("edit", { ...base, image: `data:image/png;base64,${png}`, mask: `data:image/png;base64,${png}` }));
});

test("a bare base64 image and the data URL around it are one image; a route's resolved options stand in for the body's spelling", () => {
  const png = Buffer.alloc(200, 7).toString("base64");
  assert.equal(classicIntentKey("generate", { prompt: "cat", references: [png] }), classicIntentKey("generate", { prompt: "cat", references: [`data:image/png;base64,${png}`] }));
  const resolved = { provider: "oauth", model: "m", size: "1024x1024", quality: "low", format: "png", moderation: "low", mode: "direct", prompt: "cat" };
  assert.equal(classicIntentKey("generate", { prompt: "cat", format: "png" }, resolved), classicIntentKey("generate", { prompt: "cat" }, resolved));
  assert.notEqual(classicIntentKey("generate", { prompt: "cat" }, resolved), classicIntentKey("generate", { prompt: "cat" }, { ...resolved, format: "jpeg" }));
  assert.notEqual(classicIntentKey("generate", { prompt: "cat", someFutureOption: 1 }, resolved), classicIntentKey("generate", { prompt: "cat" }, resolved), "an option the route does not resolve still counts");
});

test("a multi-megabyte bare base64 reference is digested by its bytes, not refused with a stack overflow", () => {
  // An uncompressed 1536x2048 phone PNG is about 6.4 MB of base64 (the styles screen sends it as is).
  const big = Buffer.alloc(4_800_000, 7).toString("base64");
  assert.equal(classicIntentKey("generate", { prompt: "cat", references: [big] }), classicIntentKey("generate", { prompt: "cat", references: [`data:image/png;base64,${big}`] }));
});

test("a request key for a caller without ids of its own covers the count too", () => {
  const one = classicRequestKey("generate", { prompt: "cat" }, 1);
  const two = classicRequestKey("generate", { prompt: "cat" }, 2);
  assert.notEqual(one, two);
  assert.equal(one, classicRequestKey("generate", { prompt: "cat", requestId: "ignored", async: true }, 1));
  assert.match(one, /^gc-[0-9a-f]{32}$/);
});

test("anew can name its attempts in either field", () => {
  assert.deepEqual(supersedesIdsOf({ supersedesAttemptId: "att_a" }), ["att_a"]);
  assert.deepEqual(supersedesIdsOf({ supersedesAttemptIds: ["att_a", "att_b", "att_a", 5, ""] }).sort(), ["att_a", "att_b"]);
  assert.deepEqual(supersedesIdsOf({ supersedesAttemptId: "att_a", supersedesAttemptIds: ["att_b"] }).sort(), ["att_a", "att_b"]);
  assert.deepEqual(supersedesIdsOf({}), []);
});

test("the old table is retired when the ledger migrates: its rows were a cache of finished responses, and the table goes", async () => {
  const handle = db.getDb();
  // Put the database back the way a previous build left it: the table, a few rows, and the ledger at schema 4.
  handle.exec(`CREATE TABLE idempotency_keys (key TEXT PRIMARY KEY, request_id TEXT NOT NULL, kind TEXT NOT NULL, fingerprint TEXT NOT NULL,
    created_at INTEGER NOT NULL, terminal_status TEXT, terminal_payload TEXT)`);
  const insert = handle.prepare("INSERT INTO idempotency_keys (key, request_id, kind, fingerprint, created_at) VALUES (?, ?, 'classic', 'fp', ?)");
  insert.run("legacy-1", "req-1", Date.now());
  insert.run("legacy-2", "req-2", Date.now());
  handle.prepare("UPDATE _meta SET value = '4' WHERE key = 'run_ledger_schema'").run();
  db.closeDb();
  const reopened = db.getDb();
  const table = reopened.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'idempotency_keys'").get();
  assert.equal(table, undefined, "the table is gone");
  assert.equal(reopened.prepare("SELECT value FROM _meta WHERE key = 'run_ledger_schema'").pluck().get(), "8");
  const columns = (reopened.prepare("PRAGMA table_info(runs)").all() as Array<{ name: string }>).map((column) => column.name);
  assert.ok(columns.includes("idempotency_key"), "a key now names a run");
  // And the next open does not bring it back.
  db.closeDb();
  assert.equal(db.getDb().prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'idempotency_keys'").get(), undefined);
});
