import assert from "node:assert/strict";
import { test } from "node:test";
import { mapSizeToGrokImageParams } from "../lib/grokSizeMapper.ts";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";

/**
 * The Grok account node's ratio pick (user decision 2026-10-16): the node keeps the ratio and takes the best resolution xAI measured
 * for the 2.0 model, so the size it saves is `grok:<ratio>:2k` and the wire carries that ratio and tier. Sizes the app wrote before
 * (`grok:<ratio>:1k|1.5k|2k`, and every other lane's form) are untouched, and the automatic tier keeps its old 1k wire mapping.
 */

test("a new node starts at the panel's ratio and 2k; the ratio pick keeps 2k, and both reach the request and the wire", async () => {
  await withJobTrackingUi(async (f) => {
    const store = f.runtime.useAppStore;
    store.setState({ provider: "grok", imageModel: "grok-imagine-image-2.0", quality: "medium", format: "png", videoModelSelected: false, grokAspectRatio: "16:9", graphNodes: [], graphEdges: [], getResolvedSize: () => "grok:16:9:2k" });
    const id = store.getState().addRootNode();
    assert.equal(store.getState().graphNodes.find((candidate) => candidate.id === id)!.data.size, "grok:16:9:2k", "a new node starts at its own size");
    assert.equal(f.runtime.grokRatioOf("grok:16:9:2k"), "16:9", "a size the app wrote before shows its own ratio");
    assert.equal(f.runtime.grokRatioOf("1024x1024"), null, "another lane's form has no Grok ratio");
    assert.equal(f.runtime.updateNodeGrokSize(id, "3:4"), true);
    const node = store.getState().graphNodes.find((candidate) => candidate.id === id)!;
    assert.equal(node.data.size, "grok:3:4:2k");
    assert.equal(node.data.workflowDraft?.requestOptions?.size, "grok:3:4:2k");
    assert.equal(f.runtime.grokRatioOf(node.data.size), "3:4");
    assert.equal(f.runtime.imageRequestOptions("grok", "grok-imagine-image-2.0", { size: node.data.size, quality: "medium" }).size, "grok:3:4:2k");
    assert.deepEqual(mapSizeToGrokImageParams(node.data.size), { aspect_ratio: "3:4", resolution: "2k" });
    assert.equal(f.runtime.updateNodeGrokSize(id, "7:3"), false, "a ratio the model does not list is refused");
    assert.equal(store.getState().graphNodes.find((candidate) => candidate.id === id)!.data.size, "grok:3:4:2k");
    assert.equal(f.requests.length, 0);
  });
});

test("an automatic-tier size keeps the 1k wire mapping it always had; the tiers the app wrote keep theirs", () => {
  assert.deepEqual(mapSizeToGrokImageParams("grok:16:9:auto"), { aspect_ratio: "16:9", resolution: "1k" });
  assert.deepEqual(mapSizeToGrokImageParams("grok:auto:auto"), { aspect_ratio: "auto", resolution: "1k" });
  assert.deepEqual(mapSizeToGrokImageParams("grok:1:1:1k"), { aspect_ratio: "1:1", resolution: "1k" });
  assert.deepEqual(mapSizeToGrokImageParams("grok:9:16:1.5k"), { aspect_ratio: "9:16", resolution: "1.5k" });
  assert.deepEqual(mapSizeToGrokImageParams("grok:16:9:2k"), { aspect_ratio: "16:9", resolution: "2k" });
});
