import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface Fixture {
  title: string;
  nodes: Array<{ id: string; x: number; y: number; data: Record<string, unknown> }>;
  edges: Array<{ id: string; source: string; target: string; data: Record<string, unknown> }>;
  expected: {
    edges: Record<string, [string, number]>;
    nodes: Record<string, { parent: string | null; extras: string[] }>;
  };
}

const FIXTURE_DIR = join(import.meta.dirname, "fixtures", "graph-sessions");
const fixtures = new Map<string, Fixture>(
  readdirSync(FIXTURE_DIR).filter((name) => name.endsWith(".json")).sort()
    .map((name) => [name.replace(/\.json$/, ""), JSON.parse(readFileSync(join(FIXTURE_DIR, name), "utf8")) as Fixture]),
);

import { legacyNormalize } from "./_legacyGraphRule.ts";

const TEST_DIR = mkdtempSync(join(tmpdir(), "imggen2-graph-roundtrip-"));
const DB_PATH = join(TEST_DIR, "legacy.db");
process.env.IMGGEN2_CONFIG_DIR = TEST_DIR;
process.env.IMGGEN2_DB_PATH = DB_PATH;

// A database as P2 left it: no graph_version column, no edge ports, no _meta marker. Rows go
// in as the old saveGraph wrote them (nodes and edges in payload order, data as JSON).
const legacy = new Database(DB_PATH);
legacy.exec(`
  CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT 'Untitled', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE TABLE nodes (session_id TEXT NOT NULL, id TEXT NOT NULL, x REAL NOT NULL DEFAULT 0, y REAL NOT NULL DEFAULT 0, data TEXT NOT NULL DEFAULT '{}', PRIMARY KEY (session_id, id));
  CREATE TABLE edges (session_id TEXT NOT NULL, id TEXT NOT NULL, source TEXT NOT NULL, target TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}', PRIMARY KEY (session_id, id));
`);
for (const [name, fixture] of fixtures) {
  // The parent fields the pre-P3 saveGraph stored next to the node's own data.
  const links = legacyNormalize(fixture.nodes, fixture.edges);
  legacy.prepare("INSERT INTO sessions (id, title, created_at, updated_at) VALUES (?, ?, 1, 1)").run(name, fixture.title);
  for (const node of fixture.nodes) {
    legacy.prepare("INSERT INTO nodes (session_id, id, x, y, data) VALUES (?, ?, ?, ?, ?)")
      .run(name, node.id, node.x, node.y, JSON.stringify({ ...node.data, ...links.get(node.id) }));
  }
  for (const edge of fixture.edges) {
    legacy.prepare("INSERT INTO edges (session_id, id, source, target, data) VALUES (?, ?, ?, ?, ?)")
      .run(name, edge.id, edge.source, edge.target, JSON.stringify(edge.data));
  }
}
const rawEdgeData = (session: string) => (legacy.prepare("SELECT id, data FROM edges WHERE session_id = ? ORDER BY rowid").all(session) as Array<{ id: string; data: string }>)
  .map((row) => ({ id: row.id, data: JSON.parse(row.data) as Record<string, unknown> }));
const legacyHadNoPorts = [...fixtures.keys()].every((name) => rawEdgeData(name).every((row) => !("toPort" in row.data)));
legacy.close();

const db = await import("../lib/db.ts");
const sessions = await import("../lib/sessionStore.ts");
const { deriveParentServerNodeIds } = await import("../ui/src/lib/nodeGraph.ts");
const { canvasGraphToWorkflow } = await import("../shared/workflow/fromCanvas.ts");
const { validateWorkflow } = await import("../shared/workflow/validate.ts");
const { EDGE_PORTS_BACKFILL_KEY, backfillEdgePorts } = await import("../lib/edgePortBackfill.ts");

after(() => {
  db.closeDb();
  rmSync(TEST_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

type Stored = NonNullable<ReturnType<typeof sessions.getSession>>;
const portsOf = (session: Stored) => Object.fromEntries(session.edges.map((edge) => [edge.id, [edge.data.toPort, edge.data.toIndex]]));
const parentsOf = (session: Stored) => Object.fromEntries(session.nodes.map((node) => [
  node.id, { parent: node.data.parentServerNodeId ?? null, extras: node.data.extraParentServerNodeIds ?? [] },
]));

/** What the canvas sends back: positions, node data, and handles only; never ports. */
function saveLikeTheCanvas(session: Stored, edgeOrder: (edges: Stored["edges"]) => Stored["edges"] = (edges) => edges) {
  const uiNodes = session.nodes.map((node) => ({
    id: node.id,
    type: node.data.nodeType === "text-input" ? "textNode" : node.data.nodeType === "mpw" ? "mpwNode"
      : node.data.nodeType === "element-reference" ? "elementReferenceNode" : "imageNode",
    position: { x: node.x, y: node.y },
    data: node.data,
  }));
  const uiEdges = edgeOrder(session.edges).map((edge) => ({
    id: edge.id, source: edge.source, target: edge.target,
    sourceHandle: (edge.data.sourceHandle as string | null) ?? null, targetHandle: (edge.data.targetHandle as string | null) ?? null,
  }));
  const derived = deriveParentServerNodeIds(uiNodes as never, uiEdges as never) as unknown as typeof uiNodes;
  return sessions.saveGraph(session.id, {
    nodes: derived.map((node) => ({ id: node.id, x: node.position.x, y: node.position.y, data: node.data })),
    edges: uiEdges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target, data: { sourceHandle: edge.sourceHandle, targetHandle: edge.targetHandle } })),
    expectedVersion: session.graphVersion,
  });
}

describe("legacy sessions become explicit ports", () => {
  it("started from a database with no ports at all", () => {
    assert.ok(legacyHadNoPorts);
    assert.ok(fixtures.size >= 4);
  });

  it("the first open converts every edge once and records it", () => {
    const database = db.getDb();
    assert.ok(database.prepare("SELECT 1 FROM _meta WHERE key = ?").get(EDGE_PORTS_BACKFILL_KEY));
    for (const [name, fixture] of fixtures) {
      const session = sessions.getSession(name)!;
      assert.deepEqual(portsOf(session), fixture.expected.edges, name);
      // Converting is not an edit: the version stays where it was.
      assert.equal(session.graphVersion, 0, name);
    }
  });

  it("running the conversion again changes nothing", () => {
    const database = db.getDb();
    const before = database.prepare("SELECT session_id, id, data FROM edges ORDER BY session_id, rowid").all();
    assert.equal(backfillEdgePorts(database), 0);
    database.prepare("DELETE FROM _meta WHERE key = ?").run(EDGE_PORTS_BACKFILL_KEY);
    assert.equal(backfillEdgePorts(database), 0, "ports that exist are kept, so nothing is rewritten");
    assert.deepEqual(database.prepare("SELECT session_id, id, data FROM edges ORDER BY session_id, rowid").all(), before);
  });
});

describe("load, convert, save, load keeps the meaning of every session", () => {
  for (const [name, fixture] of fixtures) {
    it(`${name}: a canvas save in stored order`, () => {
      const loaded = sessions.getSession(name)!;
      const result = saveLikeTheCanvas(loaded);
      assert.equal(result.graphVersion, loaded.graphVersion + 1);
      const reloaded = sessions.getSession(name)!;
      assert.deepEqual(portsOf(reloaded), fixture.expected.edges);
      assert.deepEqual(parentsOf(reloaded), { ...parentsOf(loaded) });
      for (const [id, want] of Object.entries(fixture.expected.nodes)) assert.deepEqual(parentsOf(reloaded)[id], want, id);
      assert.deepEqual(reloaded.edges.map((e) => [e.id, e.source, e.target]), loaded.edges.map((e) => [e.id, e.source, e.target]));
      assert.deepEqual(reloaded.nodes.map((n) => [n.id, n.x, n.y]), loaded.nodes.map((n) => [n.id, n.x, n.y]));
    });

    it(`${name}: a save that sends the stored ports back in another order keeps them`, () => {
      const loaded = sessions.getSession(name)!;
      sessions.saveGraph(name, {
        nodes: loaded.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, data: n.data })),
        edges: [...loaded.edges].reverse().map((e) => ({ id: e.id, source: e.source, target: e.target, data: e.data })),
        expectedVersion: loaded.graphVersion,
      });
      const reloaded = sessions.getSession(name)!;
      assert.deepEqual(portsOf(reloaded), fixture.expected.edges);
      for (const [id, want] of Object.entries(fixture.expected.nodes)) assert.deepEqual(parentsOf(reloaded)[id], want, id);
    });

    it(`${name}: converts to a valid imggen2.workflow/1 document`, () => {
      const stored = sessions.getSession(name)!;
      const workflow = canvasGraphToWorkflow(stored);
      const result = validateWorkflow(workflow);
      assert.deepEqual(result.issues, []);
      const toByEdge = new Map(workflow.edges.map((e, i) => [stored.edges[i]!.id, [e.to.port, e.index]]));
      assert.deepEqual(Object.fromEntries(toByEdge), fixture.expected.edges);
      assert.equal(workflow.nodes.length, fixture.nodes.length);
      for (const n of workflow.nodes) {
        assert.equal("serverNodeId" in n.params || "parentServerNodeId" in n.params, false, "run state is not a parameter");
      }
    });
  }
});
