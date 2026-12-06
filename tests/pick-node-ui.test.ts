import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The pick node (image.pick) as the canvas draws it: the markup of each state it can be in, how it is added from the node list, and the words in the four
 * languages. What a click does is tested against the real store (pick-node-store.test.ts) and the wiring in pick-node-wiring.test.ts. The words themselves are not
 * pinned: the markup is looked at by the facts it carries (test ids, state, pressed, disabled, counts), and by no raw key showing.
 */

const LOCALES = ["en", "ko", "zh-Hans", "zh-Hant"] as const;
const HASH = "ab".repeat(32);

interface Page {
  render(nodes: unknown[], edges: unknown[], options?: { locale?: string; selected?: boolean }): string;
  palette(commands: unknown[], options?: { sourcePort?: unknown }): string;
  insertion(graph: { nodes: unknown[]; edges: unknown[] }, commandType: string, sourcePort?: unknown): { nodes: Array<Record<string, any>>; edges: Array<Record<string, any>> };
  commands(): Array<Record<string, any>>;
  groups(commands: unknown[]): Array<{ id: string; billing?: string; commands: Array<{ type: string }> }>;
  workflowType(node: unknown): string;
  paste(node: unknown): Record<string, any>;
}

let page: Promise<Page> | undefined;
const load = () => page ??= loadUiModule<Page>(`
  import { createElement as h } from "react"; import { renderToStaticMarkup } from "react-dom/server";
  import { useAppStore } from "./ui/src/store/useAppStore";
  import { PickNode } from "./ui/src/components/node-canvas/PickNode";
  import { NodeCommandPalette } from "./ui/src/components/node-canvas/NodeCommandPalette";
  import { NODE_STUDIO_COMMANDS } from "./ui/src/lib/nodeStudioCatalog";
  import { groupCommands } from "./ui/src/lib/nodePaletteGroups";
  import { buildPaletteInsertion } from "./ui/src/lib/nodeStudioGraph";
  import { sanitizeNodeData } from "./ui/src/lib/nodeClipboard";
  import { workflowTypeOfCanvasNode } from "./shared/workflow/nodeTypes";
  const state = () => useAppStore.getState();
  export function render(nodes, edges, options = {}) {
    Object.assign(state(), { graphNodes: nodes, graphEdges: edges, locale: options.locale ?? "en" });
    const node = nodes.find(entry => entry.id === "P");
    return renderToStaticMarkup(h(PickNode, { id: "P", selected: Boolean(options.selected), data: node.data }));
  }
  export function palette(commands, options = {}) {
    Object.assign(state(), { graphNodes: [], graphEdges: [], locale: "en" });
    globalThis.window = { innerWidth: 1440, innerHeight: 900 };
    return renderToStaticMarkup(h(NodeCommandPalette, { open: true, anchor: { clientX: 10, clientY: 80 }, commands, sourcePort: options.sourcePort, onInsert() {}, onClose() {} }));
  }
  export const insertion = (graph, commandType, sourcePort) => buildPaletteInsertion({ graph, position: { x: 5, y: 6 }, commandType, ...(sourcePort ? { sourcePort } : {}) });
  export const commands = () => NODE_STUDIO_COMMANDS;
  export const groups = (list) => groupCommands(list);
  export const workflowType = workflowTypeOfCanvasNode;
  export const paste = (node) => ({ ...node, data: sanitizeNodeData(node.data) });`,
[{ name: "pick-node-fixtures", setup(build) {
  build.onResolve({ filter: /hooks\/useLaneCatalog$/ }, () => ({ path: "lane", namespace: "pickui" }));
  build.onResolve({ filter: /hooks\/useCreditPlan$/ }, () => ({ path: "credit", namespace: "pickui" }));
  build.onResolve({ filter: /NodeSocket$/ }, () => ({ path: "socket", namespace: "pickui" }));
  build.onLoad({ filter: /.*/, namespace: "pickui" }, (args) => ({ loader: "js", resolveDir: fileURLToPath(new URL("../ui/", import.meta.url)), contents: args.path === "lane"
    ? "export const useLaneCatalog = () => ({ catalog: null });"
    : args.path === "credit" ? "export const useCreditPlan = () => null;"
      : `import { createElement as h } from "react";
         export const NodeSocket = ({ id, media, output }) => h("span", { "data-socket": id, "data-media": media, "data-output": output ? "1" : "0" });
         export const ImageOutputSockets = () => h("span", null);` }));
} }]);

const base = { serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null, status: "empty", pendingRequestId: null, pendingPhase: null };
const node = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { clientId: id, ...base, ...data } });
const LAYER_ITEMS = [
  { filename: "base_1.png", url: "/generated/base_1.png", role: "base", index: 1, thumb: "/generated/.thumbs/base_1.jpg" },
  { filename: "layer_2.png", url: "/generated/layer_2.png", role: "layer", index: 2, name: "Title" },
  { filename: "layer_3.png", url: "/generated/layer_3.png", role: "layer", index: 3 },
];
const layers = (split: Record<string, unknown> | null = {}) => node("S", "layersNode", { nodeType: "image-layers",
  ...(split === null ? {} : { split: { engine: "kie-layers", state: "ready", requestId: "r1", source: { filename: "up.png" }, pick: null, items: LAYER_ITEMS, ...split } }) });
const cut = (index: number, name?: string) => ({ filename: `segments/${HASH}/${index}.png`, url: `/generated/segments/${HASH}/${index}.png`, role: "segment", index, ...(name ? { name } : {}) });
const segments = (extra: Record<string, unknown> = {}) => node("S", "segmentNode", { nodeType: "image-segment",
  split: { engine: "cloud-segment", state: "ready", requestId: null, source: { filename: "src.png" }, sourceHash: HASH, pick: null, items: [cut(1, "parrot"), cut(2), cut(3)], ...extra } });
const pick = (data: Record<string, unknown> = {}) => node("P", "pickNode", { nodeType: "image-pick", pickIndex: null, ...data });
const list = [{ id: "l", source: "S", target: "P", sourceHandle: "images-out", targetHandle: "images-in" }];
const count = (html: string, pattern: RegExp) => (html.match(pattern) ?? []).length;
const itemTags = (html: string) => html.match(/<button[^>]*data-testid="pick-node-item"[^>]*>/g) ?? [];
const button = (html: string, testId: string) => new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`).exec(html)?.[0] ?? null;
const BOUND = { pickIndex: 2, pickBinding: { filename: "layer_2.png", requestId: "r1" }, serverNodeId: "layer_2", imageUrl: "/generated/layer_2.png", status: "ready" };

test("it takes the result list on one socket and hands one image on from one, and every state says which it is in", async () => {
  const ui = await load();
  const states: Array<[string, unknown[], unknown[], string]> = [
    ["no list wired", [pick()], [], "noSource"],
    ["the node it reads has not run", [layers(null), pick()], list, "noResult"],
    ["nothing chosen yet", [layers(), pick()], list, "unpicked"],
    ["set to a number, never chosen on this result", [layers(), pick({ pickIndex: 2 })], list, "unbound"],
    ["set to a number the result does not have", [layers(), pick({ pickIndex: 9 })], list, "indexMissing"],
    ["chosen from an earlier result", [layers({ requestId: "r2" }), pick({ ...BOUND })], list, "stale"],
    ["chosen and current", [layers(), pick({ ...BOUND })], list, "ready"],
  ];
  for (const [name, nodes, edges, state] of states) {
    const html = ui.render(nodes, edges);
    assert.match(html, new RegExp(`data-testid="pick-node"[^>]*data-state="${state}"|data-state="${state}"[^>]*data-testid="pick-node"`), name);
    assert.deepEqual([...html.matchAll(/data-socket="([^"]+)"/g)].map((match) => match[1]), ["images-in", "image-out"], `${name}: one list in, one image out`);
    assert.match(html, /data-socket="image-out"[^>]*data-output="1"|data-output="1"[^>]*data-socket="image-out"/, name);
    assert.equal(button(html, "pick-node-run"), null, `${name}: it makes nothing, so there is no run`);
  }
});

test("the results are listed with the one handed on marked, in words and in a check, and a node that hands nothing on marks none", async () => {
  const ui = await load();
  const ready = ui.render([layers(), pick({ ...BOUND })], list);
  assert.equal(count(ready, /data-testid="pick-node-item"/g), 3);
  const tags = ready.match(/<button[^>]*data-testid="pick-node-item"[^>]*>/g) ?? [];
  assert.deepEqual(tags.map((tag) => /aria-pressed="true"/.test(tag)), [false, true, false], "pressed is the one handed on");
  assert.deepEqual(tags.map((tag) => /is-picked/.test(tag)), [false, true, false]);
  assert.equal(count(ready, /split-node__check/g), 1, "a check beside the border: the border alone is not the signal");
  assert.deepEqual(tags.map((tag) => /data-index="(\d+)"/.exec(tag)![1]), ["1", "2", "3"]);
  assert.match(tags[1]!, /data-filename="layer_2\.png"/);
  assert.match(ready, /data-testid="pick-node-summary"/);
  assert.match(ready, /data-testid="pick-node-alpha"/, "a layer is transparent: the note about it");
  assert.match(ready, /src="\/generated\/\.thumbs\/base_1\.jpg"/, "the small picture is used where the result has one");
  assert.equal(button(ready, "pick-node-reuse"), null, "nothing to bind again");
  const baseHanded = ui.render([layers(), pick({ pickIndex: 1, pickBinding: { filename: "base_1.png", requestId: "r1" }, serverNodeId: "base_1", imageUrl: "/generated/base_1.png", status: "ready" })], list);
  assert.equal(count(baseHanded, /data-testid="pick-node-alpha"/g), 0, "the base image is opaque");
  const none = ui.render([layers(), pick()], list);
  assert.deepEqual([count(none, /is-picked/g), count(none, /split-node__check/g), count(none, /aria-pressed="true"/g), count(none, /data-testid="pick-node-summary"/g)], [0, 0, 0, 0]);
  assert.match(none, /data-testid="pick-node-hint"/, "a fresh node tells what to do, not in amber");
  assert.equal(count(none, /data-testid="pick-node-notice"/g), 0);
});

test("a node whose choice is out of date, or that was set to a number and never chosen, says so in amber and offers the one click that binds it again", async () => {
  const ui = await load();
  for (const [name, nodes] of [
    ["stale", [layers({ requestId: "r2" }), pick({ ...BOUND })]],
    ["unbound", [layers(), pick({ pickIndex: 3 })]],
  ] as const) {
    const html = ui.render([...nodes], list);
    assert.match(html, /data-testid="pick-node-notice"/, name);
    assert.ok(button(html, "pick-node-reuse"), `${name}: use it again`);
    assert.doesNotMatch(button(html, "pick-node-reuse")!, /disabled/);
    assert.equal(count(html, /is-picked/g), 0, `${name}: nothing is handed on`);
    assert.equal(count(html, /split-node__check/g), 0, name);
  }
  const unbound = ui.render([layers(), pick({ pickIndex: 3 })], list);
  assert.equal(count(unbound, /is-criterion/g), 1, "the item it is set to use is outlined, apart from the one handed on");
  assert.match(unbound.match(/<button[^>]*is-criterion[^>]*>/)![0], /data-index="3"/);
  const missing = ui.render([layers(), pick({ pickIndex: 9 })], list);
  assert.match(missing, /data-testid="pick-node-notice"/);
  assert.equal(button(missing, "pick-node-reuse"), null, "there is no such result to use again: another has to be chosen");
  assert.equal(count(missing, /is-criterion/g), 0);
  // A result that is gone is not a thing to bind to: the node waits for a result.
  const gone = ui.render([layers(null), pick({ ...BOUND })], list);
  assert.equal(count(gone, /data-testid="pick-node-item"/g), 0);
  assert.equal(button(gone, "pick-node-reuse"), null);
});

test("while the node it reads is running, or a cut-out is being copied, nothing can be chosen, and it says why in the live region", async () => {
  const ui = await load();
  for (const state of ["submitting", "running"]) {
    const html = ui.render([layers({ state }), pick({ ...BOUND })], list);
    assert.match(html, /data-testid="pick-node-status"/, state);
    assert.match(html, /role="status"/, "the same words in a region that is always on the page");
    assert.deepEqual(itemTags(html).map((tag) => /disabled/.test(tag)), [true, true, true], state);
    assert.match(html, /data-upstream="/);
    assert.equal(count(html, /is-picked/g), 1, "the old result is still the one handed on until the new one comes");
  }
  const unbound = ui.render([layers({ state: "running", requestId: "r2" }), pick({ pickIndex: 2 })], list);
  assert.ok(button(unbound, "pick-node-reuse"));
  assert.match(button(unbound, "pick-node-reuse")!, /disabled/, "nothing is bound to a result that is about to be replaced");
  const copying = ui.render([segments(), pick({ pickIndex: 2, status: "pending", pendingPhase: "promote" })], list);
  assert.equal(count(copying, /data-testid="pick-node-promoting"/g), 1);
  assert.deepEqual(itemTags(copying).map((tag) => /disabled/.test(tag)), [true, true, true]);
  // A first choice waiting on the node it reads or on a copy asks for no click: the line about what it waits for is the only word.
  for (const [name, html] of [
    ["running", ui.render([layers({ state: "running" }), pick()], list)],
    ["copying", ui.render([segments(), pick({ status: "pending", pendingPhase: "promote" })], list)],
  ] as const) {
    assert.match(html, /data-state="unpicked"/, name);
    assert.equal(count(html, /data-testid="pick-node-hint"/g), 0, name);
  }
  const idle = ui.render([layers(), pick()], list);
  assert.equal(count(idle, /data-testid="pick-node-hint"/g), 1);
  assert.equal(count(idle, /data-testid="pick-node-(status|promoting)"/g), 0);
  assert.deepEqual(itemTags(idle).map((tag) => /disabled/.test(tag)), [false, false, false]);
});

test("the cut-outs of a segment result are listed as cut-outs, all transparent, and none is handed on until one is chosen", async () => {
  const ui = await load();
  const html = ui.render([segments(), pick()], list);
  assert.equal(count(html, /data-testid="pick-node-item"/g), 3);
  assert.deepEqual((html.match(/data-index="(\d+)"/g) ?? []).map((entry) => /\d+/.exec(entry)![0]), ["1", "2", "3"], "cut-out numbers count from one");
  assert.equal(count(html, /split-thumb__checker-a/g), 3, "every cut-out is drawn over the checkerboard");
  assert.match(html, new RegExp(`src="/generated/segments/${HASH}/1\\.png"`), "the cut-out itself is shown");
  const handed = ui.render([segments(), pick({ pickIndex: 2, pickBinding: { filename: `seg_${HASH}_2.png`, requestId: null }, serverNodeId: `seg_${HASH}_2`, imageUrl: `/generated/seg_${HASH}_2.png`, status: "ready" })], list);
  assert.deepEqual((handed.match(/<button[^>]*data-testid="pick-node-item"[^>]*>/g) ?? []).map((tag) => /is-picked/.test(tag)), [false, true, false]);
  assert.match(handed, /data-testid="pick-node-alpha"/);
});

test("no language shows a raw key, in any state", async () => {
  const ui = await load();
  const states: Array<[string, unknown[], unknown[]]> = [
    ["no list", [pick()], []], ["not run", [layers(null), pick()], list], ["fresh", [layers(), pick()], list],
    ["unbound", [layers(), pick({ pickIndex: 2 })], list], ["index missing", [layers(), pick({ pickIndex: 9 })], list],
    ["stale", [layers({ requestId: "r2" }), pick({ ...BOUND })], list], ["ready", [layers(), pick({ ...BOUND })], list],
    ["running", [layers({ state: "running" }), pick({ ...BOUND })], list],
    ["promoting", [segments(), pick({ pickIndex: 2, pendingPhase: "promote", status: "pending" })], list],
    ["segments ready", [segments(), pick({ pickIndex: 2, pickBinding: { filename: `seg_${HASH}_2.png`, requestId: null } })], list],
  ];
  for (const locale of LOCALES) {
    for (const [name, nodes, edges] of states) {
      assert.doesNotMatch(ui.render(nodes, edges, { locale }), />(pickNode|segmentNode|layersNode|layers|node|nodeStudio)\.[A-Za-z.]+</, `${locale} ${name}`);
    }
  }
});

type Dictionary = Record<string, unknown>;
function keysOf(value: unknown, prefix = ""): string[] {
  if (typeof value !== "object" || value === null) return [prefix];
  return Object.entries(value as Dictionary).flatMap(([key, entry]) => keysOf(entry, prefix ? `${prefix}.${key}` : key));
}
test("the four dictionaries hold the same pick-node keys with the same placeholders, and its node-list words", () => {
  const read = (locale: string) => JSON.parse(readFileSync(new URL(`../ui/src/i18n/${locale}.json`, import.meta.url), "utf8")) as Dictionary;
  const dictionaries = LOCALES.map(read);
  const own = (dictionary: Dictionary) => (dictionary.pickNode ?? {}) as Dictionary;
  const expected = keysOf(own(dictionaries[0]!)).sort();
  assert.ok(expected.length >= 16);
  for (const [index, dictionary] of dictionaries.entries()) assert.deepEqual(keysOf(own(dictionary)).sort(), expected, LOCALES[index]);
  const valueAt = (dictionary: Dictionary, path: string) => path.split(".").reduce<unknown>((entry, key) => (entry as Dictionary)[key], own(dictionary)) as string;
  for (const path of expected) {
    const holes = (locale: number) => [...valueAt(dictionaries[locale]!, path).matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
    for (let locale = 1; locale < LOCALES.length; locale++) assert.deepEqual(holes(locale), holes(0), `${LOCALES[locale]} ${path}`);
  }
  for (const dictionary of dictionaries) {
    const commands = (dictionary.nodeStudio as { commands: Dictionary }).commands;
    assert.equal(typeof (commands["image-pick"] as Dictionary).label, "string");
    assert.equal(typeof (commands["image-pick"] as Dictionary).description, "string");
    assert.equal(typeof ((dictionary.videoNode as { fail: Dictionary }).fail).pickNotReady, "string");
  }
});

test("the node list offers it with no bill and not as a generation node, from a split node's list and from nowhere else", async () => {
  const ui = await load();
  const command = ui.commands().find((entry) => entry.type === "image-pick")!;
  assert.deepEqual([command.category, command.billing, command.inputPorts.map((port: { type: string }) => port.type), command.outputPorts.map((port: { type: string }) => port.type), command.createData()],
    ["split", undefined, ["images"], ["image"], { nodeType: "image-pick", pickIndex: null }]);
  const own = ui.groups(ui.commands()).find((group) => group.id === "split");
  assert.deepEqual([own?.billing, own?.commands.map((entry) => entry.type)], [undefined, ["image-segment", "image-pick"]], "the heading of the split nodes whose list it reads, not a generate group (those have a bill) and not the prompt writers'");
  assert.ok(ui.groups(ui.commands()).filter((group) => group.id.startsWith("generate")).every((group) => group.commands.every((entry) => entry.type !== "image-pick")));
  const list = { nodeId: "S", handleId: "images-out", logicalPortId: "split-images", direction: "output", type: "images" };
  const batch = { nodeId: "G", handleId: "images-out", logicalPortId: "images", direction: "output", type: "images" };
  const offered = (sourcePort?: unknown) => /id="[^"]*-image-pick"/.test(ui.palette(ui.commands(), { sourcePort }));
  assert.equal(offered(), true, "from the empty canvas it is a node like any other");
  assert.equal(offered(list), true);
  assert.equal(offered(batch), false);
  assert.equal(offered({ nodeId: "G", handleId: "image-out", logicalPortId: "image", direction: "output", type: "image" }), false);
  assert.doesNotMatch(ui.palette(ui.commands(), {}), /id="[^"]*-image-pick"[^>]*disabled/, "it needs no key and no account: never locked");
});

test("adding it from a split node's list makes a pick node with no image data of its own, wired to the one list socket", async () => {
  const ui = await load();
  const split = layers();
  const added = ui.insertion({ nodes: [split], edges: [] }, "image-pick", { nodeId: "S", handleId: "images-out", logicalPortId: "split-images", direction: "output", type: "images" });
  const made = added.nodes.at(-1)!;
  assert.deepEqual([made.type, made.data.nodeType, made.data.pickIndex, made.data.pickBinding, made.data.model, made.data.provider, made.data.serverNodeId, made.data.imageUrl, made.data.status],
    ["pickNode", "image-pick", null, undefined, undefined, undefined, null, null, "empty"]);
  assert.deepEqual([added.edges.length, added.edges[0]!.sourceHandle, added.edges[0]!.targetHandle, added.edges[0]!.target], [1, "images-out", "images-in", made.id]);
  assert.equal(ui.workflowType(made), "image.pick", "the saved graph reads it as the pick type, not a generation node");
  assert.equal(ui.insertion({ nodes: [], edges: [] }, "image-pick").edges.length, 0);
});

test("a pasted pick node keeps the number it was set to and nothing it was bound to", async () => {
  const ui = await load();
  const copy = ui.paste(pick({ ...BOUND, nodeType: "image-pick" }));
  assert.deepEqual([copy.data.pickIndex, copy.data.pickBinding, copy.data.serverNodeId, copy.data.imageUrl, copy.data.status], [2, undefined, null, null, "empty"]);
});
