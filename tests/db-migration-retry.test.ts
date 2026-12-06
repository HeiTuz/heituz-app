import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEST_DIR = mkdtempSync(join(tmpdir(), "imggen2-db-retry-"));
const DB_PATH = join(TEST_DIR, "sessions.db");
process.env.IMGGEN2_CONFIG_DIR = TEST_DIR;
process.env.IMGGEN2_DB_PATH = DB_PATH;

const db = await import("../lib/db.ts");
const sessions = await import("../lib/sessionStore.ts");
const { EDGE_PORTS_BACKFILL_KEY } = await import("../lib/edgePortBackfill.ts");
const { configureLogger } = await import("../lib/logger.ts");

after(() => {
  db.closeDb();
  configureLogger({});
  rmSync(TEST_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function removeDatabaseFiles() {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${DB_PATH}${suffix}`, { force: true });
}

describe("a migration that fails does not leave a half-migrated handle behind", () => {
  it("getDb throws while the database is unusable and works on the next call once it is fixed", () => {
    writeFileSync(DB_PATH, "this is not a sqlite database, ".repeat(200));
    assert.throws(() => db.getDb(), /not a database|SQLITE/i);
    // The old code had already stored the handle, so the second call returned the broken one.
    removeDatabaseFiles();
    const database = db.getDb();
    assert.deepEqual(database.prepare("SELECT 1 AS ok").get(), { ok: 1 });
    assert.ok(database.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sessions'").get(), "the schema was built on the retry");
    db.closeDb();
  });
});

describe("an edge-port backfill that fails does not stop the app from starting", () => {
  it("getDb returns a usable database, logs the failure, and the marker stays unset so it retries", () => {
    removeDatabaseFiles();
    db.getDb();
    db.closeDb();

    const raw = new Database(DB_PATH);
    raw.prepare("INSERT INTO sessions (id, title, created_at, updated_at) VALUES ('s', 't', 1, 1)").run();
    raw.prepare("INSERT INTO nodes (session_id, id, x, y, data) VALUES ('s', 'a', 0, 0, '{}'), ('s', 'b', 0, 0, '{}')").run();
    raw.prepare("INSERT INTO edges (session_id, id, source, target, data) VALUES ('s', 'e', 'a', 'b', '{}')").run();
    raw.prepare("DELETE FROM _meta WHERE key = ?").run(EDGE_PORTS_BACKFILL_KEY);
    raw.exec("CREATE TRIGGER refuse_edge_update BEFORE UPDATE ON edges BEGIN SELECT RAISE(ABORT, 'edge update refused'); END");
    raw.close();

    const lines: string[] = [];
    configureLogger({ level: "error", sink: { error: (line: string) => lines.push(line), log: (line: string) => lines.push(line) } as never });
    const database = db.getDb();
    configureLogger({});

    assert.deepEqual(database.prepare("SELECT 1 AS ok").get(), { ok: 1 }, "startup was not blocked");
    assert.ok(lines.some((line) => /edge_ports_backfill/.test(line) && /edge update refused/.test(line)), lines.join("\n"));
    assert.equal(database.prepare("SELECT 1 FROM _meta WHERE key = ?").get(EDGE_PORTS_BACKFILL_KEY), undefined, "the failed run was rolled back whole");
    assert.equal(db.getDb(), database, "a later getDb reuses the open handle");

    // Saving recomputes every port, so the graph works while the backfill is stuck.
    const session = sessions.getSession("s")!;
    const saved = sessions.saveGraph("s", {
      nodes: session.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, data: n.data })),
      edges: [],
      expectedVersion: session.graphVersion,
    });
    assert.equal(saved.graphVersion, session.graphVersion + 1);
  });
});
