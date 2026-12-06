import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The segment node as the canvas draws it and wires it: the markup of each state it can be in, the connections it accepts and refuses, how it is added from the
 * node list, and what a save node reads from it. The store's own run is tested against the real store (segment-node-store.test.ts). The words themselves are not
 * pinned: the markup is looked at by the facts it carries (test ids, state, disabled, counts), and by no raw key showing.
 */

const LOCALES = ["en", "ko", "zh-Hans", "zh-Hant"] as const;
const HASH = "ab".repeat(32);

interface Page {
  render(nodes: unknown[], edges: unknown[], options?: { locale?: string; selected?: boolean }): string;
  palette(commands: unknown[], options?: { kie?: string | null }): string;
  accepts(commandType: string, sourcePort?: unknown): boolean;
  valid(connection: unknown, nodes: unknown[], edges: unknown[]): boolean;
  insertion(graph: { nodes: unknown[]; edges: unknown[] }, commandType: string, sourcePort?: unknown): { nodes: Array<Record<string, any>>; edges: Array<Record<string, any>> };
  commands(): Array<Record<string, any>>;
  groups(commands: unknown[]): Array<{ id: string; billing?: string; commands: Array<{ type: string }> }>;
  savedImages(id: string, nodes: unknown[], edges: unknown[]): string[];
  progress(id: string, nodes: unknown[], edges: unknown[]): { done: number; total: number } | null;
  workflowType(node: unknown): string;
  stateOf(data: unknown): Record<string, any>;
  outputOf(split: unknown): { serverNodeId: string | null; imageUrl: string | null };
}

let page: Promise<Page> | undefined;
const load = () => page ??= loadUiModule<Page>(`
  import { createElement as h } from "react"; import { renderToStaticMarkup } from "react-dom/server";
  import { useAppStore } from "./ui/src/store/useAppStore";
  import { setKie } from "lane";
  import { SegmentNode } from "./ui/src/components/node-canvas/SegmentNode";
  import { NodeCommandPalette, acceptsPort } from "./ui/src/components/node-canvas/NodeCommandPalette";
  import { NODE_STUDIO_COMMANDS } from "./ui/src/lib/nodeStudioCatalog";
  import { groupCommands } from "./ui/src/lib/nodePaletteGroups";
  import { isValidFlowConnection } from "./ui/src/lib/nodeConnectionValidation";
  import { buildPaletteInsertion } from "./ui/src/lib/nodeStudioGraph";
  import { savedNodeImages, savingProgress } from "./ui/src/lib/nodeSaveImages";
  import { splitStateOf, splitOutputOf } from "./ui/src/lib/splitNode";
  import { workflowTypeOfCanvasNode } from "./shared/workflow/nodeTypes";
  const state = () => useAppStore.getState();
  export function render(nodes, edges, options = {}) {
    Object.assign(state(), { graphNodes: nodes, graphEdges: edges, locale: options.locale ?? "en" });
    const node = nodes.find(entry => entry.id === "seg");
    return renderToStaticMarkup(h(SegmentNode, { id: "seg", selected: Boolean(options.selected), data: node.data }));
  }
  export function palette(commands, options = {}) {
    setKie(options.kie === undefined ? "ready" : options.kie);
    Object.assign(state(), { graphNodes: [], graphEdges: [], locale: "en" });
    globalThis.window = { innerWidth: 1440, innerHeight: 900 };
    return renderToStaticMarkup(h(NodeCommandPalette, { open: true, anchor: { clientX: 10, clientY: 80 }, commands, onInsert() {}, onClose() {} }));
  }
  export const accepts = (type, sourcePort) => acceptsPort(NODE_STUDIO_COMMANDS.find(command => command.type === type), sourcePort);
  export const valid = (connection, nodes, edges) => isValidFlowConnection(connection, nodes, edges);
  export const insertion = (graph, commandType, sourcePort) => buildPaletteInsertion({ graph, position: { x: 5, y: 6 }, commandType, ...(sourcePort ? { sourcePort } : {}) });
  export const commands = () => NODE_STUDIO_COMMANDS;
  export const groups = (list) => groupCommands(list);
  export const savedImages = savedNodeImages;
  export const progress = savingProgress;
  export const workflowType = workflowTypeOfCanvasNode;
  export const stateOf = (data) => splitStateOf(data, "cloud-segment");
  export const outputOf = splitOutputOf;`,
[{ name: "segment-node-fixtures", setup(build) {
  build.onResolve({ filter: /hooks\/useLaneCatalog$/ }, () => ({ path: "lane", namespace: "segment" }));
  build.onResolve({ filter: /^lane$/ }, () => ({ path: "lane", namespace: "segment" }));
  build.onResolve({ filter: /hooks\/useCreditPlan$/ }, () => ({ path: "credit", namespace: "segment" }));
  build.onResolve({ filter: /NodeSocket$/ }, () => ({ path: "socket", namespace: "segment" }));
  build.onResolve({ filter: /settings\/CreditAccount$/ }, () => ({ path: "login", namespace: "segment" }));
  build.onLoad({ filter: /.*/, namespace: "segment" }, (args) => ({ loader: "js", resolveDir: fileURLToPath(new URL("../ui/", import.meta.url)), contents: args.path === "lane"
    ? "let kie = null; export const setKie = value => { kie = value; }; export const useLaneCatalog = () => ({ catalog: kie === null ? null : { kie: { status: kie } } });"
    : args.path === "credit" ? "export const useCreditPlan = () => null;"
      : args.path === "login" ? `import { createElement as h } from "react"; export const CloudLoginButton = ({ label }) => h("button", { "data-testid": "cloud-login-stub" }, label);`
        : `import { createElement as h } from "react";
         export const NodeSocket = ({ id, media, output }) => h("span", { "data-socket": id, "data-media": media, "data-output": output ? "1" : "0" });
         export const ImageOutputSockets = () => h("span", null, h(NodeSocket, { id: "image-out", media: "image", output: true }), h(NodeSocket, { id: "images-out", media: "images", output: true }));` }));
} }]);

const base = { serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null, status: "empty", pendingRequestId: null, pendingPhase: null };
const node = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { clientId: id, ...base, ...data } });
const src = (data: Record<string, unknown> = {}) => node("src", "imageNode", { serverNodeId: "src", imageUrl: "/generated/src.png", status: "ready", ...data });
const seg = (data: Record<string, unknown> = {}) => node("seg", "segmentNode", { nodeType: "image-segment", ...data });
const wired = [{ id: "e1", source: "src", target: "seg", sourceHandle: "image-out", targetHandle: "source-in" }];
const cut = (index: number, name?: string) => ({ filename: `segments/${HASH}/${index}.png`, url: `/generated/segments/${HASH}/${index}.png`, role: "segment", index, ...(name ? { name } : {}) });
const items = [cut(1, "parrot"), cut(2, "branch"), cut(3)];
const result = (state: string, extra: Record<string, unknown> = {}) => ({ engine: "cloud-segment", state, requestId: null, source: { filename: "src.png" }, sourceHash: HASH, items, pick: null, ...extra });
const count = (html: string, pattern: RegExp) => (html.match(pattern) ?? []).length;
const button = (html: string, testId: string) => new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`).exec(html)?.[0] ?? null;

test("a fresh node with its source wired offers the run, and takes its one image on the one source socket", async () => {
  const ui = await load();
  const html = ui.render([src(), seg()], wired);
  assert.match(html, /data-testid="segment-node"[^>]*data-state="idle"|data-state="idle"[^>]*data-testid="segment-node"/);
  assert.deepEqual([...html.matchAll(/data-socket="([^"]+)"/g)].map((match) => match[1]), ["source-in", "image-out", "images-out"]);
  const run = button(html, "segment-node-run");
  assert.ok(run && !/disabled/.test(run), "the run is offered");
  assert.equal(count(html, /data-testid="segment-node-(status|error|items|signed-out|stale|problem)"/g), 0);
});

test("without a source, or with a source that has no result yet, the run is not offered and the node says why", async () => {
  const ui = await load();
  const noEdge = ui.render([seg()], []);
  assert.match(button(noEdge, "segment-node-run")!, /disabled/);
  assert.match(noEdge, /data-testid="segment-node-problem"/);
  const noResult = ui.render([src({ imageUrl: null, serverNodeId: null, status: "empty" }), seg()], wired);
  assert.match(button(noResult, "segment-node-run")!, /disabled/);
  assert.match(noResult, /data-testid="segment-node-problem"/);
});

test("while the run is open nothing can be started from the node; signed out offers the sign-in instead of a run; a failure offers a retry", async () => {
  const ui = await load();
  for (const state of ["submitting", "running"]) {
    const open = ui.render([src(), seg({ split: result(state, { items: [] }), status: "pending" })], wired);
    assert.match(open, new RegExp(`data-state="${state}"`));
    assert.match(open, /data-testid="segment-node-status"/);
    assert.equal(button(open, "segment-node-run"), null, state);
  }
  const signedOut = ui.render([src(), seg({ split: result("signedOut", { items: [], sourceHash: undefined }), status: "error" })], wired);
  assert.match(signedOut, /data-testid="segment-node-signed-out"/);
  assert.match(signedOut, /data-testid="cloud-login-stub"/);
  assert.equal(button(signedOut, "segment-node-run"), null);
  assert.equal(count(signedOut, /data-testid="segment-node-error"/g), 0, "being signed out is not an error");
  const failed = ui.render([src(), seg({ split: result("failed", { items: [], code: "CLOUD_SEGMENT_RATE_LIMITED" }), status: "error" })], wired);
  assert.match(failed, /data-testid="segment-node-error"/);
  assert.ok(button(failed, "segment-node-run"), "a failed run can be run again");
});

test("a result lists the cut-outs with the one handed on marked, notes the transparency, and offers a run only when the picture changed", async () => {
  const ui = await load();
  const ready = (pick: string | null, source = "src.png", extra: Record<string, unknown> = {}) => ui.render([src(), seg({
    split: result("ready", { pick: pick ? { filename: pick } : null, source: { filename: source } }), status: "ready", ...(pick ? { serverNodeId: pick.replace(".png", ""), imageUrl: `/generated/${pick}` } : {}), ...extra })], wired);
  const none = ready(null);
  assert.equal(count(none, /data-testid="segment-node-item"/g), 3);
  assert.equal(count(none, /aria-pressed="true"/g), 0, "nothing is handed on until one is picked");
  assert.equal(count(none, /data-testid="segment-node-alpha"/g), 0);
  assert.equal(button(none, "segment-node-run"), null, "a result of this very picture needs no run: the cloud keeps it");
  assert.match(none, new RegExp(`<img[^>]*src="/generated/segments/${HASH}/1\\.png"`), "the cut-out itself is shown");
  const picked = ready(`seg_${HASH}_2.png`);
  assert.equal(count(picked, /aria-pressed="true"/g), 1);
  assert.match(picked, new RegExp(`<button[^>]*is-picked[^>]*data-filename="segments/${HASH}/2\\.png"|<button[^>]*data-filename="segments/${HASH}/2\\.png"[^>]*is-picked`));
  assert.match(picked, /data-testid="segment-node-alpha"/);
  const stale = ready(null, "other.png");
  assert.match(stale, /data-testid="segment-node-stale"/, "the picture wired in now is not the one it was made from");
  assert.ok(button(stale, "segment-node-run"), "and running again is offered, as a new request");
  const copying = ready(null, "src.png", { pendingPhase: "promote", status: "pending" });
  assert.equal(count(copying, /data-testid="segment-node-promoting"/g), 1);
  const tags = copying.match(/<button[^>]*data-testid="segment-node-item"[^>]*>/g) ?? [];
  assert.deepEqual([tags.length, tags.filter((tag) => /disabled/.test(tag)).length], [3, 3], "no pick while one is being copied");
});

test("a result with no cut-outs says so and is still a result", async () => {
  const ui = await load();
  const html = ui.render([src(), seg({ split: result("ready", { items: [] }), status: "ready" })], wired);
  assert.equal(count(html, /data-testid="segment-node-(items|item)"/g), 0);
  assert.match(html, /data-testid="segment-node-summary"/);
  assert.equal(button(html, "segment-node-run"), null, "an empty result of this very picture needs no run");
  const other = ui.render([src(), seg({ split: result("ready", { items: [], source: { filename: "other.png" } }), status: "ready" })], wired);
  assert.match(other, /data-testid="segment-node-stale"/, "an empty result is out of date too when the picture changed");
  assert.ok(button(other, "segment-node-run"), "and it can be run again");
});

test("no language shows a raw key, in any state", async () => {
  const ui = await load();
  const states: Array<[string, unknown[], unknown[]]> = [
    ["fresh", [src(), seg()], wired], ["no source", [seg()], []],
    ["submitting", [src(), seg({ split: result("submitting", { items: [] }), status: "pending" })], wired],
    ["running", [src(), seg({ split: result("running", { items: [] }), status: "pending" })], wired],
    ["signed out", [src(), seg({ split: result("signedOut", { items: [] }), status: "error" })], wired],
    ["failed", [src(), seg({ split: result("failed", { items: [], code: "NODE_SEGMENT_LOST" }), status: "error" })], wired],
    ["rate limited", [src(), seg({ split: result("failed", { items: [], code: "CLOUD_SEGMENT_RATE_LIMITED" }), status: "error" })], wired],
    ["ready", [src(), seg({ split: result("ready", { pick: { filename: `seg_${HASH}_1.png` }, source: { filename: "old.png" } }), status: "ready", serverNodeId: `seg_${HASH}_1`, imageUrl: `/generated/seg_${HASH}_1.png` })], wired],
    ["promoting", [src(), seg({ split: result("ready"), status: "pending", pendingPhase: "promote" })], wired],
  ];
  for (const locale of LOCALES) {
    for (const [name, nodes, graphEdges] of states) {
      const html = ui.render(nodes, graphEdges, { locale });
      assert.doesNotMatch(html, />(segmentNode|segments|segmentsPanel|layersNode|layers|node|nodeStudio|provider)\.[A-Za-z.]+</, `${locale} ${name}`);
    }
  }
});

type Dictionary = Record<string, unknown>;
function keysOf(value: unknown, prefix = ""): string[] {
  if (typeof value !== "object" || value === null) return [prefix];
  return Object.entries(value as Dictionary).flatMap(([key, entry]) => keysOf(entry, prefix ? `${prefix}.${key}` : key));
}
test("the four dictionaries hold the same segment-node keys with the same placeholders, and its node-list words", () => {
  const read = (locale: string) => JSON.parse(readFileSync(new URL(`../ui/src/i18n/${locale}.json`, import.meta.url), "utf8")) as Dictionary;
  const dictionaries = LOCALES.map(read);
  const own = (dictionary: Dictionary) => (dictionary.segmentNode ?? {}) as Dictionary;
  const expected = keysOf(own(dictionaries[0]!)).sort();
  assert.ok(expected.length >= 12);
  for (const [index, dictionary] of dictionaries.entries()) assert.deepEqual(keysOf(own(dictionary)).sort(), expected, LOCALES[index]);
  const valueAt = (dictionary: Dictionary, path: string) => path.split(".").reduce<unknown>((entry, key) => (entry as Dictionary)[key], own(dictionary)) as string;
  for (const path of expected) {
    const holes = (locale: number) => [...valueAt(dictionaries[locale]!, path).matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
    for (let locale = 1; locale < LOCALES.length; locale++) assert.deepEqual(holes(locale), holes(0), `${LOCALES[locale]} ${path}`);
  }
  for (const dictionary of dictionaries) {
    const nodeStudio = dictionary.nodeStudio as { palette: { billing: Dictionary }; commands: Dictionary };
    assert.equal(typeof nodeStudio.palette.billing.cloud, "string");
    assert.equal(typeof (nodeStudio.commands["image-segment"] as Dictionary).label, "string");
  }
});

test("what a segment node accepts and offers: one image in, the picked cut-out or the whole list out", async () => {
  const ui = await load();
  const nodes = [src(), seg(), node("again", "segmentNode", { nodeType: "image-segment" }), node("layers", "layersNode", { nodeType: "image-layers" }), node("gen", "imageNode"),
    node("save", "imageSaveNode", { nodeType: "image-save" }), node("element", "elementReferenceNode", { nodeType: "element-reference" }), node("clip", "videoNode", { nodeType: "video-generate" })];
  const into = (source: string, sourceHandle: string, target: string, targetHandle: string, edges: unknown[] = []) => ui.valid({ source, sourceHandle, target, targetHandle }, nodes, edges);
  assert.equal(into("src", "image-out", "seg", "source-in"), true, "a generated image feeds it");
  assert.equal(into("seg", "image-out", "again", "source-in"), true, "one segment node can read another's picked cut-out");
  assert.equal(into("seg", "image-out", "layers", "source-in"), true, "and a layers node can read it");
  assert.equal(into("src", "images-out", "seg", "source-in"), false, "a batch is not an image");
  assert.equal(into("element", "refs", "seg", "source-in"), false, "an element reference is a list of images");
  assert.equal(into("clip", "video-out", "seg", "source-in"), false);
  assert.equal(into("src", "image-out", "seg", "source-in", wired), false, "one image in; the second is refused");
  assert.equal(into("seg", "image-out", "seg", "source-in"), false, "not itself");
  assert.equal(into("seg", "image-out", "gen", "img1"), true, "the picked cut-out feeds a generation node");
  assert.equal(into("seg", "images-out", "save", "images-in"), true, "the whole list goes to a save node");
  assert.equal(into("seg", "image-out", "save", "images-in"), false);
  assert.equal(into("seg", "images-out", "gen", "img1"), false);
});

test("the node list offers it as a cloud node that is never locked, and not to a source that is a list of images", async () => {
  const ui = await load();
  const command = ui.commands().find((entry) => entry.type === "image-segment")!;
  assert.deepEqual([command.category, command.billing, command.inputPorts.map((port: { type: string }) => port.type), command.outputPorts.map((port: { type: string }) => port.type), command.createData()],
    ["split", "cloud", ["image"], ["image", "images"], { nodeType: "image-segment" }]);
  assert.equal(ui.commands().filter((entry) => entry.category === "transform").some((entry) => entry.type === "image-segment"), false);
  assert.ok(ui.groups(ui.commands()).some((group) => group.id === "split" && group.commands.some((entry) => entry.type === "image-segment")));
  for (const kie of ["ready", "missing", null]) assert.doesNotMatch(ui.palette([command], { kie }), /id="[^"]*-image-segment"[^>]*disabled/, `not locked with the KIE lane ${String(kie)}: it needs no key`);
  const image = { nodeId: "src", handleId: "image-out", direction: "output", type: "image" };
  assert.equal(ui.accepts("image-segment", image), true);
  assert.equal(ui.accepts("image-segment", { nodeId: "e", handleId: "refs", direction: "output", type: "element-refs" }), false);
  assert.equal(ui.accepts("image-segment", { nodeId: "src", handleId: "images-out", direction: "output", type: "images" }), false);
  assert.equal(ui.accepts("image-segment", { nodeId: "t", handleId: "prompt-out", direction: "output", type: "prompt" }), false);
});

test("adding it from the node list makes a segment node with no image data of its own, wired to the one source handle", async () => {
  const ui = await load();
  const added = ui.insertion({ nodes: [src()], edges: [] }, "image-segment", { nodeId: "src", handleId: "image-out", direction: "output", type: "image" });
  const made = added.nodes.at(-1)!;
  assert.deepEqual([made.type, made.data.nodeType, made.data.model, made.data.provider, made.data.serverNodeId, made.data.imageUrl, made.data.status], ["segmentNode", "image-segment", undefined, undefined, null, null, "empty"]);
  assert.deepEqual([added.edges.length, added.edges[0]!.sourceHandle, added.edges[0]!.targetHandle, added.edges[0]!.target], [1, "image-out", "source-in", made.id]);
  assert.equal(ui.workflowType(made), "image.segment", "the saved graph reads it as the segment type, not a generation node");
  assert.equal(ui.insertion({ nodes: [], edges: [] }, "image-segment").edges.length, 0);
});

test("a save node reads the whole list of a segment node and counts it as one request while it is open", async () => {
  const ui = await load();
  const nodes = [seg({ split: result("ready") }), node("save", "imageSaveNode", { nodeType: "image-save" })];
  const edges = [{ id: "s", source: "seg", target: "save", sourceHandle: "images-out", targetHandle: "images-in" }];
  assert.deepEqual(ui.savedImages("save", nodes, edges), [1, 2, 3].map((n) => `/generated/segments/${HASH}/${n}.png`));
  assert.equal(ui.progress("save", nodes, edges), null);
  const open = [seg({ split: result("running", { items: [] }), status: "pending" }), nodes[1]!];
  assert.deepEqual(ui.progress("save", open, edges), { done: 0, total: 1 });
  assert.deepEqual(ui.savedImages("save", open, edges), []);
});

test("the pick is the flat copy of one of the result's own cut-outs, and only that: anything else is not a pick and hands nothing on", async () => {
  const ui = await load();
  const output = (split: Record<string, unknown>) => ui.outputOf(ui.stateOf({ split }));
  assert.deepEqual(output(result("ready", { pick: { filename: `seg_${HASH}_2.png` } })), { serverNodeId: `seg_${HASH}_2`, imageUrl: `/generated/seg_${HASH}_2.png` });
  const refused: Array<[string, unknown]> = [
    ["a copy of another picture's cut-out", `seg_${"cd".repeat(32)}_2.png`], ["an index the result does not have", `seg_${HASH}_9.png`],
    ["a cut-out's folder path", `segments/${HASH}/2.png`], ["a path out of the library", "../seg_x.png"], ["some other flat file", "src.png"],
  ];
  for (const [name, filename] of refused) assert.deepEqual(output(result("ready", { pick: { filename } })), { serverNodeId: null, imageUrl: null }, name);
  // A saved graph is data from disk: a cut-out outside the library's folder, or a flat file passed off as one, is dropped.
  const state = ui.stateOf({ split: result("ready", { items: [...items, { ...cut(4), filename: "segments/x/4.png" }, { ...cut(5), filename: "5.png" }, { ...cut(6), role: "layer" }] }) });
  assert.deepEqual(state.items.map((item: { index: number }) => item.index), [1, 2, 3]);
});
