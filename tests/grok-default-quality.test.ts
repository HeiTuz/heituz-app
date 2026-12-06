import assert from "node:assert/strict";
import { test } from "node:test";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";
import { createBranchGraph } from "../ui/src/lib/nodeBranching.ts";
import { newNodeImageQuality } from "../ui/src/lib/imageModels.ts";
import { selectImageOptions } from "../lib/engine/request/options.ts";
import { grokImageQuality } from "../lib/grokImageCore.ts";
import { resolveGrokQualityModel, GROK_QUALITY_IMAGE_MODEL } from "../lib/imageModels.ts";

/**
 * A Grok account node starts at medium, the best quality xAI takes for grok-imagine-image-2.0 (low/medium/auto; high is refused
 * upstream), and the node names that model itself. The value is written into a node when it is made and nothing saved is rewritten:
 * a node that holds low, medium or high keeps it, and one that holds nothing follows the panel. The hash goldens are in
 * model-controls-hash-parity.test.ts.
 */

const settle = (value: unknown) => structuredClone(value) as Record<string, unknown>;

test("a node made on the Grok account lane holds its own medium quality and names grok-imagine-image-2.0", async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    store.setState({ provider: "grok", imageModel: "grok-imagine-image", quality: "medium", videoModelSelected: false, graphNodes: [], graphEdges: [] });
    const state = store.getState();
    const root = state.addRootNode(), child = state.addChildNode(root), sibling = state.addSiblingNode(child);
    const at = state.addChildNodeAt(root, { x: 10, y: 10 }, "source-right"), copy = state.duplicateBranchRoot(root);
    const palette = f.runtime.buildPaletteInsertion({ graph: { nodes: [], edges: [] }, position: { x: 0, y: 0 }, commandType: "image-generate" }).nodes[0]!;
    const made = [...store.getState().graphNodes.filter((node) => [root, child, sibling, at, copy].includes(node.id)), palette];
    assert.equal(made.length, 6);
    for (const node of made) {
      assert.equal(node.data.workflowDraft?.requestOptions?.quality, "medium", node.id);
      assert.equal(f.runtime.nodeImageOptionView(node.data, store.getState()).quality, "medium", node.id);
      assert.equal(node.data.workflowDraft?.requestOptions?.size, undefined, "the size stays the node's and the run's");
      const sent = f.runtime.imageRequestOptions("grok", "grok-imagine-image", { ...node.data.workflowDraft!.requestOptions!, size: "1024x1024" });
      assert.equal(sent.quality, "medium");
    }
    // The node the app makes names the 2.0 model; the quality knob still upgrades a legacy graph that saved high.
    assert.equal(store.getState().graphNodes.find((node) => node.id === root)!.data.model, GROK_QUALITY_IMAGE_MODEL);
    assert.equal(palette.data.model, GROK_QUALITY_IMAGE_MODEL);
    assert.equal(resolveGrokQualityModel("grok-imagine-image", "high"), GROK_QUALITY_IMAGE_MODEL);
    assert.equal(resolveGrokQualityModel("grok-imagine-image", "medium"), "grok-imagine-image");
    assert.equal(grokImageQuality(GROK_QUALITY_IMAGE_MODEL, "high"), "auto");
    assert.equal(grokImageQuality(GROK_QUALITY_IMAGE_MODEL, "medium"), "medium");
    assert.equal(f.requests.length, 0);
  });
});

test("a node made on another lane, or on a Grok video selection, gets no draft and keeps following the panel", async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    for (const patch of [{ provider: "oauth" }, { provider: "api" }, { provider: "gemini-api" }, { provider: "grok-api" },
      { provider: "grok", videoModelSelected: "grok-imagine-video" }] as const) {
      store.setState({ quality: "medium", videoModelSelected: false, graphNodes: [], graphEdges: [], ...patch });
      const id = store.getState().addRootNode();
      const node = store.getState().graphNodes.find((candidate) => candidate.id === id)!;
      assert.equal(node.data.workflowDraft, undefined, JSON.stringify(patch));
      const palette = f.runtime.buildPaletteInsertion({ graph: { nodes: [], edges: [] }, position: { x: 0, y: 0 }, commandType: "image-generate" }).nodes[0]!;
      assert.equal(palette.data.workflowDraft, undefined, JSON.stringify(patch));
    }
    store.setState({ provider: "oauth", quality: "medium", videoModelSelected: false });
    assert.equal(newNodeImageQuality("oauth"), "medium");
    assert.equal(newNodeImageQuality("grok"), "medium");
    assert.equal(newNodeImageQuality("grok-api"), "medium");
  });
});

test("a Grok node shows the lane's one quality whatever it or the panel holds, and a saved node is not rewritten", async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    store.setState({ provider: "grok", imageModel: "grok-imagine-image", quality: "medium", graphNodes: [], graphEdges: [] });
    const legacy = { id: "legacy", type: "imageNode", position: { x: 0, y: 0 },
      data: { clientId: "legacy", serverNodeId: null, parentServerNodeId: null, prompt: "kept", imageUrl: null, status: "empty", pendingRequestId: null, pendingPhase: null } } as never;
    const explicit = { id: "explicit", type: "imageNode", position: { x: 0, y: 0 },
      data: { clientId: "explicit", serverNodeId: null, parentServerNodeId: null, prompt: "kept", imageUrl: null, status: "empty", pendingRequestId: null, pendingPhase: null,
        workflowDraft: { version: 1, presetIds: [], insertedPrompts: [], promptMode: "auto", requestOptions: { quality: "low", webSearchEnabled: false } } } } as never;
    store.setState({ graphNodes: [legacy, explicit] });
    const before = settle(store.getState().graphNodes);
    // Neither reading a node's options nor making a new node touches what was saved. A node that holds no quality takes the
    // panel's (medium here); one that holds low keeps low, and the request keeps it too.
    const [oldNode, lowNode] = store.getState().graphNodes;
    assert.equal(f.runtime.nodeImageOptionView(oldNode!.data, store.getState()).quality, "medium");
    assert.equal(f.runtime.nodeImageOptionView(lowNode!.data, store.getState()).quality, "low");
    assert.equal(f.runtime.imageRequestOptions("grok", "grok-imagine-image", { quality: "low" }).quality, "low");
    store.getState().addRootNode();
    assert.deepEqual(settle(store.getState().graphNodes.slice(0, 2)), before);
  });
});

test("the panel starts at medium on every lane, Grok included, and a chosen quality stays", async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    // The panel is NOT high on the Grok lane. A node that holds no quality of its own takes the panel's, so a panel default of high
    // would move an old Grok node to the 2.0 model and change its request hash. High lives only in the draft of a node made new.
    store.getState().setProvider("grok");
    assert.equal(store.getState().quality, "medium");
    store.getState().setProvider("oauth");
    assert.equal(store.getState().quality, "medium");
    store.getState().setProvider("grok");
    assert.equal(store.getState().quality, "medium");
    store.getState().setQuality("low");
    assert.equal(f.runtime.loadGenerationDefaults().quality, "low");
    store.getState().setProvider("oauth");
    assert.equal(store.getState().quality, "low");
    store.getState().setProvider("grok");
    assert.equal(store.getState().quality, "low", "a quality the user chose is never replaced by a lane default");
    assert.equal(f.requests.length, 0);
  });
});

test("a variant switched to Grok with no quality of its own gets high; a quality it holds, and every other lane, stay as they are", () => {
  const generator = (workflowDraft?: Record<string, unknown>) => ({ id: "generator", type: "imageNode", position: { x: 240, y: 0 },
    data: { clientId: "generator", status: "done", ...(workflowDraft ? { workflowDraft } : {}) } });
  const graph = (workflowDraft?: Record<string, unknown>) => ({ nodes: [{ id: "prompt", position: { x: 0, y: 0 }, data: {} }, generator(workflowDraft),
    { id: "result", position: { x: 480, y: 0 }, data: { status: "done", clientId: "result" } }],
  edges: [{ id: "input", source: "prompt", target: "generator" }, { id: "output", source: "generator", target: "result" }] }) as never;
  const variants = [{ id: "a", label: "A", provider: "grok", settingsPatch: {} }, { id: "b", label: "B", provider: "oauth", settingsPatch: {} }];
  const panelOptions = { format: "webp", moderation: "auto", webSearchEnabled: true } as never;
  const dataOf = (output: ReturnType<typeof createBranchGraph>, provider: string) =>
    output.nodes.find((node) => node.type === "imageNode" && (node.data as { provider?: string }).provider === provider)!.data as { workflowDraft?: { requestOptions?: Record<string, unknown> } };

  const bare = createBranchGraph({ graph: graph(), sourceNodeId: "prompt", variants, axis: "horizontal", panelOptions });
  assert.deepEqual(dataOf(bare, "grok").workflowDraft?.requestOptions, { format: "webp", moderation: "auto", webSearchEnabled: true, quality: "medium" });
  assert.equal(dataOf(bare, "oauth").workflowDraft, undefined, "another lane is left without a draft");

  const held = createBranchGraph({ graph: graph({ version: 1, presetIds: [], insertedPrompts: [], promptMode: "auto", requestOptions: { quality: "medium", format: "png" } }),
    sourceNodeId: "prompt", variants, axis: "horizontal", panelOptions });
  assert.deepEqual(dataOf(held, "grok").workflowDraft?.requestOptions, { quality: "medium", format: "png" });
  assert.deepEqual(dataOf(held, "oauth").workflowDraft?.requestOptions, { quality: "medium", format: "png" });

  const unset = createBranchGraph({ graph: graph({ version: 1, presetIds: ["p"], insertedPrompts: [], promptMode: "direct", requestOptions: { format: "png" } }),
    sourceNodeId: "prompt", variants, axis: "horizontal", panelOptions });
  const draft = dataOf(unset, "grok").workflowDraft as unknown as { presetIds: string[]; promptMode: string; requestOptions: Record<string, unknown> };
  assert.deepEqual(draft.requestOptions, { format: "png", quality: "medium" });
  assert.deepEqual([draft.presetIds, draft.promptMode], [["p"], "direct"], "the rest of the draft is kept");
});

test("on the server a Grok account request keeps the quality it named and defaults to medium, and the other lanes are as before", () => {
  assert.equal(selectImageOptions("grok", "grok-imagine-image", {}).quality, "medium");
  assert.equal(selectImageOptions("grok", "grok-imagine-image", { quality: "auto" }).quality, "medium");
  for (const quality of ["low", "medium", "high"]) {
    assert.equal(selectImageOptions("grok", "grok-imagine-image", { quality }).quality, quality);
  }
  assert.equal(resolveGrokQualityModel("grok-imagine-image", "medium"), "grok-imagine-image", "a saved medium is not moved onto 2.0");
  assert.equal(resolveGrokQualityModel("grok-imagine-image", "high"), GROK_QUALITY_IMAGE_MODEL, "a saved high still resolves to 2.0");
  assert.equal(grokImageQuality(GROK_QUALITY_IMAGE_MODEL, "high"), "auto", "and it goes upstream as auto, the value xAI takes");
  assert.equal(grokImageQuality(GROK_QUALITY_IMAGE_MODEL, "medium"), "medium", "the 2.0 node's own medium is what xAI is asked for");
  assert.equal(selectImageOptions("grok-api", "grok-imagine-image-2.0", { quality: "low" }).quality, "low", "the developer xAI lane keeps its pick");
  assert.equal(selectImageOptions("oauth", "gpt-6-luna", {}).quality, "medium");
});
