import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { build, stop } from "esbuild";
import type { estimateOfPlan as EstimateOfPlan, policyRun as PolicyRun, runAvailability as RunAvailability } from "../ui/src/components/node-canvas/useConfirmedNodeBatchRun.ts";
import type { RunPlanView } from "../ui/src/lib/api-runs.ts";
import type { GraphNode, ImageNodeData } from "../ui/src/store/storeTypes.ts";
import type { ClientNodeId } from "../ui/src/lib/graph.ts";

/** What the run bar says before anything is pressed (plan v2 M10): why a run cannot start, how the policy goes to the run, and the size of the run. */

interface Model { estimateOfPlan: typeof EstimateOfPlan; policyRun: typeof PolicyRun; runAvailability: typeof RunAvailability }
// The module draws a hook over the app store, which reads `import.meta.env`: it is bundled for the browser like the credit invariant harness does.
async function load(): Promise<Model> {
  try {
    const result = await build({
      stdin: { resolveDir: fileURLToPath(new URL("../", import.meta.url)), loader: "ts", contents: 'export { estimateOfPlan, policyRun, runAvailability } from "./ui/src/components/node-canvas/useConfirmedNodeBatchRun.ts";' },
      bundle: true, write: false, format: "iife", globalName: "runBarModel", platform: "browser", logLevel: "silent",
      nodePaths: [fileURLToPath(new URL("../ui/node_modules", import.meta.url))], define: { "import.meta.env": "{}" },
    });
    // The store reads its saved preferences while the module loads; there are none.
    const hadStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } });
    try {
      return new Function(`${result.outputFiles[0]!.text}\nreturn runBarModel;`)() as Model;
    } finally {
      if (hadStorage) Object.defineProperty(globalThis, "localStorage", hadStorage); else Reflect.deleteProperty(globalThis, "localStorage");
    }
  } finally { await stop(); }
}
const { estimateOfPlan, policyRun, runAvailability } = await load();

const data = (id: string, extra: Partial<ImageNodeData> = {}): ImageNodeData => ({ clientId: id as ClientNodeId, serverNodeId: null, parentServerNodeId: null, prompt: "p", imageUrl: null, status: "empty", pendingRequestId: null, pendingPhase: null, ...extra });
const image = (id: string, selected = false): GraphNode => ({ id, type: "imageNode", position: { x: 0, y: 0 }, selected, data: data(id) });
const many = (count: number, selected: number): GraphNode[] => Array.from({ length: count }, (_, index) => image(`n${index}`, index < selected));
const state = (nodes: GraphNode[]) => ({ graphNodes: nodes, graphEdges: [] });

describe("runAvailability: the reason is known before the button is pressed", () => {
  it("a run of the whole graph is possible up to eight nodes", () => {
    assert.deepEqual(runAvailability(state(many(8, 0)), "all", "needed").block, null);
    assert.deepEqual(runAvailability(state(many(9, 0)), "all", "needed"), { ids: many(9, 0).map((entry) => entry.id), block: "tooMany" });
  });
  it("the target 'selected' needs a selection, and choosing a node does not change the target", () => {
    assert.equal(runAvailability(state(many(3, 0)), "selected", "needed").block, "noSelection");
    assert.equal(runAvailability(state(many(3, 2)), "selected", "needed").block, null);
    // The target is what was asked for: with nodes chosen, "all" still plans every node.
    assert.equal(runAvailability(state(many(3, 1)), "all", "needed").ids.length, 3);
  });
  it("'only what changed' takes one node", () => {
    assert.equal(runAvailability(state(many(3, 0)), "all", "dirty").block, "dirtyNeedsOne");
    assert.equal(runAvailability(state(many(3, 1)), "selected", "dirty").block, null);
    assert.equal(runAvailability(state(many(3, 2)), "selected", "dirty").block, "dirtyNeedsOne");
  });
  it("a selection nothing in it can run is blocked before the press ('unrunnable'); the bar names which kind has its own button", () => {
    const nodes: GraphNode[] = [{ ...image("v", true), type: "videoNode", data: data("v", { nodeType: "video-generate" } as Partial<ImageNodeData>) }];
    assert.deepEqual(runAvailability(state(nodes), "selected", "needed"), { ids: [], block: "unrunnable" });
  });
  it("'run all' with nothing a batch makes is not blocked: the press says which node has its own button", () => {
    const nodes: GraphNode[] = [{ ...image("v"), type: "videoNode", data: data("v", { nodeType: "video-generate" } as Partial<ImageNodeData>) }];
    assert.deepEqual(runAvailability(state(nodes), "all", "needed"), { ids: [], block: null });
  });
});

describe("policyRun", () => {
  it("is the mapping the run used before the bar was split", () => {
    assert.deepEqual(policyRun("needed"), { mode: "upstream", reuse: "if-same-input", upstreamReuse: "if-same-input" });
    assert.deepEqual(policyRun("missing-only"), { mode: "upstream", reuse: "never", upstreamReuse: "if-same-input" });
    assert.deepEqual(policyRun("regenerate-all"), { mode: "upstream", reuse: "never", upstreamReuse: "never" });
    assert.deepEqual(policyRun("dirty"), { mode: "dirty", reuse: "if-same-input", upstreamReuse: "if-same-input" });
  });
});

describe("estimateOfPlan: the line states only what the server's plan states", () => {
  const plan = (estimate: Partial<RunPlanView["summary"]["estimate"]>): RunPlanView => ({
    requestId: "qp", mode: "upstream", planHash: "h", spendCap: null, steps: [], unchanged: [],
    summary: { run: 1, reuse: 0, unchanged: 0, estimate: { byUnit: {}, spend: 0, unavailableSteps: 0, ...estimate } },
  });
  it("gives the images of the user's own account and the credits", () => {
    assert.deepEqual(estimateOfPlan(plan({ byUnit: { images: 2, credits: 6 } })), { kind: "estimate", images: 2, credits: 6, provisional: false });
  });
  it("marks a start (provisional) price, which is never a ceiling", () => {
    assert.deepEqual(estimateOfPlan(plan({ byUnit: { credits: 6 }, provisionalSteps: 1 })), { kind: "estimate", images: 0, credits: 6, provisional: true });
  });
  it("says nothing when a step has no price or nothing is sent", () => {
    assert.deepEqual(estimateOfPlan(plan({ byUnit: { credits: 6 }, unavailableSteps: 1 })), { kind: "idle" });
    assert.deepEqual(estimateOfPlan(plan({ byUnit: {} })), { kind: "idle" });
  });
});
