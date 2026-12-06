import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The layers node (and the fal video node) as an earlier version saved it: read-only on the canvas. The markup of each state it can be in, the connections it
 * accepts and refuses, that the node list no longer offers it, and what a save node reads from it. The store is tested against the real store (layers-node-store.test.ts).
 * The words themselves are not pinned: the markup is looked at by the facts it carries (test ids, state, disabled, counts), and by no raw key showing.
 */

const LOCALES = ["en", "ko", "zh-Hans", "zh-Hant"] as const;

interface Page {
  render(nodes: unknown[], edges: unknown[], options?: { locale?: string; selected?: boolean }): string;
  renderFalVideo(nodes: unknown[], edges: unknown[], options?: { locale?: string }): string;
  valid(connection: unknown, nodes: unknown[], edges: unknown[]): boolean;
  commands(): Array<Record<string, any>>;
  groups(commands: unknown[]): Array<{ id: string; billing?: string; commands: Array<{ type: string }> }>;
  savedImages(id: string, nodes: unknown[], edges: unknown[]): string[];
  progress(id: string, nodes: unknown[], edges: unknown[]): { done: number; total: number } | null;
  merge(snapshot: { nodes: unknown[]; edges: unknown[] }, live: unknown[]): { nodes: Array<Record<string, any>> };
  workflowType(node: unknown): string;
}

let page: Promise<Page> | undefined;
const load = () => page ??= loadUiModule<Page>(`
  import { createElement as h } from "react"; import { renderToStaticMarkup } from "react-dom/server";
  import { useAppStore } from "./ui/src/store/useAppStore";
  import { LayersNode } from "./ui/src/components/node-canvas/LayersNode";
  import { FalVideoNode } from "./ui/src/components/node-canvas/FalVideoNode";
  import { NODE_STUDIO_COMMANDS } from "./ui/src/lib/nodeStudioCatalog";
  import { groupCommands } from "./ui/src/lib/nodePaletteGroups";
  import { isValidFlowConnection } from "./ui/src/lib/nodeConnectionValidation";
  import { savedNodeImages, savingProgress } from "./ui/src/lib/nodeSaveImages";
  import { mergeAfterRestore } from "./ui/src/lib/nodeHistory";
  import { workflowTypeOfCanvasNode } from "./shared/workflow/nodeTypes";
  const state = () => useAppStore.getState();
  export function render(nodes, edges, options = {}) {
    Object.assign(state(), { graphNodes: nodes, graphEdges: edges, locale: options.locale ?? "en" });
    const node = nodes.find(entry => entry.id === "layers");
    return renderToStaticMarkup(h(LayersNode, { id: "layers", selected: Boolean(options.selected), data: node.data }));
  }
  export function renderFalVideo(nodes, edges, options = {}) {
    Object.assign(state(), { graphNodes: nodes, graphEdges: edges, locale: options.locale ?? "en" });
    const node = nodes.find(entry => entry.id === "clip");
    return renderToStaticMarkup(h(FalVideoNode, { id: "clip", selected: false, data: node.data }));
  }
  export const valid = (connection, nodes, edges) => isValidFlowConnection(connection, nodes, edges);
  export const commands = () => NODE_STUDIO_COMMANDS;
  export const groups = (list) => groupCommands(list);
  export const savedImages = savedNodeImages;
  export const progress = savingProgress;
  export const merge = mergeAfterRestore;
  export const workflowType = workflowTypeOfCanvasNode;`,
[{ name: "layers-node-fixtures", setup(build) {
  build.onResolve({ filter: /NodeSocket$/ }, () => ({ path: "socket", namespace: "layers" }));
  build.onLoad({ filter: /.*/, namespace: "layers" }, () => ({ loader: "js", resolveDir: fileURLToPath(new URL("../ui/", import.meta.url)), contents: `import { createElement as h } from "react";
         export const NodeSocket = ({ id, media, output }) => h("span", { "data-socket": id, "data-media": media, "data-output": output ? "1" : "0" });
         export const ImageOutputSockets = () => h("span", null, h(NodeSocket, { id: "image-out", media: "image", output: true }), h(NodeSocket, { id: "images-out", media: "images", output: true }));` }));
} }], '{"DEV":true}');

const base = { serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null, status: "empty", pendingRequestId: null, pendingPhase: null };
const node = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { clientId: id, ...base, ...data } });
const src = (data: Record<string, unknown> = {}) => node("src", "imageNode", { serverNodeId: "src", imageUrl: "/generated/src.png", status: "ready", ...data });
const layers = (data: Record<string, unknown> = {}) => node("layers", "layersNode", { nodeType: "image-layers", ...data });
const wired = [{ id: "e1", source: "src", target: "layers", sourceHandle: "image-out", targetHandle: "source-in" }];
const items = [
  { filename: "a-base.png", url: "/generated/a-base.png", role: "base", index: 1, thumb: "/generated/.thumbs/a-base.jpg" },
  { filename: "a-l1.png", url: "/generated/a-l1.png", role: "layer", index: 2, name: "Title" },
  { filename: "a-l2.png", url: "/generated/a-l2.png", role: "layer", index: 3 },
];
const result = (state: string, extra: Record<string, unknown> = {}) => ({ engine: "kie-layers", state, requestId: "layers_x", source: { filename: "src.png" }, items, pick: { filename: "a-base.png" }, ...extra });
const count = (html: string, pattern: RegExp) => (html.match(pattern) ?? []).length;
const button = (html: string, testId: string) => new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`).exec(html)?.[0] ?? null;

test("a saved node with no result shows its sockets and offers no run and no settings", async () => {
  const ui = await load();
  const html = ui.render([src(), layers()], wired);
  assert.match(html, /data-testid="layers-node"[^>]*data-state="idle"|data-state="idle"[^>]*data-testid="layers-node"/);
  assert.deepEqual([...html.matchAll(/data-socket="([^"]+)"/g)].map((match) => match[1]), ["source-in", "image-out", "images-out"]);
  assert.equal(count(html, /<textarea|<select|<input|data-testid="layers-node-(run|cancel|check|items|open-settings|locked)"/g), 0);
});

test("without a source the node says why, and still offers no run", async () => {
  const ui = await load();
  const noEdge = ui.render([layers()], []);
  assert.equal(button(noEdge, "layers-node-run"), null);
  assert.match(noEdge, /data-testid="layers-node-problem"/);
  const noResult = ui.render([src({ imageUrl: null, serverNodeId: null, status: "empty" }), layers()], wired);
  assert.equal(button(noResult, "layers-node-run"), null);
  assert.match(noResult, /data-testid="layers-node-problem"/);
  assert.equal(count(ui.render([src(), layers()], wired), /data-testid="layers-node-problem"/g), 0);
});

test("while a request an earlier version left open is shown only the cancel is offered; in doubt only the check is", async () => {
  const ui = await load();
  const open = ui.render([src(), layers({ split: result("running", { items: [], pick: null }), status: "pending" })], wired);
  assert.match(open, /data-state="running"/);
  assert.match(button(open, "layers-node-cancel")!, /^<button/);
  assert.equal(button(open, "layers-node-run"), null);
  assert.doesNotMatch(open, /<textarea/);
  assert.match(open, /data-testid="layers-node-status"/);
  const doubt = ui.render([src(), layers({ split: result("doubt", { items: [], pick: null, code: null }), status: "error" })], wired);
  assert.match(doubt, /data-state="doubt"/);
  assert.ok(button(doubt, "layers-node-check"));
  assert.equal(button(doubt, "layers-node-run"), null, "a request in doubt cannot be sent again from the node");
  assert.match(doubt, /data-testid="layers-node-error"/);
});

test("a result lists every file with the one handed on marked, and notes a layer's transparency and a source that changed", async () => {
  const ui = await load();
  const ready = (pick: string, source = "src.png") => ui.render([src(), layers({ split: result("ready", { pick: { filename: pick }, source: { filename: source }, estimate: { amount: 12, unit: "credits" }, billed: { amount: 7, unit: "credits" } }), serverNodeId: pick.replace(".png", ""), imageUrl: `/generated/${pick}`, status: "ready" })], wired);
  const html = ready("a-base.png");
  assert.equal(count(html, /data-testid="layers-node-item"/g), 3);
  assert.equal(count(html, /aria-pressed="true"/g), 1);
  assert.match(html, /<button[^>]*is-picked[^>]*data-filename="a-base.png"|<button[^>]*data-filename="a-base.png"[^>]*is-picked/);
  assert.match(html, /<img[^>]*src="\/generated\/\.thumbs\/a-base\.jpg"/, "a small picture is used where the server made one");
  assert.match(html, /<img[^>]*src="\/generated\/a-l2\.png"/, "the file itself otherwise");
  assert.equal(count(html, /data-testid="layers-node-alpha"/g), 0, "the base image is not transparent");
  assert.equal(count(html, /data-testid="layers-node-stale"/g), 0);
  const layer = ready("a-l1.png");
  assert.match(layer, /<button[^>]*data-filename="a-l1.png"[^>]*aria-pressed="true"|<button[^>]*aria-pressed="true"[^>]*data-filename="a-l1.png"/);
  assert.match(layer, /data-testid="layers-node-alpha"/);
  assert.match(ready("a-base.png", "other.png"), /data-testid="layers-node-stale"/, "the picture wired in now is not the one it was made from");
  assert.equal(button(html, "layers-node-run"), null, "a saved result cannot be run again from the node");
  assert.equal(count(html, /layers-node-run/g), 0);
});

test("no language shows a raw key, in any state", async () => {
  const ui = await load();
  const states: Array<[string, unknown[], unknown[], Record<string, never>]> = [
    ["fresh", [src(), layers()], wired, {}], ["no source", [layers()], [], {}],
    ["running", [src(), layers({ split: result("running", { items: [], pick: null }), status: "pending" })], wired, {}],
    ["doubt", [src(), layers({ split: result("doubt", { items: [], pick: null }), status: "error" })], wired, {}],
    ["failed", [src(), layers({ split: result("failed", { code: "NODE_ESTIMATE_FAILED", items: [], pick: null }), status: "error" })], wired, {}],
    ["ready", [src(), layers({ split: result("ready", { pick: { filename: "a-l1.png" }, source: { filename: "old.png" }, capped: true, options: { prompt: "", size: "auto", maxImages: 3, textRecognition: false }, estimate: { amount: 12, unit: "credits" }, billed: { amount: 7, unit: "credits" } }), serverNodeId: "a-l1", imageUrl: "/generated/a-l1.png", status: "ready" })], wired, {}],
  ];
  for (const locale of LOCALES) {
    for (const [name, nodes, edges, options] of states) {
      const html = ui.render(nodes, edges, { ...options, locale });
      assert.doesNotMatch(html, />(layersNode|layers|node|nodeStudio|provider)\.[A-Za-z.]+</, `${locale} ${name}`);
    }
  }
});

type Dictionary = Record<string, unknown>;
function keysOf(value: unknown, prefix = ""): string[] {
  if (typeof value !== "object" || value === null) return [prefix];
  return Object.entries(value as Dictionary).flatMap(([key, entry]) => keysOf(entry, prefix ? `${prefix}.${key}` : key));
}
test("the four dictionaries hold the same layers-node keys with the same placeholders", () => {
  const read = (locale: string) => JSON.parse(readFileSync(new URL(`../ui/src/i18n/${locale}.json`, import.meta.url), "utf8")) as Dictionary;
  const dictionaries = LOCALES.map(read);
  const own = (dictionary: Dictionary) => (dictionary.layersNode ?? {}) as Dictionary;
  const expected = keysOf(own(dictionaries[0]!)).sort();
  assert.ok(expected.length >= 10);
  for (const [index, dictionary] of dictionaries.entries()) assert.deepEqual(keysOf(own(dictionary)).sort(), expected, LOCALES[index]);
  const valueAt = (dictionary: Dictionary, path: string) => path.split(".").reduce<unknown>((entry, key) => (entry as Dictionary)[key], own(dictionary)) as string;
  for (const path of expected) {
    const holes = (locale: number) => [...valueAt(dictionaries[locale]!, path).matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
    for (let locale = 1; locale < LOCALES.length; locale++) assert.deepEqual(holes(locale), holes(0), `${LOCALES[locale]} ${path}`);
  }
  for (const dictionary of dictionaries) {
    const palette = (dictionary.nodeStudio as { palette: { billing: Dictionary } });
    assert.equal(typeof palette.palette.billing.kie, "string");
  }
});

test("what a layers node accepts and offers: one image in, the picked file or the whole result out", async () => {
  const ui = await load();
  const nodes = [src(), layers(), node("again", "layersNode", { nodeType: "image-layers" }), node("gen", "imageNode"), node("save", "imageSaveNode", { nodeType: "image-save" }),
    node("element", "elementReferenceNode", { nodeType: "element-reference" }), node("clip", "videoNode", { nodeType: "video-generate" })];
  const into = (source: string, sourceHandle: string, target: string, targetHandle: string, edges: unknown[] = []) => ui.valid({ source, sourceHandle, target, targetHandle }, nodes, edges);
  assert.equal(into("src", "image-out", "layers", "source-in"), true, "a generated image feeds it");
  assert.equal(into("src", "source-right", "layers", "source-in"), true, "also from the dot a loose drop reports");
  assert.equal(into("layers", "image-out", "again", "source-in"), true, "one layers node can read another's picked file");
  assert.equal(into("src", "images-out", "layers", "source-in"), false, "a batch is not an image");
  assert.equal(into("element", "refs", "layers", "source-in"), false, "an element reference is a list of images, which the node does not read");
  assert.equal(into("clip", "video-out", "layers", "source-in"), false);
  assert.equal(into("src", "image-out", "layers", "source-in", wired), false, "one image in; the second is refused");
  assert.equal(into("layers", "image-out", "layers", "source-in"), false, "not itself");
  assert.equal(into("layers", "image-out", "gen", "img1"), true, "the picked file feeds a generation node");
  assert.equal(into("layers", "image-out", "gen", "img2"), true);
  assert.equal(into("layers", "images-out", "save", "images-in"), true, "the whole result goes to a save node");
  assert.equal(into("layers", "image-out", "save", "images-in"), false, "only the batch output feeds a save node, as for a generator");
  assert.equal(into("layers", "images-out", "gen", "img1"), false, "and a batch feeds nothing but a save node");
  assert.equal(into("layers", "image-out", "layers", "prompt-in"), false);
});

test("the node list no longer offers a layers node or a fal video node, and a saved one is still a layers or fal video type of the saved graph", async () => {
  const ui = await load();
  assert.deepEqual(ui.commands().filter((entry) => entry.type === "image-layers" || entry.type.startsWith("fal-video-")), []);
  assert.deepEqual(ui.groups(ui.commands()).find((group) => group.id === "split")?.commands.map((entry) => entry.type), ["image-segment", "image-pick"]);
  assert.equal(ui.workflowType(layers()), "image.layers");
  assert.equal(ui.workflowType(node("clip", "falVideoNode", { nodeType: "fal-video", falModel: "seedance-2.5" })), "video.fal");
});

test("a saved fal video node shows its prompt, its clip and the download, and offers no run, no quote and no settings", async () => {
  const ui = await load();
  const clip = node("clip", "falVideoNode", { nodeType: "fal-video", falModel: "seedance-2.5", prompt: "a slow pan", imageUrl: "/generated/clip.mp4", serverNodeId: "clip", status: "ready",
    video: { duration: 5, resolution: "720p", aspectRatio: "16:9" } });
  const html = ui.renderFalVideo([src(), clip], [{ id: "e", source: "src", target: "clip", sourceHandle: "image-out", targetHandle: "img1" }]);
  assert.match(html, /data-testid="fal-video-preview"/);
  assert.match(html, /<a[^>]*data-testid="fal-video-download"|<a[^>]*download[^>]*data-testid="fal-video-download"/);
  assert.match(html, /<textarea[^>]*readOnly[^>]*data-testid="fal-video-prompt"|<textarea[^>]*data-testid="fal-video-prompt"[^>]*readOnly/);
  for (const id of ["prompt-in", "img1", "video-out"]) assert.ok(html.includes(`data-socket="${id}"`), `the saved edges still have the ${id} socket to land on`);
  assert.equal(count(html, /data-testid="fal-video-(run|cancel|anew|quote|settings)"/g), 0);
  assert.equal(count(html, /<select|<input|<button/g), 0, "nothing on it can send a request");
});

test("a save node reads the whole result of a layers node, and counts it as one request while it is open", async () => {
  const ui = await load();
  const nodes = [layers({ split: result("ready") }), node("save", "imageSaveNode", { nodeType: "image-save" })];
  const edges = [{ id: "s", source: "layers", target: "save", sourceHandle: "images-out", targetHandle: "images-in" }];
  assert.deepEqual(ui.savedImages("save", nodes, edges), ["/generated/a-base.png", "/generated/a-l1.png", "/generated/a-l2.png"]);
  assert.equal(ui.progress("save", nodes, edges), null);
  const open = [layers({ split: result("running", { items: [], pick: null }), status: "pending" }), nodes[1]!];
  assert.deepEqual(ui.progress("save", open, edges), { done: 0, total: 1 });
  assert.deepEqual(ui.savedImages("save", open, edges), []);
});

test("an undo never takes the request of a split node that is open back to the snapshot's", async () => {
  const ui = await load();
  const live = layers({ split: result("running", { items: [], pick: null }), status: "pending", serverNodeId: null, imageUrl: null });
  const snapshot = layers({ split: undefined, status: "empty" });
  const merged = ui.merge({ nodes: [snapshot], edges: [] }, [live]).nodes[0]!;
  assert.deepEqual([merged.data.split.state, merged.data.split.requestId, merged.data.status], ["running", "layers_x", "pending"]);
  const idle = layers({ split: result("idle", { requestId: null, items: [], pick: null }), status: "empty" });
  assert.equal(ui.merge({ nodes: [layers({ split: result("ready"), status: "ready" })], edges: [] }, [idle]).nodes[0]!.data.split.state, "ready", "a node that holds nothing is restored as it was, as before");
});

test("an undo never takes the request id of a request in doubt, or a finished result, back to a snapshot that has none", async () => {
  const ui = await load();
  const snapshot = layers({ split: undefined, status: "empty" });
  const doubt = layers({ split: result("doubt", { items: [], pick: null }), status: "error", serverNodeId: null, imageUrl: null });
  const kept = ui.merge({ nodes: [snapshot], edges: [] }, [doubt]).nodes[0]!;
  assert.deepEqual([kept.data.split.state, kept.data.split.requestId, kept.data.status], ["doubt", "layers_x", "error"], "the id a request in doubt is looked up by stays");
  const ready = layers({ split: result("ready"), serverNodeId: "a-base", imageUrl: "/generated/a-base.png", status: "ready" });
  const result1 = ui.merge({ nodes: [snapshot], edges: [] }, [ready]).nodes[0]!;
  assert.deepEqual([result1.data.split.state, result1.data.serverNodeId, result1.data.imageUrl, result1.data.status], ["ready", "a-base", "/generated/a-base.png", "ready"], "a result that was paid for stays");
});

test("an undo or redo of a pick on a ready split node follows the snapshot's pick; the request, doubt and items stay live", async () => {
  const ui = await load();
  const picked = (name: string, extra: Record<string, unknown> = {}) => layers({ split: result("ready", { pick: { filename: name }, ...extra }), serverNodeId: name.replace(".png", ""), imageUrl: `/generated/${name}`, status: "ready" });
  const live = picked("a-l2.png", { billed: { amount: 3, unit: "credit" } });
  const back = ui.merge({ nodes: [picked("a-l1.png", { billed: undefined })], edges: [] }, [live]).nodes[0]!;
  assert.deepEqual([back.data.split.pick, back.data.serverNodeId, back.data.imageUrl, back.data.status], [{ filename: "a-l1.png" }, "a-l1", "/generated/a-l1.png", "ready"], "the undo moves the pick and its output together");
  assert.deepEqual([back.data.split.requestId, back.data.split.state, back.data.split.billed, back.data.split.items.length], ["layers_x", "ready", { amount: 3, unit: "credit" }, 3], "what shows a charge is live's");
  // The snapshot's pick is not among the live files: live is kept whole.
  const alien = ui.merge({ nodes: [picked("zz.png", { items: [...items, { filename: "zz.png", url: "/generated/zz.png", role: "layer", index: 4 }] })], edges: [] }, [live]).nodes[0]!;
  assert.deepEqual([alien.data.split.pick, alien.data.serverNodeId], [{ filename: "a-l2.png" }, "a-l2"]);
  // A snapshot of another request (an earlier result, or none) never moves the pick of this one.
  const other = ui.merge({ nodes: [picked("a-l1.png", { requestId: "layers_old" })], edges: [] }, [live]).nodes[0]!;
  assert.equal(other.data.split.pick.filename, "a-l2.png");
  assert.equal(ui.merge({ nodes: [layers({ split: undefined, status: "empty" })], edges: [] }, [live]).nodes[0]!.data.split.pick.filename, "a-l2.png");
  // A snapshot from before any pick (no pick stored) takes the pick back, and the output with it.
  const none = ui.merge({ nodes: [layers({ split: result("ready", { pick: null }), status: "ready" })], edges: [] }, [live]).nodes[0]!;
  assert.deepEqual([none.data.split.pick, none.data.serverNodeId, none.data.imageUrl, none.data.status], [null, null, null, "ready"]);
  // An open request is not touched even when a snapshot of the same id holds another pick.
  const running = layers({ split: result("running", { pick: { filename: "a-l2.png" } }), status: "pending" });
  assert.equal(ui.merge({ nodes: [picked("a-l1.png")], edges: [] }, [running]).nodes[0]!.data.split.pick.filename, "a-l2.png");
});
