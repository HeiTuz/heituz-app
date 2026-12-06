import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * What the canvas lets a pick node (image.pick) be wired to, and what the node list offers a dragged output. The three places that judge a connection
 * (the connection check, the node list's `acceptsPort`, and the shared validator the server runs) give the same answer: a pick node reads the result
 * list of one split node and nothing else, and hands one file on that every image input takes, a save node too.
 */

interface Page {
  valid(connection: unknown, nodes: unknown[], edges: unknown[]): boolean;
  accepts(command: unknown, sourcePort?: unknown): boolean;
  commands(): Array<Record<string, any>>;
  portOf(node: unknown, handle: string, direction: "input" | "output"): { logicalPortId?: string } | null;
}

let page: Promise<Page> | undefined;
const load = () => page ??= loadUiModule<Page>(`
  import { NodeCommandPalette, acceptsPort } from "./ui/src/components/node-canvas/NodeCommandPalette";
  import { NODE_STUDIO_COMMANDS } from "./ui/src/lib/nodeStudioCatalog";
  import { isValidFlowConnection } from "./ui/src/lib/nodeConnectionValidation";
  import { resolveNodePort } from "./ui/src/lib/nodePortCatalog";
  export const valid = (connection, nodes, edges) => isValidFlowConnection(connection, nodes, edges);
  export const accepts = (command, sourcePort) => acceptsPort(command, sourcePort);
  export const commands = () => NODE_STUDIO_COMMANDS;
  export const portOf = (node, handle, direction) => resolveNodePort(node, handle, direction);`,
[{ name: "pick-wiring-fixtures", setup(build) {
  build.onResolve({ filter: /hooks\/useLaneCatalog$/ }, () => ({ path: "lane", namespace: "pickwiring" }));
  build.onResolve({ filter: /hooks\/useCreditPlan$/ }, () => ({ path: "credit", namespace: "pickwiring" }));
  build.onLoad({ filter: /.*/, namespace: "pickwiring" }, (args) => ({ loader: "js", resolveDir: fileURLToPath(new URL("../ui/", import.meta.url)), contents: args.path === "lane"
    ? "export const useLaneCatalog = () => ({ catalog: null });"
    : "export const useCreditPlan = () => null;" }));
} }]);

const base = { serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null, status: "empty", pendingRequestId: null, pendingPhase: null };
const node = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { clientId: id, ...base, ...data } });
const NODES = [
  node("gen", "imageNode"), node("gen2", "imageNode"), node("layers", "layersNode", { nodeType: "image-layers" }), node("seg", "segmentNode", { nodeType: "image-segment" }),
  node("pick", "pickNode", { nodeType: "image-pick", pickIndex: null }), node("pick2", "pickNode", { nodeType: "image-pick", pickIndex: null }),
  node("save", "imageSaveNode", { nodeType: "image-save" }), node("element", "elementReferenceNode", { nodeType: "element-reference" }),
  node("clip", "videoNode", { nodeType: "video-generate" }), node("mpw", "mpwNode", { nodeType: "mpw" }),
];
/** A stand-in for the command the node list gets in the next step: only its type and input port decide `acceptsPort`. */
const PICK = { type: "image-pick", inputPorts: [{ id: "images", type: "images" }], outputPorts: [{ id: "image-output", type: "image" }] };
const out = (nodeId: string, handleId: string, logicalPortId: string, type: string) => ({ nodeId, handleId, logicalPortId, direction: "output", type });
const wired = [{ id: "l", source: "layers", target: "pick", sourceHandle: "images-out", targetHandle: "images-in" }];

test("a pick node takes the result list of a split node, and only that", async () => {
  const ui = await load();
  const into = (source: string, sourceHandle: string, edges: unknown[] = []) => ui.valid({ source, sourceHandle, target: "pick", targetHandle: "images-in" }, NODES, edges);
  assert.equal(into("layers", "images-out"), true, "the list of a layers node");
  assert.equal(into("seg", "images-out"), true, "the list of a segment node");
  assert.equal(into("gen", "images-out"), false, "a generation batch is no list of results to choose from (its handle is the same name)");
  assert.equal(into("gen", "image-out"), false);
  assert.equal(into("layers", "image-out"), false, "the one file a split node picked is not the list");
  assert.equal(into("element", "refs"), false, "an element reference is a list of images but not a result");
  assert.equal(into("clip", "video-out"), false);
  assert.equal(into("seg", "images-out", wired), false, "one list in; the second is refused");
  assert.equal(ui.valid({ source: "pick2", sourceHandle: "image-out", target: "pick", targetHandle: "images-in" }, NODES, []), false, "not another pick node");
  assert.equal(ui.valid({ source: "pick", sourceHandle: "image-out", target: "pick", targetHandle: "images-in" }, NODES, []), false, "not itself");
});

test("what a pick node hands on goes to every image input, and to a save node", async () => {
  const ui = await load();
  const from = (target: string, targetHandle: string, edges: unknown[] = []) => ui.valid({ source: "pick", sourceHandle: "image-out", target, targetHandle }, NODES, edges);
  assert.equal(from("gen", "img1"), true, "a generation node's source");
  assert.equal(from("gen", "img2"), true);
  assert.equal(from("mpw", "refs-in"), true, "an MPW node's references");
  assert.equal(from("layers", "source-in"), true, "a layers node's source");
  assert.equal(from("seg", "source-in"), true, "a segment node's source");
  assert.equal(from("clip", "img1"), true, "a video node's image");
  assert.equal(from("save", "images-in"), true, "a save node: the one file is what that node saves");
  assert.equal(from("gen", "prompt-in"), false);
  // The save node's rule for everything else is unchanged: only a batch output and a pick node's file reach it.
  assert.equal(ui.valid({ source: "gen", sourceHandle: "image-out", target: "save", targetHandle: "images-in" }, NODES, []), false, "a generation node's picture still does not");
  assert.equal(ui.valid({ source: "layers", sourceHandle: "image-out", target: "save", targetHandle: "images-in" }, NODES, []), false);
  assert.equal(ui.valid({ source: "gen", sourceHandle: "images-out", target: "save", targetHandle: "images-in" }, NODES, []), true);
  assert.equal(ui.valid({ source: "layers", sourceHandle: "images-out", target: "save", targetHandle: "images-in" }, NODES, []), true);
  assert.equal(ui.valid({ source: "layers", sourceHandle: "images-out", target: "gen", targetHandle: "img1" }, NODES, []), false, "a list still feeds nothing but a save node and a pick node");
});

test("the split nodes' list has its own logical port, which is what tells it from a generation batch", async () => {
  const ui = await load();
  for (const [id, handle, logical] of [["layers", "images-out", "split-images"], ["seg", "images-out", "split-images"], ["gen", "images-out", "images"],
    ["pick", "images-in", "pick-source"], ["pick", "image-out", "pick-image"]] as const) {
    assert.equal(ui.portOf(NODES.find((entry) => entry.id === id)!, handle, handle.endsWith("-in") ? "input" : "output")?.logicalPortId, logical, `${id} ${handle}`);
  }
});

test("the node list offers a pick node only from a split node's list, and offers that list a save node or a pick node", async () => {
  const ui = await load();
  const list = out("layers", "images-out", "split-images", "images");
  const batch = out("gen", "images-out", "images", "images");
  const picked = out("pick", "image-out", "pick-image", "image");
  const image = out("gen", "image-out", "image", "image");
  const save = ui.commands().find((entry) => entry.type === "image-save")!, generate = ui.commands().find((entry) => entry.type === "image-generate")!;
  const layers = ui.commands().find((entry) => entry.type === "image-segment")!;
  assert.equal(ui.accepts(PICK, list), true);
  assert.equal(ui.accepts(save, list), true);
  assert.equal(ui.accepts(generate, list), false, "a list feeds nothing else");
  assert.equal(ui.accepts(layers, list), false);
  assert.equal(ui.accepts(PICK, batch), false, "a generation batch has nothing to pick from");
  assert.equal(ui.accepts(save, batch), true, "and still goes to a save node, as before");
  assert.equal(ui.accepts(generate, batch), false);
  assert.equal(ui.accepts(PICK, image), false);
  assert.equal(ui.accepts(PICK, picked), false);
  assert.equal(ui.accepts(PICK, out("e", "refs", "element-refs-output", "element-refs")), false);
  assert.equal(ui.accepts(PICK, out("t", "prompt-out", "prompt-output", "prompt")), false);
  assert.equal(ui.accepts(PICK, undefined), true, "with no dragged output it is a node like any other");
  assert.equal(ui.accepts(save, picked), true, "the one file a pick node hands on goes to a save node");
  assert.equal(ui.accepts(generate, picked), true);
  assert.equal(ui.accepts(layers, picked), true);
  assert.equal(ui.accepts(save, image), false, "a generation node's one picture still does not");
});
