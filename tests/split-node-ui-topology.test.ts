import assert from "node:assert/strict";
import { test } from "node:test";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The canvas and the engine see the same graph: a split node (layers, segment) is no generation node for any place that asks, and the
 * walk up from a node ends at it, as the server's `imageAncestors` does (it only follows generation nodes). So gen1 -> split -> gen2
 * leaves gen1 a leaf of its own, a run is never planned through a split node, and the image-node recovery never reads one.
 */

interface Kit {
  executionTargets(nodes: unknown[], missingOnly: boolean): Array<{ id: string }>;
  previewTargets(nodes: unknown[], edges: unknown[]): string[];
  upstreamNodeIds(nodes: unknown[], edges: unknown[], target: string): string[];
  hasUpstreamNodes(nodes: unknown[], edges: unknown[], nodeId: string): boolean;
  isDirectRunNode(node: unknown): boolean;
  isSplitNode(node: unknown): boolean;
  splitBlockedTargets(nodes: unknown[], edges: unknown[], targets: string[]): string[];
  runnableTargets(nodes: unknown[], edges: unknown[], ids: string[]): { ids: string[]; skipped: number };
  translate(locale: string, key: string): string;
}
let kit: Promise<Kit> | undefined;
const loadKit = () => kit ??= loadUiModule<Kit>(`
  export { executionTargets } from "./ui/src/lib/nodeExecutionConsent.ts";
  export { previewTargets } from "./ui/src/lib/dirtyPreview.ts";
  export { upstreamNodeIds, hasUpstreamNodes } from "./ui/src/lib/nodeRunPlan.ts";
  export { isDirectRunNode, isSplitNode } from "./ui/src/lib/splitNodeKind.ts";
  export { splitBlockedTargets } from "./ui/src/lib/splitNodeRunGuard.ts";
  export { runnableTargets } from "./ui/src/components/node-canvas/useConfirmedNodeBatchRun.ts";
  export { translate } from "./ui/src/i18n/translate.ts";
`);

const node = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { clientId: id, status: "empty", ...data } as Record<string, unknown> });
const imageNode = (id: string, data: Record<string, unknown> = {}) => node(id, "imageNode", data);
const layersNode = (id: string, picked: string | null = null) =>
  node("" + id, "layersNode", { nodeType: "image-layers", ...(picked ? { serverNodeId: picked, imageUrl: `/generated/${picked}.png` } : {}) });
const segmentNode = (id: string) => node(id, "segmentNode", { nodeType: "image-segment" });
const edge = (id: string, source: string, target: string, targetHandle: string, sourceHandle = "image-out") => ({ id, source, target, sourceHandle, targetHandle });

/** Every kind of node the canvas has, and whether it is a generation node (only an image node is). */
const KINDS: ReadonlyArray<readonly [string, ReturnType<typeof node>, boolean]> = [
  ["image", imageNode("x"), true],
  ["element reference", node("x", "elementReferenceNode", { nodeType: "element-reference" }), false],
  ["image save", node("x", "imageSaveNode", { nodeType: "image-save" }), false],
  ["text save", node("x", "textSaveNode", { nodeType: "text-save" }), false],
  ["text", node("x", "textNode", { nodeType: "text-input" }), false],
  ["mpw", node("x", "mpwNode", { nodeType: "mpw" }), false],
  ["grok video", node("x", "videoNode", { nodeType: "video-generate" }), false],
  ["fal video", node("x", "falVideoNode", { nodeType: "fal-video" }), false],
  ["layers", layersNode("x"), false],
  ["segment", segmentNode("x"), false],
];

test("one verdict at every pure place that asks whether a node is a generation node", async () => {
  const ui = await loadKit();
  for (const [name, subject, generation] of KINDS) {
    const target = imageNode("t");
    const edges = [edge("e", "x", "t", "img1")];
    assert.equal(ui.executionTargets([subject], false).length === 1, generation, `${name}: the targets of an explicit run`);
    assert.equal(ui.previewTargets([subject], []).includes("x"), generation, `${name}: the leaves of the changed marks`);
    assert.equal(ui.upstreamNodeIds([subject, target], edges, "t").includes("x"), generation, `${name}: what a run up to a node runs first`);
    assert.equal(ui.hasUpstreamNodes([subject, target], edges, "t"), generation, `${name}: whether something would run before a node`);
  }
  for (const [name, subject] of KINDS) {
    assert.equal(ui.isDirectRunNode(subject), ["grok video", "fal video", "layers", "segment"].includes(name), `${name}: run by its own button`);
    assert.equal(ui.isSplitNode(subject), name === "layers" || name === "segment", name);
  }
});

test("a node that carries only its persisted nodeType (a saved graph before the renderer was set) is a split node too", async () => {
  const ui = await loadKit();
  assert.equal(ui.isSplitNode({ id: "a", type: "imageNode", data: { nodeType: "image-layers" } }), true);
  assert.equal(ui.isSplitNode({ id: "a", type: "imageNode", data: { nodeType: "image-segment" } }), true);
  assert.equal(ui.isSplitNode({ id: "a", type: "imageNode", data: {} }), false);
});

test("the walk up from a node ends at a split node: gen1 -> split -> gen2 leaves gen1 a leaf, as the server's ancestors do", async () => {
  const ui = await loadKit();
  const nodes = [imageNode("gen0"), imageNode("gen1"), layersNode("split", "base"), imageNode("gen2")];
  const edges = [edge("e0", "gen0", "gen1", "img1"), edge("e1", "gen1", "split", "source-in"), edge("e2", "split", "gen2", "img1")];
  assert.deepEqual(ui.upstreamNodeIds(nodes, edges, "gen2"), [], "gen2 reads the split node's file; what made that file is not run for it");
  assert.deepEqual(ui.upstreamNodeIds(nodes, edges, "gen1"), ["gen0"]);
  assert.equal(ui.hasUpstreamNodes(nodes, edges, "gen2"), false, "nothing is run before gen2 by a click on it");
  assert.deepEqual(ui.previewTargets(nodes, edges), ["gen1", "gen2"], "gen1 is no longer read by a generation node, so its changed mark is asked for");
  // Another generation parent is still walked up to.
  const both = [...nodes, imageNode("gen3")];
  const bothEdges = [...edges, edge("e3", "gen3", "gen2", "img2")];
  assert.deepEqual(ui.upstreamNodeIds(both, bothEdges, "gen2"), ["gen3"]);
  assert.equal(ui.hasUpstreamNodes(both, bothEdges, "gen2"), true);
});

test("targets that read a split node with no result are left out and counted; the rest still run", async () => {
  const ui = await loadKit();
  const nodes = [layersNode("split"), imageNode("gen1"), imageNode("gen2"), imageNode("gen3"), imageNode("free")];
  const edges = [edge("e1", "split", "gen1", "img1"), edge("e2", "gen1", "gen2", "img1"), edge("e3", "split", "gen3", "img2")];
  assert.deepEqual(ui.splitBlockedTargets(nodes, edges, ["gen1", "gen2", "gen3", "free"]), ["gen1", "gen2", "gen3"], "a target is blocked by what it runs after, too");
  assert.deepEqual(ui.runnableTargets(nodes, edges, ["gen1", "gen2", "gen3", "free"]), { ids: ["free"], skipped: 3 });
  // Once the split node has a result nothing is blocked.
  const done = [layersNode("split", "base"), ...nodes.slice(1)];
  assert.deepEqual(ui.splitBlockedTargets(done, edges, ["gen1", "gen2", "gen3", "free"]), []);
  assert.deepEqual(ui.runnableTargets(done, edges, ["gen1", "free"]), { ids: ["gen1", "free"], skipped: 0 });
});

test("a split node wired into a prompt writer blocks the node the writer feeds, unless the writer is switched off", async () => {
  const ui = await loadKit();
  const writer = (on: boolean) => node("mpw", "mpwNode", { nodeType: "mpw", mpwEnabled: on });
  const nodes = (on: boolean) => [node("text", "textNode", { nodeType: "text-input" }), writer(on), segmentNode("split"), imageNode("gen")];
  const edges = [edge("p1", "text", "mpw", "prompt-in", "prompt-out"), edge("p2", "mpw", "gen", "prompt-in", "prompt-out"), edge("r1", "split", "mpw", "refs-in")];
  assert.deepEqual(ui.splitBlockedTargets(nodes(true), edges, ["gen"]), ["gen"]);
  assert.deepEqual(ui.splitBlockedTargets(nodes(false), edges, ["gen"]), [], "a writer that is off is shown nothing");
});

const json = (value: unknown) => Response.json(value);

test("a split node is no target of a run up to it: the store says so and sends nothing", async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    store.setState({ locale: "en", uiMode: "node", activeSessionId: "session", activeSessionGraphVersion: 1, sessionLoading: false,
      graphNodes: [layersNode("split", "base"), imageNode("gen")] as never, graphEdges: [edge("e", "split", "gen", "img1")] as never, scheduleGraphSave() {}, recordGraphHistory() {} });
    assert.equal(await f.runtime.runNodePlanImpl("split", "upstream", store.setState, store.getState), false);
    assert.equal(store.getState().toast?.message, (await loadKit()).translate("en", "splitNode.toast.ownButton"));
    // ... and a split node is never an extra target of another node's run.
    assert.equal(await f.runtime.runNodePlanImpl("gen", "upstream", store.setState, store.getState, async () => null, { targets: ["split"] }), false);
    assert.equal(f.requests.filter((request) => request.method === "POST").length, 0);
    assert.equal(f.requests.filter((request) => new URL(request.url).pathname === "/api/runs").length, 0, "not even a dry run was asked for");
  });
});

test("the node batch never takes a split node", async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    store.setState({ locale: "en", uiMode: "node", activeSessionId: "session", graphNodes: [layersNode("split", "base"), segmentNode("seg")] as never, graphEdges: [] });
    await f.runtime.runNodeBatchImpl("regenerate-all", store.setState, store.getState, ["split", "seg"]);
    // Only split nodes were chosen: the notice says why they were not run, not that nothing was chosen.
    assert.equal(store.getState().toast?.message, (await loadKit()).translate("en", "splitNode.toast.ownButton"));
    assert.equal(f.requests.filter((request) => request.method === "POST").length, 0);
  });
});

test("image-node recovery does not touch a split node, even when the ledger knows a run under the same request id", async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    const results = { engine: "kie-layers", state: "running", requestId: "layers-1", source: { filename: "up.png" }, items: [], pick: null };
    const split = layersNode("split");
    split.data = { ...split.data, pendingRequestId: "layers-1", recoveryRequestId: "layers-1", split: results };
    // The same fields on an image node are what recovery reads; it is the control that shows the setup is live.
    const control = imageNode("control", { pendingRequestId: "layers-1", recoveryRequestId: "layers-1", status: "pending" });
    store.setState({ uiMode: "node", activeSessionId: "session", graphNodes: [split, control] as never, graphEdges: [], inFlight: [], activeGenerations: 0 });
    const lookedUp: string[] = [];
    f.route("GET", "/api/runs", (request) => {
      lookedUp.push(new URL(request.url).searchParams.get("requestId") ?? "");
      return json({ runs: [{ schema: "imggen2.run/1", runId: "run_layers", requestId: "layers-1", state: "failed", steps: [
        { stepId: "stp_1", ordinal: 0, nodeId: "layers", nodeType: "classic.layers", requestId: "layers-1", state: "failed", attempts: [], reuse: { policy: "never", candidate: null, applied: false } }] }] });
    });
    f.route("GET", "/api/history", () => json({ items: [{ filename: "h.png", url: "/generated/h.png", nodeId: "h", createdAt: Date.now(), provider: "oauth", sessionId: "session",
      clientNodeId: "split", requestId: "layers-1" }] }));
    const before = structuredClone(store.getState().graphNodes.find((entry) => entry.id === "split"));
    await f.runtime.recoverGraphNodesFromHistory(store.getState, store.setState);
    assert.deepEqual(store.getState().graphNodes.find((entry) => entry.id === "split"), before, "the split node is exactly as it was");
    assert.notDeepEqual(store.getState().graphNodes.find((entry) => entry.id === "control")!.data.status, "pending", "the control node took the ledger's verdict");
    assert.ok(lookedUp.length >= 1 && lookedUp.every((key) => key === "layers-1"));
    assert.ok(f.requests.every((request) => request.method === "GET"), "recovery only reads");
  });
});

test("a split node without a result is no recovery candidate: no history is read for it", async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    store.setState({ uiMode: "node", activeSessionId: "session", graphNodes: [layersNode("split"), segmentNode("seg")] as never, graphEdges: [], inFlight: [], activeGenerations: 0 });
    await f.runtime.recoverGraphNodesFromHistory(store.getState, store.setState);
    assert.equal(f.requests.filter((request) => new URL(request.url).pathname === "/api/history").length, 0);
  });
});
