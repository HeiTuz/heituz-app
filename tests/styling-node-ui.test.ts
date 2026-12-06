import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { normalizeGraphPayload } from "../lib/graphPayload.ts";
import { STYLING_OPTIONS, STYLING_REFUSAL_CODES, STYLING_SLOTS, composeStylingPrompt, stylingProblems, stylingSlotLocked } from "../shared/workflow/styling.ts";
import { stylingFieldLabel, stylingOptionLabel, stylingSlotLabel, stylingText } from "../ui/src/i18n/stylingNode.ts";
import { SUPPORTED_LOCALES } from "../ui/src/i18n/locale.ts";
import { loadUiModule } from "./_renderUi.ts";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";
import type { SessionFull } from "../ui/src/lib/api-sessions.ts";

/**
 * The styling node on the canvas: the one write that keeps the prompt composed from the options and photos, the save round trip,
 * what is told before a run, and the words in all four languages. Wording is not asserted: only structure, order, branches and keys.
 */

const textNode = (id: string, data: Record<string, unknown>) => ({ id, type: "textNode", position: { x: 0, y: 0 }, data: { clientId: id, prompt: "", imageUrl: null, status: "empty", ...data } });
const imageNode = (id: string, data: Record<string, unknown> = {}) => ({ id, type: "imageNode", position: { x: 400, y: 0 }, data: { clientId: id, prompt: "", imageUrl: null, status: "empty", ...data } });
const promptEdge = (source: string, target: string) => ({ id: `${source}>${target}`, source, target, sourceHandle: "prompt-out", targetHandle: "prompt-in" });
const photos = (name: string, n = 1) => ({ referencePaths: Array.from({ length: n }, (_, i) => `${name}/${i}.png`) });

test("every write composes the prompt from the options and photos in the same update", () => withJobTrackingUi(async f => {
  const ui = f.runtime;
  ui.useAppStore.setState({ graphNodes: [textNode("s", ui.stylingNodeData())] as never, graphEdges: [], activeSessionId: "sess" });
  const data = () => ui.useAppStore.getState().graphNodes[0]!.data as unknown as { prompt: string; styling: Record<string, Record<string, string>>; slots: Record<string, { referencePaths: string[] }> };
  const consistent = () => assert.equal(data().prompt, composeStylingPrompt(data().styling, data().slots));
  const history = () => ui.useAppStore.getState().graphHistoryPast.length;
  consistent();

  let before = history();
  assert.equal(ui.setSlotPhotos("s", "person", ["p/0.png"]), "ok");
  assert.deepEqual(Object.keys(data().slots), ["person"]);
  assert.equal(history(), before + 1, "one history step per write");
  consistent();

  assert.equal(ui.setSlotPhotos("s", "outer", ["o/0.png", "o/1.png"]), "ok");
  const withOuter = data().prompt;
  assert.equal(ui.setStylingField("s", ["outer", "closure"], "open"), true);
  assert.equal(data().styling.outer.closure, "open");
  assert.notEqual(data().prompt, withOuter, "an option of a filled slot changes the sentence");
  consistent();

  // Keystrokes after the first of one edit add no history step; an unknown value is cleaned to "unspecified".
  before = history();
  ui.setStylingField("s", "freePrompt", "a", true);
  ui.setStylingField("s", "freePrompt", "ab", false);
  assert.equal(history(), before + 1);
  assert.equal(data().styling.freePrompt, "ab");
  consistent();
  ui.setStylingField("s", ["outer", "fit"], "nonsense");
  assert.equal(data().styling.outer.fit, "");

  // Emptying a slot removes its key.
  ui.setSlotPhotos("s", "outer", null);
  assert.equal("outer" in data().slots, false);
  assert.deepEqual(Object.keys(data().slots), ["person"]);
  consistent();

  // A photo another slot holds is refused and nothing changes.
  const snapshot = JSON.stringify(data());
  assert.equal(ui.setSlotPhotos("s", "top", ["p/0.png"]), "duplicate");
  assert.equal(ui.setSlotPhotos("s", "top", []), "invalid");
  assert.equal(ui.setSlotPhotos("s", "top", ["../out.png"]), "invalid");
  assert.equal(JSON.stringify(data()), snapshot);

  // One undo takes back one write.
  assert.equal(ui.useAppStore.getState().undoGraph(), true);
  consistent();
}));

test("a dress locks the top and bottom slots for new photos, and clearing is still allowed", () => withJobTrackingUi(async f => {
  const ui = f.runtime;
  ui.useAppStore.setState({ graphNodes: [textNode("s", ui.stylingNodeData())] as never, graphEdges: [], activeSessionId: "sess" });
  const slots = () => (ui.useAppStore.getState().graphNodes[0]!.data as unknown as { slots: Record<string, unknown> }).slots;
  assert.equal(ui.setSlotPhotos("s", "top", ["t/0.png"]), "ok");
  assert.equal(ui.setSlotPhotos("s", "dress", ["d/0.png"]), "ok");
  assert.equal(stylingSlotLocked({ dress: ["d/0.png"] }, "top"), true);
  assert.equal(ui.setSlotPhotos("s", "bottom", ["b/0.png"]), "locked");
  assert.equal("bottom" in slots(), false);
  // The mix that was already there is reported as a problem, and the way out is to clear a side.
  assert.ok(stylingProblems(slots()).includes("STYLING_SLOT_CONFLICT"));
  assert.equal(ui.setSlotPhotos("s", "top", null), "ok");
  assert.ok(!stylingProblems(slots()).includes("STYLING_SLOT_CONFLICT"));
  assert.equal(ui.setSlotPhotos("s", "dress", null), "ok");
  assert.equal(ui.setSlotPhotos("s", "bottom", ["b/0.png"]), "ok");
}));

test("the prompt of a styling node is never written by hand, a plain text node still is", () => withJobTrackingUi(async f => {
  const ui = f.runtime;
  const styling = textNode("s", ui.stylingNodeData());
  ui.useAppStore.setState({ graphNodes: [styling, textNode("t", { nodeType: "text-input", prompt: "old" })] as never, graphEdges: [], activeSessionId: "sess" });
  const prompts = () => ui.useAppStore.getState().graphNodes.map(node => node.data.prompt);
  ui.useAppStore.getState().updateNodePrompt("s", "by hand");
  ui.useAppStore.getState().updateNodePrompt("t", "new");
  assert.deepEqual(prompts(), [styling.data.prompt, "new"]);
  // No prompt library or builder target either.
  assert.equal(ui.insertTargetOf(true, [{ ...styling, selected: true }] as never)?.kind, "blocked");
  assert.equal(ui.insertTargetOf(true, [{ ...textNode("t", { nodeType: "text-input", prompt: "old" }), selected: true }] as never)?.kind, "node");
}));

test("options and photos survive the session save and reload", () => withJobTrackingUi(async f => {
  const ui = f.runtime;
  ui.useAppStore.setState({ graphNodes: [textNode("s", ui.stylingNodeData())] as never, graphEdges: [], activeSessionId: "style-session", activeSessionGraphVersion: 1, sessionLoading: false });
  ui.setSlotPhotos("s", "person", ["p/0.png"]);
  ui.setSlotPhotos("s", "outer", ["o/0.png", "o/1.png"]);
  ui.setStylingField("s", ["outer", "closure"], "open");
  ui.setStylingField("s", ["scene", "pose"], "walking");
  const written = ui.useAppStore.getState().graphNodes[0]!.data;
  const saved = f.defer<SessionFull>();
  f.route("PUT", "/api/sessions/style-session/graph", request => {
    saved.resolve({ id: "style-session", title: "Style", createdAt: 1, updatedAt: 1, graphVersion: 2, ...JSON.parse(JSON.stringify(request.body)) });
    return Response.json({ graphVersion: 2 });
  });
  ui.useAppStore.getState().scheduleGraphSave();
  await ui.useAppStore.getState().flushGraphSave("manual");
  const session = await saved.promise, rows = normalizeGraphPayload(session.nodes, session.edges);
  const restored = ui.mapSessionToGraph({ ...session, nodes: rows.nodes.map(row => ({ id: row.id, x: row.x, y: row.y, data: JSON.parse(row.dataJson) })) });
  const back = restored.graphNodes[0]!;
  assert.equal(back.type, "textNode");
  assert.deepEqual(back.data.styling, written.styling);
  assert.deepEqual(back.data.slots, written.slots);
  assert.equal(back.data.prompt, written.prompt);
  assert.equal(back.data.prompt, composeStylingPrompt(back.data.styling, back.data.slots));
}));

const graph = (slots: Record<string, unknown>, mutate: { image?: Record<string, unknown>; extra?: unknown[]; mpw?: Record<string, unknown> | null } = {}, styling: Record<string, unknown> = {}) => {
  const prompt = composeStylingPrompt(styling, slots);
  const nodes = [textNode("s", { nodeType: "text-input", styling, slots, prompt }), imageNode("img", mutate.image), ...(mutate.mpw ? [{ id: "m", type: "mpwNode", position: { x: 200, y: 0 }, data: { clientId: "m", nodeType: "mpw", prompt: "", ...mutate.mpw } }] : [])];
  const edges = mutate.mpw ? [promptEdge("s", "m"), promptEdge("m", "img")] : [promptEdge("s", "img")];
  return { nodes: nodes as never[], edges: [...edges, ...(mutate.extra ?? [])] as never[] };
};
const FULL = { person: photos("p"), outer: photos("o", 2), bottom: photos("b") };

test("what is told before a run: the node's own problems and the ones its image node adds", () => withJobTrackingUi(async f => {
  const ui = f.runtime;
  const problems = (g: ReturnType<typeof graph>) => ui.stylingRunProblems(g.nodes, g.edges, "img");
  assert.deepEqual(problems(graph(FULL)), []);
  assert.deepEqual(problems(graph({ outer: photos("o") })), ["STYLING_MODEL_REQUIRED"]);
  assert.ok(problems(graph({ person: photos("p") })).includes("STYLING_GARMENT_REQUIRED"));
  assert.ok(problems(graph({ ...FULL, dress: photos("d") })).includes("STYLING_SLOT_CONFLICT"));
  assert.ok(problems(graph({ person: photos("p"), outer: photos("o"), top: photos("o") })).includes("STYLING_DUPLICATE_REFERENCE"));
  assert.ok(problems(graph({ person: photos("p"), outer: photos("o", 6), bottom: photos("b", 5) })).includes("STYLING_TOO_MANY_REFERENCES"));
  // What the image node itself carries or is wired to.
  assert.deepEqual(problems(graph(FULL, { image: { referenceImages: ["data:image/png;base64,AA=="] } })), ["STYLING_EXTRA_INPUTS"]);
  const element = { id: "el", source: "ref", target: "img", sourceHandle: "refs", targetHandle: "img1" };
  assert.deepEqual(problems(graph(FULL, { extra: [element] })), ["STYLING_EXTRA_INPUTS"]);
  // A switched-on MPW node in between rewrites the sentence; a switched-off one passes it on.
  assert.deepEqual(problems(graph(FULL, { mpw: { mpwEnabled: true } })), ["STYLING_EXTRA_INPUTS"]);
  assert.deepEqual(problems(graph(FULL, { mpw: { mpwEnabled: false } })), []);
  // A prompt that is not the composed one.
  const stale = graph(FULL);
  (stale.nodes[0] as { data: { prompt: string } }).data.prompt = "changed elsewhere";
  assert.deepEqual(problems(stale), ["STYLING_PROMPT_STALE"]);
  // A plain text node is not judged.
  const plain = { nodes: [textNode("s", { nodeType: "text-input", prompt: "a dog" }), imageNode("img")] as never[], edges: [promptEdge("s", "img")] as never[] };
  assert.deepEqual(ui.stylingRunProblems(plain.nodes, plain.edges, "img"), []);
  // The run is blocked by the first image node among the targets that has a problem.
  const blocked = graph({ outer: photos("o") });
  assert.deepEqual(ui.stylingRunBlock(blocked.nodes, blocked.edges, ["s", "img"]), { nodeId: "img", problem: "STYLING_MODEL_REQUIRED" });
  assert.equal(ui.stylingRunBlock(...[plain.nodes, plain.edges, ["img"]] as [never[], never[], string[]]), null);
  // The panel of a node nothing is wired to still lists what it needs; one that is ready lists nothing.
  const fresh = [textNode("s", ui.stylingNodeData())] as never[];
  assert.deepEqual(ui.stylingPanelProblems(fresh, [], "s"), ["STYLING_MODEL_REQUIRED", "STYLING_GARMENT_REQUIRED"]);
  const ready = graph(FULL);
  assert.deepEqual(ui.stylingPanelProblems(ready.nodes, ready.edges, "s"), []);
  assert.equal(ui.stylingFedImage(ready.nodes, ready.edges, "s")?.id, "img");
}));

test("a styling node cannot be wired into a video node, and a video node refuses its text", () => withJobTrackingUi(async f => {
  const ui = f.runtime;
  const styling = textNode("s", ui.stylingNodeData());
  const plain = textNode("t", { nodeType: "text-input", prompt: "a dog runs" });
  const video = { id: "v", type: "videoNode", position: { x: 0, y: 0 }, data: { clientId: "v", nodeType: "video-generate", prompt: "", imageUrl: null, status: "empty" } };
  const port = (nodeId: string, direction: "input" | "output") => ({ nodeId, handleId: direction === "input" ? "prompt-in" : "prompt-out", direction, type: "prompt" as const });
  const nodes = [styling, plain, video] as never[];
  assert.deepEqual(ui.canConnectPorts(port("s", "output"), port("v", "input"), { nodes, edges: [] }), { allowed: false, reason: "STYLING_VIDEO" });
  assert.equal(ui.canConnectPorts(port("t", "output"), port("v", "input"), { nodes, edges: [] }).allowed, true);
  assert.equal(ui.canConnectPorts(port("s", "output"), { ...port("i", "input") }, { nodes: [...nodes, imageNode("i")] as never[], edges: [] }).allowed, true, "an image node takes it");
  // A graph that already has the edge still reads its text as a refusal, not as a prompt.
  const edges = [promptEdge("s", "v")] as never[];
  assert.deepEqual(ui.videoPromptOf(nodes, edges, video as never), { reason: "stylingSource" });
  assert.deepEqual(ui.videoPromptOf(nodes, [promptEdge("t", "v")] as never[], video as never), { text: "a dog runs" });
}));

test("the palette offers the styling node next to the character sheet, as a prompt-output text node", async () => {
  const { NODE_STUDIO_COMMANDS } = await import("../ui/src/lib/nodeStudioCatalog.ts");
  const types = NODE_STUDIO_COMMANDS.map(command => command.type);
  assert.equal(types.indexOf("styling"), types.indexOf("character-sheet") + 1);
  const command = NODE_STUDIO_COMMANDS.find(item => item.type === "styling")!;
  assert.deepEqual(command.outputPorts, [{ id: "prompt-output", type: "prompt" }]);
  assert.deepEqual(command.inputPorts, []);
  const data = command.createData() as { nodeType: string; styling: unknown; slots: unknown; prompt: string };
  assert.equal(data.nodeType, "text-input");
  assert.deepEqual(data.slots, {});
  assert.equal(data.prompt, composeStylingPrompt(data.styling, data.slots));
});

test("every option value, field, slot and panel word exists in all four languages", () => {
  for (const locale of SUPPORTED_LOCALES) {
    for (const slot of STYLING_SLOTS) assert.ok(stylingSlotLabel(locale, slot).length > 0, `${locale} slot ${slot}`);
    for (const [key, choices] of Object.entries(STYLING_OPTIONS)) {
      const [group = "", field = ""] = key.split(".");
      // The model's own looks reuse the character sheet's labels (the dictionary); every other value has one here.
      if (group === "person") continue;
      assert.ok(stylingFieldLabel(locale, group, field), `${locale} field ${key}`);
      for (const choice of choices) assert.ok(stylingOptionLabel(locale, group, field, choice.value), `${locale} ${key}=${choice.value}`);
    }
    for (const key of ["refsTotal", "slotsTotalOver", "slotPanel", "slotPhotoCount", "trialGroup", "preview", "problemsTitle", "resync", "unspecified"] as const) {
      assert.ok(stylingText(locale, key, { n: 1, max: 6, slot: "x" }).length > 0, `${locale} ${key}`);
    }
  }
  // Each language fills the placeholders of a sentence the same way.
  for (const key of ["refsTotal", "slotPhotoCount"] as const) {
    const names = SUPPORTED_LOCALES.map(locale => [...stylingText(locale, key).matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort().join());
    assert.equal(new Set(names).size, 1, key);
  }
});

test("every refusal code of a styling run has a sentence in all four dictionaries and an error-code entry", () => withJobTrackingUi(async f => {
  const ui = f.runtime;
  for (const locale of SUPPORTED_LOCALES) {
    const dictionary = JSON.parse(readFileSync(`ui/src/i18n/${locale}.json`, "utf8")) as { styling: { problem: Record<string, string> }; videoNode: { fail: Record<string, string> }; nodeStudio: { commands: Record<string, Record<string, string>>; compatibility: Record<string, string> } };
    for (const code of STYLING_REFUSAL_CODES) assert.ok(dictionary.styling.problem[code]?.trim(), `${locale} ${code}`);
    assert.ok(dictionary.videoNode.fail.stylingSource?.trim() && dictionary.nodeStudio.compatibility.stylingVideo?.trim(), locale);
    assert.ok(dictionary.nodeStudio.commands.styling?.label?.trim() && dictionary.nodeStudio.commands.styling?.description?.trim(), locale);
  }
  for (const code of STYLING_REFUSAL_CODES) {
    assert.equal(ui.errorCodes[code as keyof typeof ui.errorCodes].toastKey, `styling.problem.${code}`, code);
    assert.equal(ui.refusalMessageKey(code as never), `styling.problem.${code}`, code);
  }
}));

test("the panel draws eight tiles, locks top and bottom under a dress, and shows each problem once", async () => {
  const entry = `
    import React from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { StylingPanel } from "./ui/src/components/node-canvas/StylingPanel.tsx";
    import { useAppStore } from "./ui/src/store/useAppStore";
    export function render(nodes, edges) {
      Object.assign(useAppStore.getState(), { graphNodes: nodes, graphEdges: edges, nodeRunPlan: null, nodeBatchRunning: false, locale: "ko", provider: "fal" });
      return renderToStaticMarkup(<StylingPanel id="s" />);
    }`;
  const ui = await loadUiModule<{ render(nodes: unknown[], edges: unknown[]): string }>(entry);
  const count = (html: string, pattern: RegExp) => (html.match(pattern) ?? []).length;
  const slots = { person: photos("p"), top: photos("t"), dress: photos("d", 2) };
  const g = graph(slots, {}, {});
  const html = ui.render(g.nodes, g.edges);
  assert.equal(count(html, /class="styling-tile[ "]/g), 8);
  assert.equal(count(html, /is-locked/g), 2, "top and bottom");
  assert.equal(count(html, /styling-tile__badge/g), 3, "a count badge on each filled slot");
  assert.match(html, /<textarea[^>]*readOnly=""[^>]*>/, "the sentence to send is shown read-only");
  // One list item per problem: the dress and the top together conflict, and there is no garment-only problem.
  assert.equal(count(html, /styling-panel__problems/g), 1);
  assert.equal(count(html, /<li>/g), stylingProblems(slots).length);
  const empty = ui.render([textNode("s", { nodeType: "text-input", styling: {}, slots: {}, prompt: composeStylingPrompt({}, {}) })], []);
  assert.equal(count(empty, /is-empty/g), 8);
  assert.equal(count(empty, /<li>/g), 2);
});

test("the reference loader puts photos into a slot, refuses a locked slot or a photo another slot holds, and does not touch a plain node", async () => {
  const entry = `
    import React from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useNodeReferenceLoad } from "./ui/src/components/node-canvas/useNodeReferenceLoad.ts";
    import { useAppStore } from "./ui/src/store/useAppStore";
    export async function load(nodes, slot, paths) {
      const state = useAppStore.getState(), log = { history: 0, saves: 0 };
      useAppStore.setState = patch => Object.assign(state, patch);
      Object.assign(state, { activeSessionId: "session", nodeRunPlan: null, nodeBatchRunning: false, locale: "ko", graphNodes: nodes, graphEdges: [],
        recordGraphHistory() { log.history++; }, scheduleGraphSave() { log.saves++; } });
      let binding;
      function Probe() { binding = useNodeReferenceLoad("s", slot); return null; }
      renderToStaticMarkup(<Probe />);
      const outcome = await binding.loadChoice({ id: "x", name: "x", thumbnail: "", paths });
      return { outcome, data: state.graphNodes[0].data, ...log };
    }`;
  const ui = await loadUiModule<{ load(nodes: unknown[], slot: string | undefined, paths: string[]): Promise<{ outcome: string; data: Record<string, unknown>; history: number; saves: number }> }>(entry);
  const node = (data: Record<string, unknown>) => [textNode("s", { nodeType: "text-input", styling: {}, prompt: "", ...data })];
  const slotsOf = (result: { data: Record<string, unknown> }) => result.data.slots as Record<string, { referencePaths: string[] }>;

  const put = await ui.load(node({ slots: { person: photos("p") } }), "outer", ["o/0.png", "o/1.png"]);
  assert.equal(put.outcome, "loaded");
  assert.deepEqual(Object.keys(slotsOf(put)), ["person", "outer"]);
  assert.deepEqual(slotsOf(put).outer, { referencePaths: ["o/0.png", "o/1.png"] });
  assert.equal(put.data.prompt, composeStylingPrompt(put.data.styling, put.data.slots));
  assert.deepEqual([put.history, put.saves], [1, 1]);

  const held = { person: photos("p"), top: photos("t") };
  for (const [slots, slot, paths] of [[held, "outer", ["p/0.png"]], [{ ...held, dress: photos("d") }, "bottom", ["b/0.png"]]] as const) {
    const refused = await ui.load(node({ slots }), slot, [...paths]);
    assert.equal(refused.outcome, "failed", slot);
    assert.deepEqual(slotsOf(refused), slots, "nothing was written");
    assert.deepEqual([refused.history, refused.saves], [0, 0]);
  }

  // Without a slot the loader keeps writing the element-reference fields, as before.
  const plain = await ui.load(node({}), undefined, ["r/0.png"]);
  assert.equal(plain.outcome, "loaded");
  assert.deepEqual(plain.data.referencePaths, ["r/0.png"]);
  assert.equal("slots" in plain.data, false);
});

test("refining the free sentence sends that sentence alone, and only a short single-line same-language answer is offered", () => withJobTrackingUi(async f => {
  const ui = f.runtime;
  const sent: Array<Record<string, unknown>> = [];
  let answer: Response = Response.json({ finalPrompt: "" });
  f.route("POST", "/api/mpw/prepare", request => { sent.push(request.body as Record<string, unknown>); return answer.clone(); });
  const refine = (free: string, finalPrompt: string | Response) => {
    answer = typeof finalPrompt === "string" ? Response.json({ finalPrompt }) : finalPrompt;
    return ui.refineFreePrompt(free, { engine: "codex", model: "m" });
  };
  const free = "골목에서 걷다가 뒤돌아보는 느낌";

  assert.deepEqual(await refine(free, "골목을 걷다 뒤돌아보는 장면."), { text: "골목을 걷다 뒤돌아보는 장면." });
  // The call carries the wrapped sentence, the Seedream target and no references.
  const body = sent[0]!;
  assert.equal(body.input, ui.stylingRefineInput(free));
  assert.ok((body.input as string).endsWith(free));
  assert.deepEqual(body.target, { provider: "fal", model: "seedream-5-5" });
  assert.equal("references" in body, false);
  assert.deepEqual([body.engine, body.model], ["codex", "m"]);

  assert.deepEqual(await refine(free, free), { rejected: "same" });
  assert.deepEqual(await refine(free, ` ${free}! `), { rejected: "same" });
  assert.deepEqual(await refine(free, "가".repeat(401)), { rejected: "tooLong" });
  assert.deepEqual(await refine("짧은 말", "가".repeat(120)), { rejected: "tooLong" }, "more than three times and 100 characters longer");
  assert.deepEqual(await refine(free, "A person walks in an alley and looks back."), { rejected: "notKorean" });
  assert.deepEqual(await refine("a walk", "A walk in an alley."), { text: "A walk in an alley." }, "an English source may stay English");
  assert.deepEqual(await refine(free, "첫 줄\n둘째 줄"), { rejected: "multiline" });

  // A failure throws with its code, and nothing is offered.
  await assert.rejects(refine(free, Response.json({ error: { code: "MPW_DISCONNECTED", message: "x" } }, { status: 503 })), (error: { code?: string }) => error.code === "MPW_DISCONNECTED");
  const ready = { engine: "codex" as const, models: { codex: "m", claude: "", grok: "" }, connected: { codex: true, claude: false, grok: false }, modelOptions: { codex: ["m"], claude: [], grok: [] } };
  assert.equal(ui.refineReady(ready), true);
  assert.equal(ui.refineReady({ ...ready, connected: { ...ready.connected, codex: false } }), false);
  assert.equal(ui.refineReady({ ...ready, modelOptions: { ...ready.modelOptions, codex: [] } }), false);
}));

test("a refined sentence joins the prompt only when saved, and editing the free text drops it", () => withJobTrackingUi(async f => {
  const ui = f.runtime;
  ui.useAppStore.setState({ graphNodes: [textNode("s", ui.stylingNodeData())] as never, graphEdges: [], activeSessionId: "sess" });
  ui.setSlotPhotos("s", "person", ["p/0.png"]);
  const data = () => ui.useAppStore.getState().graphNodes[0]!.data as unknown as { prompt: string; styling: { freePrompt: string; freePromptRefined: string }; slots: never };
  const consistent = () => assert.equal(data().prompt, composeStylingPrompt(data().styling as never, data().slots));
  ui.setStylingField("s", "freePrompt", "원문 문장");
  const original = data().prompt;
  assert.ok(original.includes("원문 문장"));

  // Saving the refined sentence replaces the raw one in the composed prompt.
  ui.setStylingField("s", "freePromptRefined", "다듬은 문장");
  assert.ok(data().prompt.includes("다듬은 문장") && !data().prompt.includes("원문 문장"));
  consistent();
  // Discarding goes back to the raw sentence.
  ui.setStylingField("s", "freePromptRefined", "");
  assert.equal(data().prompt, original);
  // Editing the free text drops a saved refined sentence.
  ui.setStylingField("s", "freePromptRefined", "다듬은 문장");
  ui.setStylingField("s", "freePrompt", "원문 문장 수정");
  assert.equal(data().styling.freePromptRefined, "");
  assert.ok(data().prompt.includes("원문 문장 수정"));
  consistent();
}));

test("option boxes: only fully unmeasured options fold, partly measured ones stay with their trial values named", () => withJobTrackingUi(async f => {
  const ui = f.runtime;
  const shoes = ui.groupSlotOptions(ui.slotOptionFields("shoes"));
  assert.deepEqual([shoes.fallback.length, shoes.trial.length], [1, 0], "measured default shoes stays in view");
  assert.deepEqual(shoes.fallback[0]!.trialValues, ["sneakers", "boots", "loafers"]);
  const scene = ui.sceneOptionFields();
  assert.ok(scene.every(field => !field.trial && field.trialValues.length > 0 && !field.trialValues.includes("")));
  const person = ui.groupSlotOptions(ui.slotOptionFields("person"));
  assert.deepEqual([person.state.length, person.trial.length], [0, 4], "every value unmeasured: folded");
  const bottom = ui.groupSlotOptions(ui.slotOptionFields("bottom"));
  assert.deepEqual([bottom.fallback.map(field => field.field), bottom.trial.map(field => field.field)], [["fallback"], ["hem"]]);
  assert.deepEqual(ui.groupSlotOptions(ui.slotOptionFields("dress")).trial.map(field => field.field), ["fit"]);
}));

test("default bottom and shoes apply only without a photo; the other options only with one", () => withJobTrackingUi(async f => {
  const ui = f.runtime;
  const field = (slot: "bottom" | "shoes" | "top", name: string) => ui.slotOptionFields(slot).find(entry => entry.field === name)!;
  assert.equal(ui.optionApplies("shoes", field("shoes", "fallback"), {}), true);
  assert.equal(ui.optionApplies("shoes", field("shoes", "fallback"), { shoes: ["s/0.png"] }), false);
  assert.equal(ui.optionApplies("shoes", field("shoes", "fallback"), {}, "upper"), false, "upper-body shot drops the default shoes");
  assert.equal(ui.optionApplies("bottom", field("bottom", "fallback"), {}), true);
  assert.equal(ui.optionApplies("bottom", field("bottom", "fallback"), { bottom: ["b/0.png"] }), false);
  assert.equal(ui.optionApplies("bottom", field("bottom", "fallback"), { dress: ["d/0.png"] }), false);
  assert.equal(ui.optionApplies("top", field("top", "fit"), {}), false);
  assert.equal(ui.optionApplies("top", field("top", "fit"), { top: ["t/0.png"] }), true);
  // "Applies with a photo" is only said of a slot that has such an option.
  assert.equal(ui.hasPhotoOnlyOptions(ui.slotOptionFields("shoes")), false);
  assert.equal(ui.hasPhotoOnlyOptions(ui.slotOptionFields("top")), true);
}));

test("a dress locks top and bottom for photos, and the lock is one rule", () => {
  assert.deepEqual((["top", "bottom", "outer", "dress", "shoes"] as const).map(slot => stylingSlotLocked({ dress: ["d/0.png"] }, slot)), [true, true, false, false, false]);
  assert.equal(stylingSlotLocked({ top: ["t/0.png"] }, "bottom"), false);
});

test("a styling node reaches a video node through MPW nodes too, from either end and from a palette drop", () => withJobTrackingUi(async f => {
  const ui = f.runtime;
  const mpw = (id: string) => ({ id, type: "mpwNode", position: { x: 0, y: 0 }, data: { clientId: id, nodeType: "mpw", prompt: "", imageUrl: null, status: "empty" } });
  const video = (id: string) => ({ id, type: "videoNode", position: { x: 0, y: 0 }, data: { clientId: id, nodeType: "video-generate", prompt: "", imageUrl: null, status: "empty" } });
  const port = (nodeId: string, direction: "input" | "output") => ({ nodeId, handleId: direction === "input" ? "prompt-in" : "prompt-out", direction, type: "prompt" as const });
  const base = [textNode("s", ui.stylingNodeData()), textNode("t", { nodeType: "text-input", prompt: "a dog" }), mpw("m"), video("v")] as never[];
  // styling -> MPW is fine alone, but not once the MPW feeds a video; MPW -> video is refused once a styling node feeds the MPW.
  assert.equal(ui.canConnectPorts(port("s", "output"), port("m", "input"), { nodes: base, edges: [] }).allowed, true);
  assert.equal(ui.canConnectPorts(port("s", "output"), port("m", "input"), { nodes: base, edges: [promptEdge("m", "v")] as never[] }).reason, "STYLING_VIDEO");
  assert.equal(ui.canConnectPorts(port("m", "output"), port("v", "input"), { nodes: base, edges: [promptEdge("s", "m")] as never[] }).reason, "STYLING_VIDEO");
  assert.equal(ui.canConnectPorts(port("m", "output"), port("v", "input"), { nodes: base, edges: [promptEdge("t", "m")] as never[] }).allowed, true);
  // The palette's new video node, made from a dropped MPW port: the same function judges it.
  assert.equal(ui.stylingVideoLink({ nodes: base, edges: [promptEdge("s", "m")] as never[] }, "m", "v"), true);
  assert.equal(ui.stylingVideoLink({ nodes: base, edges: [promptEdge("t", "m")] as never[] }, "m", "v"), false);
  assert.equal(ui.stylingVideoLink({ nodes: base, edges: [promptEdge("s", "m")] as never[] }, "m", "s"), false, "a styling node is no video");
}));

test("an MPW answer with no sentence is a failure, not 'nothing to fix'", () => withJobTrackingUi(async f => {
  const ui = f.runtime;
  assert.deepEqual(ui.checkRefined("원문 문장", ""), { rejected: "empty" });
  assert.deepEqual(ui.checkRefined("원문 문장", "  \n "), { rejected: "empty" });
  assert.deepEqual(ui.checkRefined("원문 문장", "원문 문장."), { rejected: "same" });
  assert.deepEqual(ui.checkRefined("원문 문장", "더 나은 문장입니다"), { text: "더 나은 문장입니다" });
}));
