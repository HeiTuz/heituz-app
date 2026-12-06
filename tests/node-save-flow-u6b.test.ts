import assert from "node:assert/strict";
import { test } from "node:test";
import { canConnectPorts } from "../ui/src/lib/nodeCompatibility.ts";
import { resolveNodePort } from "../ui/src/lib/nodePortCatalog.ts";
import { isValidFlowConnection } from "../ui/src/lib/nodeConnectionValidation.ts";
import { feedsSaveNode, savedNodeImages, savingProgress } from "../ui/src/lib/nodeSaveImages.ts";
import { loadUiModule } from "./_renderUi.ts";

const node = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, data }) as any;
const edge = (source: string, target: string, sourceHandle?: string, targetHandle?: string) => ({ id: `${source}-${target}`, source, target, sourceHandle, targetHandle }) as any;

const generator = (id: string, data: Record<string, unknown> = {}) => node(id, "imageNode", { clientId: id, status: "ready", ...data });
const save = (id: string) => node(id, "imageSaveNode", {});
const references = (id: string) => node(id, "elementReferenceNode", {});
const images = (count: number, prefix = "gen") => Array.from({ length: count }, (_, index) => ({ nodeId: `${prefix}-${index}`, url: `/generated/${prefix}-${index}.png` }));

function port(sourceNode: any, handle: string, direction: "input" | "output") {
  const resolved = resolveNodePort(sourceNode as any, handle, direction);
  assert.ok(resolved, `no port for ${sourceNode.id} ${handle} ${direction}`);
  return resolved;
}

const emptyGraph = { nodes: [], edges: [] } as any;

test("U6B-C01 only the batch output feeds the save node's input", () => {
  const gen = generator("gen"), sink = save("save");
  const source = port(gen, "images-out", "output"), target = port(sink, "images-in", "input");
  assert.deepEqual(canConnectPorts(source, target, emptyGraph), { allowed: true });
});

test("U6B-C02 the representative image does not feed the save node's input", () => {
  const gen = generator("gen"), sink = save("save");
  for (const handle of ["image-out", "source-right"]) {
    const result = canConnectPorts(port(gen, handle, "output"), port(sink, "images-in", "input"), emptyGraph);
    assert.deepEqual(result, { allowed: false, reason: "TYPE_MISMATCH" }, handle);
  }
});

test("U6B-C03 element references do not feed the save node's input", () => {
  const result = canConnectPorts(port(references("ref"), "refs", "output"), port(save("save"), "images-in", "input"), emptyGraph);
  assert.deepEqual(result, { allowed: false, reason: "TYPE_MISMATCH" });
});

test("U6B-C04 the representative image still feeds a generator's image input", () => {
  const result = canConnectPorts(port(generator("gen"), "image-out", "output"), port(generator("other"), "target-left", "input"), emptyGraph);
  assert.deepEqual(result, { allowed: true });
});

test("U6B-C05 the drag-time validator agrees with the port contract", () => {
  const nodes = [generator("gen"), save("save"), references("ref")];
  assert.equal(isValidFlowConnection({ source: "gen", target: "save", sourceHandle: "images-out", targetHandle: "images-in" }, nodes, []), true);
  assert.equal(isValidFlowConnection({ source: "gen", target: "save", sourceHandle: "image-out", targetHandle: "images-in" }, nodes, []), false);
  assert.equal(isValidFlowConnection({ source: "gen", target: "save", sourceHandle: "source-right", targetHandle: "images-in" }, nodes, []), false);
  assert.equal(isValidFlowConnection({ source: "ref", target: "save", sourceHandle: "refs", targetHandle: "images-in" }, nodes, []), false);
});

test("U6B-S01 feedsSaveNode is true only for an output that reaches a save node", () => {
  const nodes = [generator("gen"), generator("other"), save("save")];
  assert.equal(feedsSaveNode("gen", nodes, [edge("gen", "save", "images-out", "images-in")] as any), true);
  assert.equal(feedsSaveNode("gen", nodes, [edge("gen", "other", "image-out", "target-left")] as any), false);
  assert.equal(feedsSaveNode("gen", nodes, [] as any), false);
});

test("U6B-S02 savingProgress counts only the generating sources of this save node", () => {
  const nodes = [generator("a", { status: "pending", n: 8, batchImages: images(3, "a") }), generator("b", { status: "reconciling", n: 8, batchTotal: 10, batchImages: images(4, "b") }), generator("c", { status: "ready", n: 8, batchImages: images(8, "c") }), save("save")];
  const edges = [edge("a", "save", "images-out", "images-in"), edge("b", "save", "images-out", "images-in"), edge("c", "save", "images-out", "images-in")] as any;
  assert.deepEqual(savingProgress("save", nodes, edges), { done: 7, total: 18 });
});

test("U6B-S03 savingProgress is null while no source is generating, and a made count raises the total", () => {
  const idle = [generator("a", { status: "ready", n: 8, batchImages: images(3, "a") }), save("save")];
  assert.equal(savingProgress("save", idle, [edge("a", "save", "images-out", "images-in")] as any), null);
  const overflow = [generator("a", { status: "pending", n: 2, batchImages: images(5, "a") }), save("save")];
  assert.deepEqual(savingProgress("save", overflow, [edge("a", "save", "images-out", "images-in")] as any), { done: 5, total: 5 });
});

test("U6B-S04 savedNodeImages keeps returning the whole batch of a graph saved before the handle rule", () => {
  const nodes = [generator("gen", { batchImages: images(3, "gen") }), save("save")];
  const edges = [edge("gen", "save", "image-out", "images-in")] as any;
  assert.deepEqual(savedNodeImages("save", nodes, edges), ["/generated/gen-0.png", "/generated/gen-1.png", "/generated/gen-2.png"]);
});

interface Screen {
  setState(patch: Record<string, unknown>): void;
  batchResults(id: string, data: Record<string, unknown>): string;
  preview(id: string, data: Record<string, unknown>): string;
  saveNode(id: string): string;
}

async function loadScreen(): Promise<Screen> {
  const screen = await loadUiModule<Screen>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { ReactFlowProvider } from "@xyflow/react";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { NodeBatchResults } from "./ui/src/components/node-canvas/NodeBatchResults.tsx";
    import { NodePreviewSection } from "./ui/src/components/node-canvas/NodePreviewSection.tsx";
    import { ImageSaveNode } from "./ui/src/components/node-canvas/ImageSaveNode.tsx";
    export const setState = (patch) => Object.assign(useAppStore.getState(), patch);
    export const batchResults = (id, data) => renderToStaticMarkup(createElement(NodeBatchResults, { id, data }));
    export const preview = (id, data) => renderToStaticMarkup(createElement(NodePreviewSection, { id, data, statusLabel: "done" },
      createElement("img", { src: "/generated/x.png" })));
    export const saveNode = (id) => renderToStaticMarkup(createElement(ReactFlowProvider, null,
      createElement(ImageSaveNode, { id, selected: false })));`);
  screen.setState({ locale: "ko", graphNodes: [], graphEdges: [], nodeRunPlan: null, nodeBatchRunning: false });
  return screen;
}

const RESULTS = { clientId: "gen", status: "ready", n: 8, batchTotal: 8, batchImages: images(8) } as Record<string, unknown>;
const SAVE_LINK = [edge("gen", "save", "images-out", "images-in")] as any;
const OTHER_LINK = [edge("gen", "other", "image-out", "target-left")] as any;

test("U6B-R01 without a running effect the results header says the count is being checked and locks the picker", async () => {
  const screen = await loadScreen();
  const html = screen.batchResults("gen", RESULTS);
  assert.match(html, />장수</);
  assert.match(html, /장수 확인 중/);
  assert.match(html, /<select[^>]*disabled=""/);
  assert.doesNotMatch(html, /개수/);
});

test("U6B-R02 the image picker is offered only while the node is not feeding a save node", async () => {
  const screen = await loadScreen();
  screen.setState({ graphNodes: [generator("gen", RESULTS), generator("other"), save("save")], graphEdges: OTHER_LINK });
  assert.match(screen.batchResults("gen", RESULTS), /크게 보기/);
  screen.setState({ graphEdges: SAVE_LINK });
  assert.doesNotMatch(screen.batchResults("gen", RESULTS), /크게 보기/);
});

test("U6B-R03 a node feeding a save node folds its preview to a summary; a node feeding another node keeps it", async () => {
  const screen = await loadScreen();
  screen.setState({ graphNodes: [generator("gen", RESULTS), generator("other"), save("save")], graphEdges: SAVE_LINK });
  const folded = screen.preview("gen", RESULTS);
  assert.match(folded, /node-preview-summary/);
  assert.doesNotMatch(folded, /image-node__preview/);
  screen.setState({ graphEdges: OTHER_LINK });
  const kept = screen.preview("gen", RESULTS);
  assert.doesNotMatch(kept, /node-preview-summary/);
  assert.match(kept, /image-node__preview/);
  screen.setState({ graphEdges: [] });
  assert.match(screen.preview("gen", RESULTS), /image-node__preview/);
});

test("U6B-R04 the save node header states the progress of its making sources", async () => {
  const screen = await loadScreen();
  screen.setState({ graphNodes: [generator("gen", { status: "pending", n: 8, batchImages: images(3) }), save("save")], graphEdges: SAVE_LINK });
  assert.match(screen.saveNode("save"), /만드는 중 · 3\/8/);
});

test("U6B-R05 with nothing being made the save node header counts what it will receive", async () => {
  const screen = await loadScreen();
  screen.setState({ graphNodes: [generator("gen", { status: "ready", n: 8, batchImages: images(8) }), save("save")], graphEdges: SAVE_LINK });
  const html = screen.saveNode("save");
  assert.match(html, /받을 이미지 8장/);
  assert.doesNotMatch(html, /만드는 중/);
});

test("U6B-R06 a making source with no images yet fills the empty slide box with its progress", async () => {
  const screen = await loadScreen();
  screen.setState({ graphNodes: [generator("gen", { status: "pending", n: 8 }), save("save")], graphEdges: SAVE_LINK });
  const html = screen.saveNode("save");
  assert.match(html, /node-image-slides--empty[^>]*>만드는 중 · 0\/8/);
});

interface PaletteFilter { accepts(commandType: string, handleId: string, type: string): boolean }
async function loadPaletteFilter(): Promise<PaletteFilter> {
  return loadUiModule<PaletteFilter>(`
    import { acceptsPort } from "./ui/src/components/node-canvas/NodeCommandPalette.tsx";
    import { NODE_STUDIO_COMMANDS } from "./ui/src/lib/nodeStudioCatalog.ts";
    export const accepts = (commandType, handleId, type) => acceptsPort(NODE_STUDIO_COMMANDS.find(command => command.type === commandType),
      { nodeId: "gen", handleId, direction: "output", type });`);
}

test("U6B-P01 dropping the batch output on empty canvas offers the save node and nothing else", async () => {
  const palette = await loadPaletteFilter();
  assert.equal(palette.accepts("image-save", "images-out", "images"), true);
  for (const type of ["image-generate", "mpw", "image-load", "text-input"]) assert.equal(palette.accepts(type, "images-out", "images"), false, type);
});

test("U6B-P02 dropping the representative image or a reference on empty canvas does not offer the save node", async () => {
  const palette = await loadPaletteFilter();
  assert.equal(palette.accepts("image-save", "image-out", "image"), false);
  assert.equal(palette.accepts("image-save", "source-right", "image"), false);
  assert.equal(palette.accepts("image-save", "refs", "element-refs"), false);
  assert.equal(palette.accepts("image-generate", "image-out", "image"), true);
});
