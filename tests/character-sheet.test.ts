import assert from "node:assert/strict";
import { test } from "node:test";
import { CHARACTER_SHEET_DEFAULTS, CHARACTER_SHEET_FIELD_MAX, characterSheetOf, type CharacterSheet } from "../shared/workflow/characterSheet.ts";
import { composeCharacterSheetPrompt } from "../ui/src/lib/characterSheetPrompt.ts";
import { nodeTemplateStore } from "../lib/nodeTemplateStore.ts";
import { buildTemplateFile, parseTemplateFile, portableTemplateGraph } from "../lib/nodeTemplateFile.ts";
import { normalizeGraphPayload } from "../lib/graphPayload.ts";
import { collectTemplateSetupIssues, type SetupAccountSnapshot } from "../ui/src/lib/templateSetupIssues.ts";
import { resolveNodePort } from "../ui/src/lib/nodePortCatalog.ts";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";
import type { SessionFull } from "../ui/src/lib/api-sessions.ts";
import { characterSheetHasOutfitReference } from "../ui/src/lib/characterSheetReferences.ts";
import { characterSheetOptions } from "../ui/src/lib/characterSheetOptions.ts";

const ID = "seed-character-sheet-subscription";
const blank: CharacterSheet = { height: "", bodyType: "", photoStyle: "", hairColor: "", upperBodyAngle: "", emotion: "", extra: "" };
const sample: CharacterSheet = { height: "170 cm", bodyType: "균형 잡힌 체형", photoStyle: "스튜디오 사진", hairColor: "검은색",
  upperBodyAngle: "왼쪽 30도", emotion: "차분한 미소", extra: "  신발까지 전신을 보여 주세요.  " };
const accounts: SetupAccountSnapshot = {
  generator: { chatgpt: "connected", grok: "connected" }, mpw: { codex: "connected", claude: "connected", grok: "connected" },
  defaultProvider: "fal", defaultMpwEngine: "codex",
};

test("select presets store the specified strings rather than translated labels", () => {
  const options = characterSheetOptions(key => `translated:${key}`);
  const values = Object.fromEntries(Object.entries(options).map(([key, entries]) => [key, entries.map(([value]) => value)]));
  assert.deepEqual(values, {
    height: ["", "short", "average", "tall"],
    bodyType: ["", "skinny", "slim", "average", "athletic", "muscular", "chubby", "hourglass", "full hourglass", "soft curves", "pear", "inverted triangle", "straight"],
    hairColor: ["", "black", "brown", "blonde", "red", "silver", "white"],
    photoStyle: ["realistic photo", "hyperrealistic", "game character", "anime", "3D render"],
    upperBodyAngle: ["front", "three-quarter right", "three-quarter left"],
    emotion: ["neutral", "happy", "smiling", "joyful", "serious", "thoughtful", "confident", "surprised", "sad", "angry", "shy", "calm"],
  });
});

test("composition omits all blank fields and retains user values verbatim", () => {
  const base = composeCharacterSheetPrompt(CHARACTER_SHEET_DEFAULTS);
  assert.equal(composeCharacterSheetPrompt(blank), base);
  assert.equal(composeCharacterSheetPrompt({ ...blank, height: " \t ", emotion: "\n" }), base);
  const composed = composeCharacterSheetPrompt(sample);
  // The portrait always faces the camera (owner decision 2026-11-03), so a stored angle never reaches the prompt.
  const { upperBodyAngle, ...shown } = sample;
  for (const value of Object.values(shown)) assert.ok(composed.includes(value), value);
  assert.equal(composed.includes(upperBodyAngle), false);
  assert.match(composed, /facing straight toward the camera/);
  const partial = composeCharacterSheetPrompt({ ...blank, height: sample.height, extra: sample.extra });
  assert.ok(partial.includes(sample.height));
  assert.ok(partial.includes(sample.extra));
  for (const key of ["bodyType", "hairColor"] as const) assert.equal(partial.includes(sample[key]), false);
});

test("instantiate yields real editable renderers with two ordered reference slots and the OAuth lane", () => withJobTrackingUi(async ({ runtime: ui }) => {
  const graph = await nodeTemplateStore.instantiate(ID);
  const normalized = ui.normalizeTemplateGraph(JSON.parse(JSON.stringify(graph)));
  assert.deepEqual(normalized.nodes.map(node => node.type), ["elementReferenceNode", "elementReferenceNode", "textNode", "imageNode", "imageSaveNode"]);
  const [face, outfit, form, image, save] = normalized.nodes;
  assert.deepEqual([image.data.provider, image.data.model, image.data.size, image.data.inputCount], ["oauth", "gpt-6.2-sol", "1824x1024", 2]);
  assert.deepEqual(form.data.characterSheet, CHARACTER_SHEET_DEFAULTS);
  assert.equal(form.data.prompt, composeCharacterSheetPrompt(CHARACTER_SHEET_DEFAULTS));
  assert.deepEqual(normalized.edges.map(edge => [edge.source, edge.target, edge.sourceHandle, edge.targetHandle]), [
    [face.id, image.id, "refs", "img1"],
    [form.id, image.id, "prompt-out", "prompt-in"], [image.id, save.id, "images-out", "images-in"],
  ]);
  for (const edge of normalized.edges) {
    const source = normalized.nodes.find(node => node.id === edge.source), target = normalized.nodes.find(node => node.id === edge.target);
    assert.ok(source && target);
    assert.ok(resolveNodePort(source, edge.sourceHandle, "output"));
    assert.ok(resolveNodePort(target, edge.targetHandle, "input"));
  }
  assert.deepEqual(collectTemplateSetupIssues(normalized.nodes, normalized.edges, accounts).map(issue => issue.kind),
    ["missingReference", "emptyCharacterSheet"]);
  form.data = { ...form.data, characterSheet: sample, prompt: composeCharacterSheetPrompt(sample) };
  assert.deepEqual(collectTemplateSetupIssues(normalized.nodes, normalized.edges, accounts).map(issue => issue.kind),
    ["missingReference"]);
  const linked = [...normalized.edges, { id: "outfit-edge", source: outfit.id, target: image.id, sourceHandle: "refs", targetHandle: "img2" }];
  assert.equal(characterSheetHasOutfitReference(form.id, normalized.nodes, linked), false);
  assert.deepEqual(collectTemplateSetupIssues(normalized.nodes, linked, accounts).map(issue => issue.kind), ["missingReference", "missingReference"]);
  outfit.data = { ...outfit.data, ...{ missing: false, refCount: 1, referencePaths: ["outfit.png"] } };
  assert.equal(characterSheetHasOutfitReference(form.id, normalized.nodes, linked), true);
  assert.equal(characterSheetHasOutfitReference(form.id, normalized.nodes, normalized.edges), false);
  assert.notEqual(composeCharacterSheetPrompt(sample, true), composeCharacterSheetPrompt(sample));
}));

test("fields survive template DB, portable export/import, session sanitizer and reload", () => withJobTrackingUi(async f => {
  const graph = await nodeTemplateStore.instantiate(ID);
  const form = graph.nodes.find(node => node.data?.nodeType === "text-input");
  assert.ok(form?.data);
  form.data = { ...form.data, characterSheet: sample, prompt: composeCharacterSheetPrompt(sample) };
  const created = await nodeTemplateStore.create({ name: "Character round trip", graph });
  let importedId: string | undefined;
  try {
    const reloaded = await nodeTemplateStore.get(created.id);
    assert.ok(reloaded);
    const portable = parseTemplateFile(JSON.parse(JSON.stringify(buildTemplateFile(reloaded))));
    const imported = await nodeTemplateStore.create(portable);
    importedId = imported.id;
    const ui = f.runtime, normalized = ui.normalizeTemplateGraph(JSON.parse(JSON.stringify(await nodeTemplateStore.instantiate(imported.id))));
    assert.deepEqual(normalized.nodes.filter(node => node.type === "elementReferenceNode").map(node => node.data.characterSheetReference), ["face", "outfit"]);
    const text = normalized.nodes.find(node => node.type === "textNode");
    assert.ok(text);
    const saved = f.defer<SessionFull>();
    f.route("PUT", "/api/sessions/sheet-session/graph", request => {
      saved.resolve({ id: "sheet-session", title: "Sheet", createdAt: 1, updatedAt: 1, graphVersion: 2, ...JSON.parse(JSON.stringify(request.body)) });
      return Response.json({ graphVersion: 2 });
    });
    ui.useAppStore.setState({ graphNodes: [text], graphEdges: [], activeSessionId: "sheet-session", activeSessionGraphVersion: 1, sessionLoading: false });
    ui.useAppStore.getState().scheduleGraphSave();
    await ui.useAppStore.getState().flushGraphSave("manual");
    const session = await saved.promise, rows = normalizeGraphPayload(session.nodes, session.edges);
    const restored = ui.mapSessionToGraph({ ...session,
      nodes: rows.nodes.map(row => ({ id: row.id, x: row.x, y: row.y, data: JSON.parse(row.dataJson) })) });
    assert.equal(restored.graphNodes[0].type, "textNode");
    assert.deepEqual(restored.graphNodes[0].data.characterSheet, sample);
    assert.equal(restored.graphNodes[0].data.prompt, composeCharacterSheetPrompt(sample));
  } finally {
    await nodeTemplateStore.remove(created.id);
    if (importedId) await nodeTemplateStore.remove(importedId);
  }
}));

test("portable boundary allows only bounded form strings on text-input nodes", () => {
  const dirty = { ...sample, height: "가".repeat(CHARACTER_SHEET_FIELD_MAX + 1), bodyType: 123, secret: "do-not-export" };
  const graph = portableTemplateGraph({ nodes: [
    { id: "form", type: "textNode", position: { x: 0, y: 0 }, data: { nodeType: "text-input", characterSheet: dirty } },
    { id: "image", type: "imageNode", position: { x: 1, y: 0 }, data: { characterSheet: sample } },
  ], edges: [] }, "strict");
  assert.deepEqual(graph.nodes[0].data?.characterSheet, { ...sample, height: "", bodyType: "" });
  assert.equal(graph.nodes[1].data?.characterSheet, undefined);
  assert.deepEqual(characterSheetOf({ height: "가".repeat(CHARACTER_SHEET_FIELD_MAX) }), { ...blank, height: "가".repeat(CHARACTER_SHEET_FIELD_MAX) });
});

test("the node search offers the character sheet form as a prompt-output text node", async () => {
  const { NODE_STUDIO_COMMANDS } = await import("../ui/src/lib/nodeStudioCatalog.ts");
  const command = NODE_STUDIO_COMMANDS.find(item => item.type === "character-sheet");
  assert.ok(command);
  assert.deepEqual(command.outputPorts, [{ id: "prompt-output", type: "prompt" }]);
  const data = command.createData() as { nodeType: string; characterSheet: CharacterSheet; prompt: string };
  assert.equal(data.nodeType, "text-input");
  assert.deepEqual(data.characterSheet, CHARACTER_SHEET_DEFAULTS);
  assert.equal(data.prompt, composeCharacterSheetPrompt(CHARACTER_SHEET_DEFAULTS));
});
