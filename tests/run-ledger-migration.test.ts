import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import Database from "better-sqlite3";

const DIR = mkdtempSync(join(tmpdir(), "imggen2-ledger-migration-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
const dbModule = await import("../lib/db.ts");
const { createSession, saveGraph, getSession } = await import("../lib/sessionStore.ts");

after(() => {
  dbModule.closeDb();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const tableNames = (db: Database.Database) =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name);

test("a database that predates the ledger gains its tables and keeps its sessions", () => {
  const session = createSession({ title: "before the ledger" });
  saveGraph(session.id, { expectedVersion: 0, nodes: [{ id: "n1", x: 1, y: 2, data: { prompt: "keep me" } }], edges: [] });
  dbModule.closeDb();

  // Make the file look like a P3 database: no ledger tables, no schema marker.
  const raw = new Database(config.storage.dbPath);
  raw.exec("DROP TRIGGER attempts_terminal_is_final; DROP TRIGGER attempts_are_evidence; DROP TABLE attempts; DROP TABLE run_steps; DROP TABLE runs");
  raw.prepare("DELETE FROM _meta WHERE key = 'run_ledger_schema'").run();
  assert.ok(!tableNames(raw).includes("runs"));
  raw.close();

  const reopened = dbModule.getDb();
  assert.ok(["runs", "run_steps", "attempts", "attempt_batches", "attempt_batch_members", "hold_dismissals"].every((name) => tableNames(reopened).includes(name)));
  assert.equal(reopened.prepare("SELECT value FROM _meta WHERE key = 'run_ledger_schema'").pluck().get(), "8");
  const restored = getSession(session.id)!;
  assert.equal(restored.nodes[0]!.data.prompt, "keep me");
});

test("opening twice does not duplicate or reset ledger rows", () => {
  const db = dbModule.getDb();
  db.prepare(`INSERT INTO runs (id, request_id, session_id, graph_version, mode, source, status, plan, fingerprint, created_at, updated_at)
    VALUES ('run_keep', 'req_keep', NULL, NULL, 'node', 'direct', 'planned', '{}', 'fp', 1, 1)`).run();
  dbModule.closeDb();
  const again = dbModule.getDb();
  assert.equal(again.prepare("SELECT count(*) FROM runs WHERE id = 'run_keep'").pluck().get(), 1);
});
