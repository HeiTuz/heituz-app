import { test } from "node:test";
import assert from "node:assert/strict";

import {
  collectTemplateSetupIssues,
  setupAccountSnapshot,
  type SetupAccountSnapshot,
} from "../ui/src/lib/templateSetupIssues";

// Minimal node factory; GraphNode carries many more fields but this pass only reads id/type/data.
const node = (id: string, type: string | undefined, data: Record<string, unknown>) =>
  ({ id, type, data }) as any;

const baseSnapshot: SetupAccountSnapshot = {
  generator: { chatgpt: "connected", grok: "connected" },
  mpw: { codex: "connected", claude: "connected", grok: "connected" },
  defaultProvider: "api",
  defaultMpwEngine: "codex",
};

const noEdges: any[] = [];
// A text link into the node, so a test about the account is not also about a missing input.
const fedInto = (target: string) => [{ id: `in-${target}`, source: "text", target, targetHandle: "prompt-in" }] as any[];

test("reference node with no elementId is a missingReference", () => {
  const issues = collectTemplateSetupIssues(
    [node("ref1", "elementReferenceNode", { nodeType: "element-reference", elementId: null, refCount: 3, missing: false })],
    noEdges,
    baseSnapshot,
  );
  assert.deepEqual(issues, [{ nodeId: "ref1", kind: "missingReference" }]);
});

test("reference node with missing=true is a missingReference even with an elementId", () => {
  const issues = collectTemplateSetupIssues(
    [node("ref2", "elementReferenceNode", { nodeType: "element-reference", elementId: "abc", missing: true, refCount: 2 })],
    noEdges,
    baseSnapshot,
  );
  assert.deepEqual(issues, [{ nodeId: "ref2", kind: "missingReference" }]);
});

test("reference node with refCount <= 0 is a missingReference", () => {
  const issues = collectTemplateSetupIssues(
    [node("ref3", undefined, { nodeType: "element-reference", elementId: "abc", missing: false, refCount: 0 })],
    noEdges,
    baseSnapshot,
  );
  assert.deepEqual(issues, [{ nodeId: "ref3", kind: "missingReference" }]);
});

test("healthy reference node yields no issue", () => {
  const issues = collectTemplateSetupIssues(
    [node("ref4", "elementReferenceNode", { nodeType: "element-reference", elementId: "abc", missing: false, refCount: 2 })],
    noEdges,
    baseSnapshot,
  );
  assert.deepEqual(issues, []);
});

test("text node (type textNode) with blank prompt is an emptyPrompt", () => {
  const issues = collectTemplateSetupIssues(
    [node("txt1", "textNode", { prompt: "   " })],
    noEdges,
    baseSnapshot,
  );
  assert.deepEqual(issues, [{ nodeId: "txt1", kind: "emptyPrompt" }]);
});

test("text node (data.nodeType text-input) with filled prompt yields no issue", () => {
  const issues = collectTemplateSetupIssues(
    [node("txt2", undefined, { nodeType: "text-input", prompt: "a cat in space" })],
    noEdges,
    baseSnapshot,
  );
  assert.deepEqual(issues, []);
});

test("MPW node with disconnected engine reports accountOffline with scope mpw", () => {
  const snapshot: SetupAccountSnapshot = { ...baseSnapshot, mpw: { ...baseSnapshot.mpw, claude: "disconnected" } };
  const issues = collectTemplateSetupIssues(
    [node("mpw1", "mpwNode", { nodeType: "mpw", mpwEngine: "claude", prompt: "x" })],
    fedInto("mpw1"),
    snapshot,
  );
  assert.deepEqual(issues, [{ nodeId: "mpw1", kind: "accountOffline", account: "claude", scope: "mpw" }]);
});

test("MPW node with unknown engine state reports nothing", () => {
  const snapshot: SetupAccountSnapshot = { ...baseSnapshot, mpw: { ...baseSnapshot.mpw, claude: "unknown" } };
  const issues = collectTemplateSetupIssues(
    [node("mpw2", "mpwNode", { nodeType: "mpw", mpwEngine: "claude", prompt: "x" })],
    fedInto("mpw2"),
    snapshot,
  );
  assert.deepEqual(issues, []);
});

test("MPW node with mpwEnabled false and not authModelNode is skipped", () => {
  const snapshot: SetupAccountSnapshot = { ...baseSnapshot, mpw: { ...baseSnapshot.mpw, codex: "disconnected" } };
  const issues = collectTemplateSetupIssues(
    [node("mpw3", "mpwNode", { nodeType: "mpw", mpwEnabled: false, prompt: "x" })],
    fedInto("mpw3"),
    snapshot,
  );
  assert.deepEqual(issues, []);
});

test("MPW node without mpwEngine falls back to defaultMpwEngine", () => {
  const snapshot: SetupAccountSnapshot = { ...baseSnapshot, mpw: { ...baseSnapshot.mpw, codex: "disconnected" } };
  const issues = collectTemplateSetupIssues(
    [node("mpw4", undefined, { nodeType: "mpw", prompt: "x" })],
    fedInto("mpw4"),
    snapshot,
  );
  assert.deepEqual(issues, [{ nodeId: "mpw4", kind: "accountOffline", account: "codex", scope: "mpw" }]);
});

test("generator node without provider uses defaultProvider; oauth disconnected maps to chatgpt", () => {
  const snapshot: SetupAccountSnapshot = {
    ...baseSnapshot,
    generator: { chatgpt: "disconnected", grok: "connected" },
    defaultProvider: "oauth",
  };
  const issues = collectTemplateSetupIssues(
    [node("gen1", "imageNode", { prompt: "x" })],
    noEdges,
    snapshot,
  );
  assert.deepEqual(issues, [{ nodeId: "gen1", kind: "accountOffline", account: "chatgpt", scope: "generator" }]);
});

test("generator node with provider grok maps to grok lane", () => {
  const snapshot: SetupAccountSnapshot = { ...baseSnapshot, generator: { chatgpt: "connected", grok: "disconnected" } };
  const issues = collectTemplateSetupIssues(
    [node("gen2", undefined, { prompt: "x", provider: "grok" })],
    noEdges,
    snapshot,
  );
  assert.deepEqual(issues, [{ nodeId: "gen2", kind: "accountOffline", account: "grok", scope: "generator" }]);
});

test("generator node on an API-key lane reports nothing even when disconnected", () => {
  const snapshot: SetupAccountSnapshot = {
    ...baseSnapshot,
    generator: { chatgpt: "disconnected", grok: "disconnected" },
  };
  const issues = collectTemplateSetupIssues(
    [node("gen3", "imageNode", { prompt: "x", provider: "api" })],
    noEdges,
    snapshot,
  );
  assert.deepEqual(issues, []);
});

test("generator node with an empty prompt and no text link is an emptyPrompt; a text link fills it", () => {
  assert.deepEqual(
    collectTemplateSetupIssues([node("gen4", "imageNode", { prompt: "" })], noEdges, baseSnapshot),
    [{ nodeId: "gen4", kind: "emptyPrompt" }],
  );
  const linked = [{ id: "e", source: "text", target: "gen4", targetHandle: "prompt-in" }] as any[];
  assert.deepEqual(
    collectTemplateSetupIssues([node("text", "textNode", { nodeType: "text-input", prompt: "a kite" }), node("gen4", "imageNode", { prompt: "" })], linked, baseSnapshot),
    [],
  );
});

test("image-save node reports nothing even with an offline default lane", () => {
  const snapshot: SetupAccountSnapshot = { ...baseSnapshot, generator: { chatgpt: "disconnected", grok: "connected" }, defaultProvider: "oauth" };
  const issues = collectTemplateSetupIssues(
    [node("save1", undefined, { nodeType: "image-save", prompt: "" })],
    noEdges,
    snapshot,
  );
  assert.deepEqual(issues, []);
});

test("issues follow node order and contain no duplicates", () => {
  const snapshot: SetupAccountSnapshot = {
    generator: { chatgpt: "disconnected", grok: "connected" },
    mpw: { codex: "disconnected", claude: "connected", grok: "connected" },
    defaultProvider: "oauth",
    defaultMpwEngine: "codex",
  };
  const nodes = [
    node("b-ref", "elementReferenceNode", { nodeType: "element-reference", elementId: null }),
    node("a-txt", "textNode", { prompt: " " }),
    node("z-mpw", "mpwNode", { nodeType: "mpw", prompt: "x" }),
    node("m-gen", "imageNode", { prompt: "x" }),
    // duplicate triggers on the same node must not duplicate the entry
    node("b-ref-dup", undefined, { prompt: "" }),
  ].filter((n) => n.id !== "b-ref-dup");
  nodes.push(node("b-ref", "elementReferenceNode", { nodeType: "element-reference", elementId: "", missing: true }));
  const issues = collectTemplateSetupIssues(nodes, fedInto("z-mpw"), snapshot);
  assert.deepEqual(
    issues.map((i) => i.nodeId),
    ["b-ref", "a-txt", "z-mpw", "m-gen"],
  );
  const keys = issues.map((i) => `${i.nodeId}|${i.kind}`);
  assert.equal(new Set(keys).size, keys.length);
});

test("setupAccountSnapshot: mpwStatusKnown false makes all MPW engines unknown", () => {
  const snap = setupAccountSnapshot({
    oauth: null, grok: null,
    mpwConnected: { codex: true, claude: true, grok: true },
    mpwStatusKnown: false, mpwStatusFailed: false,
    provider: "oauth", mpwEngine: "codex",
  });
  assert.deepEqual(snap.mpw, { codex: "unknown", claude: "unknown", grok: "unknown" });
});

test("setupAccountSnapshot: a failed MPW account read makes all MPW engines unknown", () => {
  const snap = setupAccountSnapshot({
    oauth: null, grok: null,
    mpwConnected: { codex: false, claude: false, grok: false },
    mpwStatusKnown: true, mpwStatusFailed: true,
    provider: "api", mpwEngine: "claude",
  });
  assert.deepEqual(snap.mpw, { codex: "unknown", claude: "unknown", grok: "unknown" });
});

test("setupAccountSnapshot: healthy MPW read maps connected flags to states", () => {
  const snap = setupAccountSnapshot({
    oauth: null, grok: null,
    mpwConnected: { codex: true, claude: false, grok: true },
    mpwStatusKnown: true, mpwStatusFailed: false,
    provider: "api", mpwEngine: "claude",
  });
  assert.deepEqual(snap.mpw, { codex: "connected", claude: "disconnected", grok: "connected" });
  assert.equal(snap.defaultProvider, "api");
  assert.equal(snap.defaultMpwEngine, "claude");
});

test("setupAccountSnapshot: null statuses make both generator lanes unknown", () => {
  const snap = setupAccountSnapshot({
    oauth: null, grok: null,
    mpwConnected: { codex: true, claude: true, grok: true },
    mpwStatusKnown: true, mpwStatusFailed: false,
    provider: "oauth", mpwEngine: "codex",
  });
  assert.deepEqual(snap.generator, { chatgpt: "unknown", grok: "unknown" });
});

test("setupAccountSnapshot: oauth auth_required reads as chatgpt disconnected (laneConnectionOf)", () => {
  // Per accountConnection.ts, auth_required without a dead session is not_connected → "disconnected".
  const snap = setupAccountSnapshot({
    oauth: { status: "auth_required" } as any,
    grok: { status: "ready" } as any,
    mpwConnected: { codex: true, claude: true, grok: true },
    mpwStatusKnown: true, mpwStatusFailed: false,
    provider: "oauth", mpwEngine: "codex",
  });
  assert.equal(snap.generator.chatgpt, "disconnected");
  assert.equal(snap.generator.grok, "connected");
});

test("a text node whose inserted prompts carry text is not empty", () => {
  const issues = collectTemplateSetupIssues(
    [node("text2", "textNode", { nodeType: "text-input", prompt: " ", workflowDraft: { insertedPrompts: [{ id: "p1", name: "Kite", text: "a red kite" }] } })],
    noEdges,
    baseSnapshot,
  );
  assert.deepEqual(issues, []);
});

test("an MPW node with no text linked into it is an emptyPrompt", () => {
  assert.deepEqual(
    collectTemplateSetupIssues([node("mpw9", "mpwNode", { nodeType: "mpw", mpwEngine: "codex" })], noEdges, baseSnapshot),
    [{ nodeId: "mpw9", kind: "emptyPrompt" }],
  );
});

test("starter-template nodes: an unresolved reference or element is listed, a result node is never a generator", () => {
  const snapshot: SetupAccountSnapshot = { ...baseSnapshot, generator: { chatgpt: "disconnected", grok: "connected" }, defaultProvider: "oauth" };
  const issues = collectTemplateSetupIssues([
    node("ref", "imageNode", { kind: "reference", prompt: "", referenceImages: [], media: { placeholder: "reference-image", unresolved: true } }),
    node("el", "imageNode", { kind: "element", prompt: "", referenceImages: [], media: { placeholder: "character-element", unresolved: true } }),
    node("filled", "imageNode", { kind: "reference", prompt: "", referenceImages: ["data:image/png;base64,AA"], media: { placeholder: "reference-image", unresolved: true } }),
    node("res", "imageNode", { kind: "result", prompt: "" }),
  ], noEdges, snapshot);
  assert.deepEqual(issues, [{ nodeId: "ref", kind: "missingReference" }, { nodeId: "el", kind: "missingReference" }]);
});

test("a split node and a pick node are no generators: no empty prompt and no account to sign in to, whatever the default lane is", () => {
  const offline: SetupAccountSnapshot = { ...baseSnapshot, generator: { chatgpt: "disconnected", grok: "disconnected" }, defaultProvider: "oauth" };
  const issues = collectTemplateSetupIssues(
    [node("P", "pickNode", { nodeType: "image-pick", pickIndex: 2, status: "idle" }), node("P2", undefined, { nodeType: "image-pick", pickIndex: null }),
      node("L", "layersNode", { nodeType: "image-layers", prompt: "" }), node("L2", undefined, { nodeType: "image-layers" }),
      node("S", "segmentNode", { nodeType: "image-segment", prompt: "" }), node("S2", undefined, { nodeType: "image-segment" })],
    noEdges,
    offline,
  );
  assert.deepEqual(issues, []);
  // The same nodes with a generator beside them: only the generator is listed, so the check is about the node kind and not a switched-off check.
  assert.deepEqual(collectTemplateSetupIssues([node("L", "layersNode", { nodeType: "image-layers" }), node("G", "imageNode", { prompt: "" })], noEdges, offline).map((issue) => issue.nodeId), ["G", "G"]);
});
