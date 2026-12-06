import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEST_DIR = mkdtempSync(join(tmpdir(), "imggen2-backfill-race-"));
const DB_PATH = join(TEST_DIR, "sessions.db");
process.env.IMGGEN2_CONFIG_DIR = TEST_DIR;
process.env.IMGGEN2_DB_PATH = DB_PATH;

const db = await import("../lib/db.ts");
const { EDGE_PORTS_BACKFILL_KEY, backfillEdgePorts } = await import("../lib/edgePortBackfill.ts");

after(() => {
  rmSync(TEST_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** A database as P2 left it: edges without ports and no backfill marker. */
function legacyDatabase() {
  db.getDb();
  db.closeDb();
  const raw = new Database(DB_PATH);
  raw.exec(`
    DELETE FROM edges; DELETE FROM nodes; DELETE FROM sessions;
    INSERT INTO sessions (id, title, created_at, updated_at) VALUES ('s', 't', 1, 1);
    INSERT INTO nodes (session_id, id, x, y, data) VALUES ('s', 'a', 0, 0, '{}'), ('s', 'b', 0, 0, '{}'), ('s', 't', 0, 0, '{}');
    INSERT INTO edges (session_id, id, source, target, data) VALUES ('s', 'e1', 'a', 't', '{}'), ('s', 'e2', 'b', 't', '{}');
  `);
  raw.prepare("DELETE FROM _meta WHERE key = ?").run(EDGE_PORTS_BACKFILL_KEY);
  raw.close();
}

/** The connection decides "backfill still due", then another start finishes the same work first. */
function loseTheRace(connection: Database.Database, otherStartFinishes: () => void): Database.Database {
  return new Proxy(connection, {
    get(target, property) {
      if (property === "transaction") {
        return (fn: (...args: unknown[]) => unknown) => {
          const run = target.transaction(fn);
          const wrapped = (...args: unknown[]) => { otherStartFinishes(); return run(...args); };
          wrapped.immediate = (...args: unknown[]) => { otherStartFinishes(); return run.immediate(...args); };
          return wrapped;
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("two starts converting the same database", () => {
  it("the one that arrives second finds the marker, writes nothing and does not fail", () => {
    legacyDatabase();
    const first = new Database(DB_PATH);
    const second = new Database(DB_PATH);
    try {
      let firstRewrote = -1;
      const racing = loseTheRace(second, () => { if (firstRewrote < 0) firstRewrote = backfillEdgePorts(first); });
      const secondRewrote = backfillEdgePorts(racing);
      assert.equal(firstRewrote, 2, "the first start converted both edges");
      assert.equal(secondRewrote, 0, "the second start had nothing left to do");
      const edges = first.prepare("SELECT id, data FROM edges ORDER BY rowid").all() as Array<{ id: string; data: string }>;
      assert.deepEqual(edges.map((e) => [e.id, (JSON.parse(e.data) as { toPort: string }).toPort]), [["e1", "source"], ["e2", "refs"]]);
      assert.equal((first.prepare("SELECT COUNT(*) AS n FROM _meta WHERE key = ?").get(EDGE_PORTS_BACKFILL_KEY) as { n: number }).n, 1);
    } finally { first.close(); second.close(); }
  });

  it("calling it again on the same connection stays a no-op", () => {
    const connection = new Database(DB_PATH);
    try {
      assert.equal(backfillEdgePorts(connection), 0);
      assert.equal(backfillEdgePorts(connection), 0);
    } finally { connection.close(); }
  });
});
