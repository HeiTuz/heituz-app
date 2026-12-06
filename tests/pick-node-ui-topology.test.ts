import assert from "node:assert/strict";
import { test } from "node:test";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";
import { loadUiModule } from "./_renderUi.ts";
import { canvasGraphToWorkflow, pickUpstreamOfWorkflow, savedPickOutput } from "../shared/index.ts";

/**
 * The canvas, the server and the CLI see the same graph: a pick node (image.pick) is no generation node for any place that asks, the walk
 * up from a node ends at it, a node that reads one with nothing to hand on is left out and counted, and the image-node recovery never
 * reads one (it would fill the node with another node's picture). The pick's output is derived by the one shared judgement, so the
 * canvas hands on a file exactly when the saved graph gives the server and the CLI the same file.
 */

interface Kit {
  executionTargets(nodes: unknown[], missingOnly: boolean): Array<{ id: string }>;
  previewTargets(nodes: unknown[], edges: unknown[]): string[];
  upstreamNodeIds(nodes: unknown[], edges: unknown[], target: string): string[];
  hasUpstreamNodes(nodes: unknown[], edges: unknown[], nodeId: string): boolean;
  isDirectRunNode(node: unknown): boolean;
  isSplitNode(node: unknown): boolean;
  isPickNode(node: unknown): boolean;
  isDerivedImageNode(node: unknown): boolean;
  splitBlockedTargets(nodes: unknown[], edges: unknown[], targets: string[]): string[];
  runnableTargets(nodes: unknown[], edges: unknown[], ids: string[]): { ids: string[]; skipped: number };
  deriveParentServerNodeIds(nodes: any[], edges: unknown[]): any[];
  derivePickOutputs(nodes: any[], edges: unknown[]): any[];
  pickViewOf(nodes: unknown[], edges: unknown[], id: string): { state: string; file: string | null };
  workflowRenderer(type: string | undefined, data: Record<string, unknown>): string;
  planVideoNode(nodes: unknown[], edges: unknown[], id: string): { ok: boolean; reason?: string; inputs?: unknown[] };
  videoFailureText(reason: string, slot?: number): string;
  savedNodeImages(id: string, nodes: unknown[], edges: unknown[]): string[];
  translate(locale: string, key: string): string;
}
let kit: Promise<Kit> | undefined;
const loadKit = () => kit ??= loadUiModule<Kit>(`
  export { executionTargets } from "./ui/src/lib/nodeExecutionConsent.ts";
  export { previewTargets } from "./ui/src/lib/dirtyPreview.ts";
  export { upstreamNodeIds, hasUpstreamNodes } from "./ui/src/lib/nodeRunPlan.ts";
  export { isDirectRunNode, isSplitNode, isPickNode, isDerivedImageNode } from "./ui/src/lib/splitNodeKind.ts";
  export { splitBlockedTargets } from "./ui/src/lib/splitNodeRunGuard.ts";
  export { runnableTargets } from "./ui/src/components/node-canvas/useConfirmedNodeBatchRun.ts";
  export { deriveParentServerNodeIds } from "./ui/src/lib/nodeGraph.ts";
  export { derivePickOutputs, pickViewOf } from "./ui/src/lib/pickNode.ts";
  export { workflowRenderer } from "./ui/src/lib/workflowPrompt.ts";
  export { planVideoNode } from "./ui/src/lib/grokVideoNode.ts";
  export { videoFailureText } from "./ui/src/lib/videoNodeMessages.ts";
  export { savedNodeImages } from "./ui/src/lib/nodeSaveImages.ts";
  export { translate } from "./ui/src/i18n/translate.ts";
`);

type Node = { id: string; type: string; position: { x: number; y: number }; data: Record<string, unknown> };
const node = (id: string, type: string, data: Record<string, unknown> = {}): Node => ({ id, type, position: { x: 0, y: 0 }, data: { clientId: id, status: "empty", ...data } });
const imageNode = (id: string, data: Record<string, unknown> = {}) => node(id, "imageNode", data);
const edge = (id: string, source: string, target: string, targetHandle: string, sourceHandle = "image-out") => ({ id, source, target, sourceHandle, targetHandle });

const LAYER_ITEMS = [
  { filename: "base_1.png", role: "base", index: 1 }, { filename: "layer_2.png", role: "layer", index: 2 }, { filename: "layer_3.png", role: "layer", index: 3 },
];
const layersNode = (id: string, patch: Record<string, unknown> | null = {}) => node(id, "layersNode", {
  nodeType: "image-layers",
  ...(patch === null ? {} : { split: { engine: "kie-layers", state: "ready", requestId: "r1", source: { filename: "up.png" }, pick: null, items: LAYER_ITEMS, ...patch } }),
});
const segmentNode = (id: string) => node(id, "segmentNode", { nodeType: "image-segment" });
const BOUND = { nodeType: "image-pick", pickIndex: 2, pickBinding: { filename: "layer_2.png", requestId: "r1" } };
const pickNode = (id: string, data: Record<string, unknown> = BOUND) => node(id, "pickNode", data);
const list = (split = "S", pick = "P") => edge("el", split, pick, "images-in", "images-out");

/** The canvas as the store holds it: every pick node's output derived. */
const live = async (nodes: Node[], edges: ReturnType<typeof edge>[]) => (await loadKit()).deriveParentServerNodeIds(nodes, edges);

/** Every kind of node the canvas has, and whether it is a generation node (only an image node is). */
const KINDS: ReadonlyArray<readonly [string, Node, boolean]> = [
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
  ["pick", pickNode("x", { nodeType: "image-pick" }), false],
];

test("one verdict at every pure place that asks whether a node is a generation node: a pick node is none", async () => {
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
    assert.equal(ui.isDirectRunNode(subject), ["grok video", "fal video", "layers", "segment", "pick"].includes(name), `${name}: not made by the image run`);
    assert.equal(ui.isSplitNode(subject), name === "layers" || name === "segment", name);
    assert.equal(ui.isPickNode(subject), name === "pick", name);
    assert.equal(ui.isDerivedImageNode(subject), ["layers", "segment", "pick"].includes(name), name);
  }
});

test("a node that carries only its persisted nodeType (a saved graph before the renderer was set) is a pick node too, and gets the pick renderer", async () => {
  const ui = await loadKit();
  assert.equal(ui.isPickNode({ id: "a", type: "imageNode", data: { nodeType: "image-pick" } }), true);
  assert.equal(ui.isPickNode({ id: "a", type: "imageNode", data: {} }), false);
  assert.equal(ui.workflowRenderer(undefined, { nodeType: "image-pick" }), "pickNode");
  assert.equal(ui.workflowRenderer("imageNode", { nodeType: "image-pick" }), "pickNode");
  assert.equal(ui.workflowRenderer("pickNode", {}), "pickNode");
  assert.equal(ui.workflowRenderer("imageNode", {}), "imageNode");
  assert.equal(ui.workflowRenderer(undefined, { nodeType: "image-layers" }), "layersNode");
  assert.equal(ui.workflowRenderer(undefined, { nodeType: "image-save" }), "imageSaveNode");
});

test("the walk up from a node ends at a pick node: gen1 -> layers -> pick -> gen2 leaves gen1 a leaf, as the server's ancestors do", async () => {
  const ui = await loadKit();
  const nodes = await live([imageNode("gen0"), imageNode("gen1"), layersNode("S"), pickNode("P"), imageNode("gen2")],
    [edge("e0", "gen0", "gen1", "img1"), edge("e1", "gen1", "S", "source-in"), list(), edge("e3", "P", "gen2", "img1")]);
  const edges = [edge("e0", "gen0", "gen1", "img1"), edge("e1", "gen1", "S", "source-in"), list(), edge("e3", "P", "gen2", "img1")];
  assert.deepEqual(ui.upstreamNodeIds(nodes, edges, "gen2"), [], "gen2 reads the pick's file; what made that file is not run for it");
  assert.equal(ui.hasUpstreamNodes(nodes, edges, "gen2"), false);
  assert.deepEqual(ui.previewTargets(nodes, edges), ["gen1", "gen2"]);
});

test("targets that read a pick with nothing to hand on are left out and counted, and the rest still run", async () => {
  const ui = await loadKit();
  const edges = [list(), edge("e1", "P", "gen1", "img1"), edge("e2", "gen1", "gen2", "img1"), edge("e3", "P", "gen3", "img2")];
  const wanted = ["gen1", "gen2", "gen3", "free"];
  const states: ReadonlyArray<readonly [string, Node[], boolean]> = [
    ["unbound", [layersNode("S"), pickNode("P", { nodeType: "image-pick", pickIndex: 2 })], true],
    ["unpicked", [layersNode("S"), pickNode("P", { nodeType: "image-pick", pickIndex: null })], true],
    ["stale: the result was made again", [layersNode("S", { requestId: "r2" }), pickNode("P")], true],
    ["no result upstream", [layersNode("S", null), pickNode("P")], true],
    ["bound and current", [layersNode("S"), pickNode("P")], false],
  ];
  for (const [name, head, blocked] of states) {
    const nodes = await live([...head, imageNode("gen1"), imageNode("gen2"), imageNode("gen3"), imageNode("free")], edges);
    assert.deepEqual(ui.splitBlockedTargets(nodes, edges, wanted), blocked ? ["gen1", "gen2", "gen3"] : [], `${name}: a target is blocked by what it runs after, too`);
    assert.deepEqual(ui.runnableTargets(nodes, edges, wanted), blocked ? { ids: ["free"], skipped: 3 } : { ids: wanted, skipped: 0 }, name);
  }
});

test("a pick wired into a prompt writer blocks the node the writer feeds, unless the writer is switched off", async () => {
  const ui = await loadKit();
  const writer = (on: boolean) => node("mpw", "mpwNode", { nodeType: "mpw", mpwEnabled: on });
  const edges = [list(), edge("p1", "text", "mpw", "prompt-in", "prompt-out"), edge("p2", "mpw", "gen", "prompt-in", "prompt-out"), edge("r1", "P", "mpw", "refs-in")];
  const nodes = (on: boolean) => live([node("text", "textNode", { nodeType: "text-input" }), writer(on), layersNode("S"), pickNode("P", { nodeType: "image-pick", pickIndex: 2 }), imageNode("gen")], edges);
  assert.deepEqual(ui.splitBlockedTargets(await nodes(true), edges, ["gen"]), ["gen"]);
  assert.deepEqual(ui.splitBlockedTargets(await nodes(false), edges, ["gen"]), [], "a writer that is off is shown nothing");
});

test("derivePickOutputs: no pick node gives back the very same array, and a pick that is already right the very same node", async () => {
  const ui = await loadKit();
  const plain = [imageNode("a"), layersNode("S")];
  assert.equal(ui.derivePickOutputs(plain, []), plain);
  const once = ui.derivePickOutputs([layersNode("S"), pickNode("P")], [list()]);
  const twice = ui.derivePickOutputs(once, [list()]);
  assert.equal(twice[1], once[1]);
  assert.deepEqual([once[1].data.serverNodeId, once[1].data.imageUrl, once[1].data.status], ["layer_2", "/generated/layer_2.png", "ready"]);
});

test("the output follows the judgement: ready hands the chosen file on to its readers, anything else empties it and their parent", async () => {
  const edges = [list(), edge("e1", "P", "gen", "img1"), edge("e2", "P", "gen2", "img2")];
  const state = async (split: Node, pick: Node) => {
    const derived = await live([split, pick, imageNode("gen"), imageNode("gen2")], edges);
    const by = (id: string) => derived.find((entry) => entry.id === id)!;
    return { pick: by("P").data, gen: by("gen").data, gen2: by("gen2").data };
  };
  const ready = await state(layersNode("S"), pickNode("P"));
  assert.deepEqual([ready.pick.serverNodeId, ready.pick.imageUrl, ready.pick.status], ["layer_2", "/generated/layer_2.png", "ready"]);
  assert.equal(ready.gen.parentServerNodeId, "layer_2");
  assert.deepEqual(ready.gen2.extraParentServerNodeIds, [], "img2 alone is the node's first image: it is its parent");
  assert.equal(ready.gen2.parentServerNodeId, "layer_2");
  // the upstream result is made again: another request and other files. The pick keeps its choice and criterion, hands nothing on, and says so.
  const again = await state(layersNode("S", { requestId: "r2", items: [{ filename: "n_1.png", role: "base", index: 1 }, { filename: "n_2.png", role: "layer", index: 2 }] }),
    pickNode("P", { ...BOUND, serverNodeId: "layer_2", imageUrl: "/generated/layer_2.png", status: "ready" }));
  assert.deepEqual([again.pick.serverNodeId, again.pick.imageUrl, again.pick.status], [null, null, "empty"]);
  assert.deepEqual(again.pick.pickBinding, BOUND.pickBinding, "the choice itself is not touched");
  assert.equal(again.pick.pickIndex, 2);
  assert.deepEqual([again.gen.parentServerNodeId, again.gen2.parentServerNodeId], [null, null]);
  // the same file name under another request (a trashed name that was reused) is stale as well
  const reused = await state(layersNode("S", { requestId: "r2" }), pickNode("P"));
  assert.equal(reused.pick.serverNodeId, null);
  // a result still being made again keeps the old one, as the upstream node itself does
  const running = await state(layersNode("S", { state: "running", requestId: "r2" }), pickNode("P"));
  assert.equal(running.pick.serverNodeId, "layer_2");
  // a fabricated output is not trusted: with no binding the output is emptied
  const forged = await state(layersNode("S"), pickNode("P", { nodeType: "image-pick", pickIndex: 2, serverNodeId: "layer_3", imageUrl: "/generated/layer_3.png", status: "ready" }));
  assert.deepEqual([forged.pick.serverNodeId, forged.pick.imageUrl, forged.pick.status], [null, null, "empty"]);
  // a pick being chosen shows as pending and still follows the judgement
  const pending = await state(layersNode("S"), pickNode("P", { ...BOUND, pendingPhase: "promote" }));
  assert.equal(pending.pick.status, "pending");
});

test("the canvas and the saved graph agree: the pick hands on a file exactly when the server and the CLI would read the same one", async () => {
  const ui = await loadKit();
  const cases: ReadonlyArray<readonly [string, Node[], ReturnType<typeof edge>[]]> = [
    ["current", [layersNode("S"), pickNode("P")], [list()]],
    ["unbound", [layersNode("S"), pickNode("P", { nodeType: "image-pick", pickIndex: 3 })], [list()]],
    ["unpicked", [layersNode("S"), pickNode("P", { nodeType: "image-pick", pickIndex: null })], [list()]],
    ["a criterion with no item", [layersNode("S"), pickNode("P", { nodeType: "image-pick", pickIndex: 9 })], [list()]],
    ["stale", [layersNode("S", { requestId: "r9" }), pickNode("P")], [list()]],
    ["no result", [layersNode("S", null), pickNode("P")], [list()]],
    ["no upstream", [layersNode("S"), pickNode("P")], []],
    ["a single-image edge", [layersNode("S"), pickNode("P")], [edge("el", "S", "P", "images-in", "image-out")]],
    ["a second edge", [layersNode("S"), layersNode("T"), pickNode("P")], [list(), edge("el2", "T", "P", "images-in", "images-out")]],
    ["a failed result", [layersNode("S", { state: "failed", requestId: null }), pickNode("P", { ...BOUND, pickBinding: { filename: "layer_2.png", requestId: null } })], [list()]],
  ];
  for (const [name, nodes, edges] of cases) {
    const derived = await live(nodes, edges);
    const pick = derived.find((entry) => entry.id === "P")!;
    // The saved graph is what the app writes after the derivation: the server and the CLI read exactly this.
    const stored = { nodes: derived.map((entry) => ({ id: entry.id, x: 0, y: 0, data: entry.data })), edges: edges.map((entry) => ({ id: entry.id, source: entry.source, target: entry.target,
      data: { sourceHandle: entry.sourceHandle, targetHandle: entry.targetHandle } })) };
    const workflow = canvasGraphToWorkflow(stored);
    const saved = savedPickOutput(pickUpstreamOfWorkflow(workflow, (id) => stored.nodes.find((entry) => entry.id === id)?.data, "P"), pick.data);
    assert.equal(saved.ok, pick.data.serverNodeId !== null, name);
    if (saved.ok) assert.equal(saved.url, pick.data.imageUrl, name);
    assert.equal(ui.pickViewOf(derived, edges, "P").file !== null, saved.ok, name);
  }
});

test("a video node reads a pick's file like a split node's, and says it is the choice that is missing, not a run", async () => {
  const ui = await loadKit();
  const video = (id = "v") => node(id, "videoNode", { nodeType: "video-generate", prompt: "slow pan" });
  const edges = [list(), edge("e1", "P", "v", "img1")];
  const ready = await live([layersNode("S"), pickNode("P"), video()], edges);
  const plan = ui.planVideoNode(ready, edges, "v");
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.inputs, [{ kind: "file", slot: 1, filename: "layer_2.png" }]);
  for (const head of [[layersNode("S"), pickNode("P", { nodeType: "image-pick", pickIndex: 2 })], [layersNode("S", { requestId: "r2" }), pickNode("P")], [layersNode("S", null), pickNode("P")]]) {
    const none = ui.planVideoNode(await live([...head, video()], edges), edges, "v");
    assert.deepEqual([none.ok, none.reason], [false, "pickNotReady"]);
  }
  // a split node's own reason is unchanged
  assert.equal(ui.planVideoNode(await live([layersNode("S", null), video()], [edge("e1", "S", "v", "img1")]), [edge("e1", "S", "v", "img1")], "v").reason, "splitNotRun");
  for (const text of [ui.videoFailureText("pickNotReady", 2)]) assert.ok(text.length > 0 && !text.includes("videoNode.fail"), text);
  for (const locale of ["en", "ko", "zh-Hans", "zh-Hant"]) {
    for (const key of ["videoNode.fail.pickNotReady", "pickNode.toast.noRun", "splitNode.toast.runSkipped"]) assert.notEqual(ui.translate(locale, key), key, `${locale} ${key}`);
  }
});

test("a pick node's output reaches a save node as the one image it shows", async () => {
  const ui = await loadKit();
  const edges = [list(), edge("e1", "P", "save", "images-in")];
  const nodes = await live([layersNode("S"), pickNode("P"), node("save", "imageSaveNode", { nodeType: "image-save" })], edges);
  assert.deepEqual(ui.savedNodeImages("save", nodes, edges), ["/generated/layer_2.png"]);
  const emptied = await live([layersNode("S", { requestId: "r2" }), pickNode("P"), node("save", "imageSaveNode", { nodeType: "image-save" })], edges);
  assert.deepEqual(ui.savedNodeImages("save", emptied, edges), []);
});

const json = (value: unknown) => Response.json(value);

test("a pick node is no target of a run up to it: the store says so and sends nothing", async () => {
  const ui = await loadKit();
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    const edges = [list(), edge("e", "P", "gen", "img1")];
    store.setState({ locale: "en", uiMode: "node", activeSessionId: "session", activeSessionGraphVersion: 1, sessionLoading: false,
      graphNodes: await live([layersNode("S"), pickNode("P"), imageNode("gen")], edges) as never, graphEdges: edges as never, scheduleGraphSave() {}, recordGraphHistory() {} });
    assert.equal(await f.runtime.runNodePlanImpl("P", "upstream", store.setState, store.getState), false);
    assert.equal(store.getState().toast?.message, ui.translate("en", "pickNode.toast.noRun"));
    // ... and a pick node is never an extra target of another node's run.
    assert.equal(await f.runtime.runNodePlanImpl("gen", "upstream", store.setState, store.getState, async () => null, { targets: ["P"] }), false);
    assert.equal(f.requests.filter((request) => request.method === "POST").length, 0);
    assert.equal(f.requests.filter((request) => new URL(request.url).pathname === "/api/runs").length, 0, "not even a dry run was asked for");
  });
});

test("the node batch never takes a pick node", async () => {
  const ui = await loadKit();
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    const edges = [list()];
    store.setState({ locale: "en", uiMode: "node", activeSessionId: "session", graphNodes: await live([layersNode("S"), pickNode("P")], edges) as never, graphEdges: edges as never });
    await f.runtime.runNodeBatchImpl("regenerate-all", store.setState, store.getState, ["P"]);
    // Only a pick node was chosen: the notice says why it was not run, not that nothing was chosen.
    assert.equal(store.getState().toast?.message, ui.translate("en", "pickNode.toast.noRun"));
    assert.equal(f.requests.filter((request) => request.method === "POST").length, 0);
  });
});

test("image-node recovery does not touch a pick node, even when history holds a picture under its id", async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    const edges = [list()];
    const pick = pickNode("P", { nodeType: "image-pick", pickIndex: 2 });
    const before = structuredClone(pick);
    store.setState({ uiMode: "node", activeSessionId: "session", graphNodes: [layersNode("S"), pick] as never, graphEdges: edges as never, inFlight: [], activeGenerations: 0 });
    f.route("GET", "/api/history", () => json({ items: [{ filename: "h.png", url: "/generated/h.png", nodeId: "h", createdAt: Date.now(), provider: "oauth", sessionId: "session",
      clientNodeId: "P", requestId: null }] }));
    await f.runtime.recoverGraphNodesFromHistory(store.getState, store.setState);
    assert.deepEqual(store.getState().graphNodes.find((entry) => entry.id === "P"), before, "the pick node is exactly as it was");
    assert.equal(f.requests.filter((request) => new URL(request.url).pathname === "/api/history").length, 0, "no history is read for it");
    assert.ok(f.requests.every((request) => request.method === "GET"));
  });
});
