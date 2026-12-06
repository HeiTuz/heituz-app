import { after, it } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * P3 gate: a development-database copy in the old (pre-P3) shape converts and saves back with the node data intact.
 * The old save silently turned node data over 100,000 characters into {}; a 300,000-character prompt, Korean text, emoji and
 * nested objects must now come back byte for byte, and only the two derived parent fields may be added.
 */
const TEST_DIR = mkdtempSync(join(tmpdir(), "imggen2-graph-fidelity-"));
const DB_PATH = join(TEST_DIR, "legacy.db");
process.env.IMGGEN2_CONFIG_DIR = TEST_DIR;
process.env.IMGGEN2_DB_PATH = DB_PATH;

const BIG_PROMPT = "한글 프롬프트 😀 \"quote\"\n".repeat(15_000);
const nodes = [
  { id: "t1", x: 10.5, y: -20, data: { nodeType: "text-input", prompt: BIG_PROMPT, tags: ["a", "b"], nested: { deep: { n: [1, 2.5, null, true] } } } },
  { id: "i1", x: 300, y: 40, data: { nodeType: "image", prompt: "p", imageUrl: "/generated/a.png", serverNodeId: "srv-1", status: "done", options: { size: "1:1" } } },
];
const edges = [{ id: "e1", source: "t1", target: "i1", data: { sourceHandle: "text-out", targetHandle: "prompt-in", custom: { keep: "me" } } }];

const legacy = new Database(DB_PATH);
legacy.exec(`
  CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT 'Untitled', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE TABLE nodes (session_id TEXT NOT NULL, id TEXT NOT NULL, x REAL NOT NULL DEFAULT 0, y REAL NOT NULL DEFAULT 0, data TEXT NOT NULL DEFAULT '{}', PRIMARY KEY (session_id, id));
  CREATE TABLE edges (session_id TEXT NOT NULL, id TEXT NOT NULL, source TEXT NOT NULL, target TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}', PRIMARY KEY (session_id, id));
`);
legacy.prepare("INSERT INTO sessions (id, title, created_at, updated_at) VALUES ('s1', '사본', 1, 1)").run();
for (const n of nodes) legacy.prepare("INSERT INTO nodes (session_id, id, x, y, data) VALUES ('s1', ?, ?, ?, ?)").run(n.id, n.x, n.y, JSON.stringify(n.data));
for (const e of edges) legacy.prepare("INSERT INTO edges (session_id, id, source, target, data) VALUES ('s1', ?, ?, ?, ?)").run(e.id, e.source, e.target, JSON.stringify(e.data));
legacy.close();

const db = await import("../lib/db.ts");
const sessions = await import("../lib/sessionStore.ts");
after(() => {
  db.closeDb();
  rmSync(TEST_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const DERIVED = ["parentServerNodeId", "extraParentServerNodeIds"];
const withoutDerived = (data: Record<string, unknown>) => Object.fromEntries(Object.entries(data).filter(([key]) => !DERIVED.includes(key)));
const dataById = (session: NonNullable<ReturnType<typeof sessions.getSession>>) => Object.fromEntries(session.nodes.map((n) => [n.id, withoutDerived(n.data)]));

it("a legacy copy loads with its node data whole, a large prompt included", () => {
  const loaded = sessions.getSession("s1")!;
  assert.deepEqual(dataById(loaded), Object.fromEntries(nodes.map((n) => [n.id, n.data])));
  assert.equal((loaded.nodes.find((n) => n.id === "t1")!.data.prompt as string).length, BIG_PROMPT.length);
});

it("load, save as the canvas does, load again: node data, positions and edge data keep their meaning", () => {
  const loaded = sessions.getSession("s1")!;
  const result = sessions.saveGraph("s1", {
    nodes: loaded.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, data: n.data })),
    edges: loaded.edges.map((e) => ({ id: e.id, source: e.source, target: e.target, data: { sourceHandle: e.data.sourceHandle, targetHandle: e.data.targetHandle, custom: e.data.custom } })),
    expectedVersion: loaded.graphVersion,
  });
  assert.equal(result.graphVersion, loaded.graphVersion + 1);
  const reloaded = sessions.getSession("s1")!;
  assert.deepEqual(dataById(reloaded), Object.fromEntries(nodes.map((n) => [n.id, n.data])), "no data became {} and none was cut");
  assert.deepEqual(reloaded.nodes.map((n) => [n.id, n.x, n.y]), nodes.map((n) => [n.id, n.x, n.y]));
  assert.deepEqual(reloaded.edges.map((e) => [e.id, e.source, e.target, e.data.custom]), [["e1", "t1", "i1", { keep: "me" }]]);
  assert.equal(reloaded.title, "사본");
});

it("a save over the limit is refused and the stored data stays whole instead of turning into {}", () => {
  const before = sessions.getSession("s1")!;
  assert.throws(() => sessions.saveGraph("s1", {
    nodes: [{ id: "t1", x: 0, y: 0, data: { nodeType: "text-input", prompt: "x".repeat(2_500_000) } }], edges: [], expectedVersion: before.graphVersion,
  }), (error: unknown) => /GRAPH_PAYLOAD_TOO_LARGE/.test(JSON.stringify(error) + String(error) + String((error as { code?: string }).code)));
  const after = sessions.getSession("s1")!;
  assert.equal(after.graphVersion, before.graphVersion);
  assert.deepEqual(dataById(after), dataById(before));
});
