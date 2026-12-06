import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * batchCells/batchRetry describe one run of a node (per-cell failure state, retry
 * mapping), so like imageUrl or batchImages they must disappear from copies,
 * templates and exported workflow docs — and must survive a plain session save.
 */

const BATCH_FIELDS = ["batchCells", "batchRetry"];

// ── 1. Clipboard / copy-paste ────────────────────────────────────────────────
import { PASTE_DROPPED_FIELDS, copySelection, buildPaste, sanitizeNodeData } from "../ui/src/lib/nodeClipboard.ts";
import { RUNTIME_DATA_FIELDS } from "../shared/workflow/runtimeFields.ts";
import { templateNodeInput } from "../lib/templateNodeInput.ts";
import { canvasGraphToWorkflow } from "../shared/workflow/fromCanvas.ts";
import { mock } from "node:test";
import type { GraphNode, GraphEdge } from "../ui/src/store/storeTypes.ts";
import type { SessionFull } from "../ui/src/lib/api-sessions.ts";

// storeGraphSave reaches ui/src/lib/devMode.ts, which reads Vite's import.meta.env —
// undefined under plain Node — so shim it before the dynamic import below.
mock.module(new URL("../ui/src/lib/devMode.ts", import.meta.url).href, {
  namedExports: {
    IS_DEV_UI: false,
    ENABLE_NODE_MODE: true,
    ENABLE_AGENT_MODE: true,
  },
});
// useAppStore instantiates at import time and reads localStorage for a browser id —
// provide a minimal localStorage so module init succeeds under plain Node.
if (typeof globalThis.localStorage === "undefined") {
  const mem = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
      setItem: (k: string, v: string) => { mem.set(k, String(v)); },
      removeItem: (k: string) => { mem.delete(k); },
      clear: () => { mem.clear(); },
      key: (i: number) => [...mem.keys()][i] ?? null,
      get length() { return mem.size; },
    },
    configurable: true,
  });
}

const baseData = (over: Record<string, unknown> = {}) => ({
  clientId: "nc_a",
  prompt: "a cat",
  model: "flux-1",
  provider: "fal",
  size: "1024x1024",
  n: 2,
  status: "ready",
  ...over,
} as never);

describe("sanitizeNodeData", () => {
  it("drops batchCells and batchRetry, keeps inputs", () => {
    const original = baseData({
      batchCells: [{ status: "failed", reasonCode: "FAL_RATE_LIMITED" }],
      batchRetry: { "1": 2 },
    });
    const out = sanitizeNodeData(original);
    for (const key of BATCH_FIELDS) {
      assert.equal(key in (out as unknown as Record<string, unknown>), false, `${key} should be dropped`);
    }
    assert.equal(out.prompt, "a cat");
    assert.equal(out.model, "flux-1");
  });
});

describe("copySelection/buildPaste", () => {
  it("a pasted node carries no batchCells/batchRetry", () => {
    const nodes = [
      { id: "A", type: "imageNode", position: { x: 0, y: 0 }, selected: true, data: baseData({
        clientId: "A",
        batchCells: [{ status: "failed", reasonCode: "FAL_RATE_LIMITED" }],
        batchRetry: { "1": 2 },
      }) },
      { id: "B", type: "imageNode", position: { x: 1, y: 0 }, selected: true, data: baseData({ clientId: "B" }) },
    ] as unknown as GraphNode[];
    const edges = [
      { id: "e1", source: "A", target: "B", selected: true },
    ] as unknown as GraphEdge[];
    const clip = copySelection({ nodes, edges });
    assert.ok(clip);
    const next = buildPaste({ nodes: [], edges: [] }, clip, () => "n1", { x: 0, y: 0 });
    const pasted = next.nodes.find((n) => n.id === "n1")!;
    for (const key of BATCH_FIELDS) {
      assert.equal(key in (pasted.data as Record<string, unknown>), false, `${key} must not survive paste`);
    }
    assert.equal(pasted.data.prompt, "a cat");
  });
});

// ── 2. Template input ────────────────────────────────────────────────────────
describe("templateNodeInput", () => {
  it("drops batchCells/batchRetry, keeps prompt-like inputs", () => {
    const out = templateNodeInput(baseData({
      batchCells: [{ status: "failed", reasonCode: "FAL_RATE_LIMITED" }],
      batchRetry: { "0": 1 },
    }));
    for (const key of BATCH_FIELDS) {
      assert.equal(key in out, false, `${key} must not be a template input`);
    }
    assert.equal(out.prompt, "a cat");
    assert.equal(out.model, "flux-1");
  });
});

// ── 3. Workflow export ───────────────────────────────────────────────────────
describe("canvasGraphToWorkflow", () => {
  it("keeps batchCells/batchRetry out of node params", () => {
    const workflow = canvasGraphToWorkflow({
      nodes: [
        { id: "n1", x: 0, y: 0, data: baseData({
          batchCells: [{ status: "failed", reasonCode: "FAL_RATE_LIMITED" }],
          batchRetry: { "0": 1 },
        }) },
      ],
      edges: [],
    });
    assert.equal(workflow.nodes.length, 1);
    for (const key of BATCH_FIELDS) {
      assert.equal(key in workflow.nodes[0]!.params, false, `${key} must not be a workflow param`);
    }
    assert.equal(workflow.nodes[0]!.params.prompt, "a cat");
  });
});

// ── 4. Session save keeps the fields ─────────────────────────────────────────
const TEST_DIR = mkdtempSync(join(tmpdir(), "imggen2-batch-fields-"));
process.env.IMGGEN2_CONFIG_DIR = TEST_DIR;
process.env.IMGGEN2_DB_PATH = join(TEST_DIR, "fields.db");

const graphSave = await import("../ui/src/store/storeGraphSave.ts");
const db = await import("../lib/db.ts");
const sessions = await import("../lib/sessionStore.ts");

after(() => {
  db.closeDb();
  rmSync(TEST_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("session save keeps batch run state", () => {
  it("mapSessionToGraph keeps batchCells/batchRetry in node data", () => {
    const session: SessionFull = {
      id: "s_batchfields",
      title: "batch fields",
      createdAt: 1,
      updatedAt: 1,
      graphVersion: 0,
      nodes: [
        { id: "n1", x: 0, y: 0, data: baseData({
          batchCells: [{ status: "failed", reasonCode: "FAL_RATE_LIMITED" }],
          batchRetry: { "0": 1 },
        }) },
      ],
      edges: [],
    } as unknown as SessionFull;
    const { graphNodes } = graphSave.mapSessionToGraph(session);
    const data = graphNodes[0]!.data as Record<string, unknown>;
    assert.deepEqual(data.batchCells, [{ status: "failed", reasonCode: "FAL_RATE_LIMITED" }]);
    assert.deepEqual(data.batchRetry, { "0": 1 });
  });

  it("saveGraph/getSession round-trip preserves batchCells/batchRetry", () => {
    sessions.createSession({ title: "batch state" });
    const id = sessions.listSessions()[0]!.id;
    sessions.saveGraph(id, {
      nodes: [
        { id: "n1", x: 10, y: 20, data: baseData({
          batchCells: [{ status: "failed", reasonCode: "FAL_RATE_LIMITED" }],
          batchRetry: { "0": 1 },
        }) },
      ],
      edges: [],
    });
    const loaded = sessions.getSession(id)!;
    const data = loaded.nodes[0]!.data as Record<string, unknown>;
    assert.deepEqual(data.batchCells, [{ status: "failed", reasonCode: "FAL_RATE_LIMITED" }]);
    assert.deepEqual(data.batchRetry, { "0": 1 });
  });
});

// ── 5. The paste allowlist stays a superset of RUNTIME_DATA_FIELDS ──────────
it("PASTE_DROPPED_FIELDS is a superset of RUNTIME_DATA_FIELDS", () => {
  for (const key of RUNTIME_DATA_FIELDS) {
    assert.ok(PASTE_DROPPED_FIELDS.has(key), key);
  }
});
