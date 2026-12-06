import assert from "node:assert/strict";
import test from "node:test";
import { canvasGraphToWorkflow } from "../shared/index.ts";
import { workflowHashOf } from "../lib/engine/planning/source.ts";
import { portableTemplateGraph } from "../lib/nodeTemplateFile.ts";
import { templateNodeInput } from "../lib/templateNodeInput.ts";
import { previewNodeData } from "../ui/src/lib/dirtyPreview.ts";
import { sanitizeNodeData } from "../ui/src/lib/nodeClipboard.ts";
import type { ImageNodeData } from "../ui/src/store/storeTypes.ts";

// The "wide" view of a save node (U5e) is how the node is drawn. It is saved with the graph and kept by templates and copies,
// but no workflow hash, plan or dirty check may read it.

const node = (id: string, type: string | undefined, data: Record<string, unknown> = {}) => ({ id, x: 0, y: 0, type, data });
const graph = (saveData: Record<string, unknown>) => ({
  nodes: [node("gen", "imageNode", { prompt: "a harbour", n: 4 }), node("save", "imageSaveNode", { nodeType: "image-save", label: "out", ...saveData })],
  edges: [{ id: "e1", source: "gen", target: "save", data: { sourceHandle: "images-out", targetHandle: "images-in" } }],
});

test("the wide view is not a workflow parameter, so the workflow hash does not change", () => {
  const narrow = canvasGraphToWorkflow(graph({})), wide = canvasGraphToWorkflow(graph({ wide: true }));
  assert.deepEqual(wide.nodes.find(item => item.id === "save")!.params, { label: "out" });
  assert.equal(workflowHashOf(wide), workflowHashOf(narrow));
  const relabelled = canvasGraphToWorkflow(graph({ label: "other" }));
  assert.notEqual(workflowHashOf(relabelled), workflowHashOf(narrow), "a real parameter still changes the hash");
});

test("the dirty-preview signature leaves the wide view out and keeps everything else", () => {
  const data = { nodeType: "image-save", prompt: "", status: "empty", wide: true } as unknown as ImageNodeData;
  assert.deepEqual(previewNodeData(data), { nodeType: "image-save", prompt: "", status: "empty" });
  assert.deepEqual(previewNodeData({ ...data, wide: undefined }), previewNodeData(data));
});

test("a template file keeps wide on a save node only, and only when it is true", () => {
  const nodes = (data: Record<string, unknown>, type = "imageSaveNode") => ({ nodes: [{ id: "s", type, position: { x: 1, y: 2 }, data }], edges: [] });
  assert.deepEqual(portableTemplateGraph(nodes({ nodeType: "image-save", wide: true, imageUrl: "/a.png" }), "strict").nodes[0]!.data,
    { nodeType: "image-save", wide: true, status: "idle" });
  assert.deepEqual(portableTemplateGraph(nodes({ nodeType: "image-save", wide: "yes" }), "strict").nodes[0]!.data, { nodeType: "image-save", status: "idle" });
  assert.equal("wide" in portableTemplateGraph(nodes({ wide: true }, "imageNode"), "strict").nodes[0]!.data, false);
});

test("a stored template instance and a pasted copy keep wide", () => {
  assert.equal(templateNodeInput({ nodeType: "image-save", wide: true, imageUrl: "/a.png" }).wide, true);
  assert.equal(sanitizeNodeData({ nodeType: "image-save", wide: true } as unknown as ImageNodeData).wide, true);
});
