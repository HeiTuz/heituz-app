import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The node on the canvas, rendered (P5b S6): a node held by the ledger shows HoldRow's compact row in its footer (the status and
 * the two verbs, never a retry), and a text -> MPW -> image chain offers "run up to here" on the image node, in its "..." menu (B7b).
 */

interface Rendered {
  setState(patch: Record<string, unknown>): void;
  node(id: string, data: Record<string, unknown>): string;
  /** The ids of the "..." menu's items for a node in this state (labels are not read: prose is not pinned). */
  moreIds(flags: Record<string, boolean>): string[];
}

/** What the node's option controls read from the workspace panel; the rest of the store is not needed to draw a node. */
const PANEL = { provider: "oauth", imageModel: "gpt-6-luna", imageToolModel: null, quality: "high", format: "png", moderation: "auto", videoModelSelected: false,
  getResolvedSize: () => "1024x1024", referenceLimit: 5, modelCapabilities: null, nodeRunPlan: null, elementCatalog: [] };

async function load(): Promise<Rendered> {
  const ui = await loadUiModule<Rendered>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { ReactFlowProvider } from "@xyflow/react";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { ImageNode } from "./ui/src/components/ImageNode.tsx";
    import { nodeMoreEntries } from "./ui/src/components/node-canvas/imageNodeMenu.tsx";
    export const moreIds = (flags) => nodeMoreEntries((key) => key, flags, {}).filter((entry) => "id" in entry).map((entry) => entry.id);
    export const setState = (patch) => Object.assign(useAppStore.getState(), patch);
    export const node = (id, data) => renderToStaticMarkup(createElement(ReactFlowProvider, null,
      createElement(ImageNode, { id, data, selected: false, type: "imageNode", dragging: false, zIndex: 0, isConnectable: true, positionAbsoluteX: 0, positionAbsoluteY: 0 })));`);
  ui.setState(PANEL);
  return ui;
}

const base = { clientId: "img", serverNodeId: null, parentServerNodeId: null, imageUrl: null, status: "empty", pendingRequestId: null, prompt: "a harbour at dawn", provider: "oauth", model: "gpt-6-luna", referenceImages: [] };
const imageNode = (id: string, data: Record<string, unknown> = {}) => ({ id, type: "imageNode", position: { x: 0, y: 0 }, data: { ...base, clientId: id, ...data } });
const chain = [
  { id: "txt", type: "textNode", position: { x: 0, y: 0 }, data: { nodeType: "text-input", prompt: "a harbour" } },
  { id: "mpw", type: "mpwNode", position: { x: 0, y: 0 }, data: { nodeType: "mpw", prompt: "" } },
];
const chainEdges = [
  { id: "e1", source: "txt", target: "mpw", sourceHandle: "prompt-out", targetHandle: "prompt-in" },
  { id: "e2", source: "mpw", target: "img", sourceHandle: "prompt-out", targetHandle: "prompt-in" },
];

test("the image node of a text -> MPW -> image chain offers 'run up to here' in its menu; a lone node does not", async () => {
  const ui = await load();
  const idle = { ready: false, video: false, busy: false, held: false, planRunning: false };
  assert.deepEqual(ui.moreIds({ ...idle, canRunUpstream: true }), ["run-upstream", "run-dirty", "delete"]);
  assert.deepEqual(ui.moreIds({ ...idle, canRunUpstream: false }), ["delete"]);
  ui.setState({ locale: "ko", graphNodes: [...chain, imageNode("img")], graphEdges: chainEdges, nodeRunPlan: null, provider: "oauth", imageModel: "gpt-6-luna" });
  // The menu is only its trigger until it is pressed: its items are not in the page.
  const html = ui.node("img", base);
  assert.match(html, /class="[^"]*image-node__more/);
  assert.doesNotMatch(html, /여기까지/);
});

test("a held node shows HoldRow compact in its footer: the status and exactly two verbs, no retry, no run-up-to-here, no generate", async () => {
  const ui = await load();
  const hold = { requestId: "req-1", runId: "run_1", attemptId: "att_1", state: "unknown", stage: "settled", reasonCode: "NETWORK_FAILED", reconcilable: true };
  const data = { ...base, status: "error", ledgerHold: hold, errorInfo: { code: "JOB_TRACKING_TIMEOUT", retryable: false } };
  ui.setState({ locale: "ko", graphNodes: [...chain, imageNode("img", data)], graphEdges: chainEdges, nodeRunPlan: null });
  const html = ui.node("img", data);
  assert.match(html, /class="hold-row hold-row--compact"/);
  assert.match(html, /결과 확인 필요/);
  const footer = html.slice(html.indexOf('class="image-node__footer'));
  const verbs = footer.match(/<button[^>]*class="image-node__retry"[^>]*>[^<]*<\/button>/g) ?? [];
  assert.deepEqual(verbs.map((button) => button.replace(/<[^>]*>/g, "")), ["다시 확인", "새로 생성"]);
  assert.doesNotMatch(footer, /image-node__generate/, "a held node offers no Generate");
  assert.deepEqual(ui.moreIds({ ready: false, video: false, busy: false, held: true, canRunUpstream: true, planRunning: false }), ["delete"], "nor a run that would send it again");
  assert.doesNotMatch(html, /hold-row__prompt/, "the prompt is already on the node");
  assert.doesNotMatch(footer, /다시 시도/, "never a retry");
  ui.setState({ locale: "en" });
  assert.deepEqual((ui.node("img", data).match(/<button[^>]*class="image-node__retry"[^>]*>[^<]*<\/button>/g) ?? []).map((button) => button.replace(/<[^>]*>/g, "")), ["Check again", "Generate anew"]);
});

test("a check that is under way disables both verbs; a request that cannot be looked up says so", async () => {
  const ui = await load();
  const hold = { requestId: "req-1", runId: null, attemptId: "att_1", state: "accepted", stage: "resume-pending", reasonCode: null, reconcilable: false, checking: true };
  const data = { ...base, status: "error", ledgerHold: hold };
  ui.setState({ locale: "en", graphNodes: [imageNode("img", data)], graphEdges: [], nodeRunPlan: null });
  const html = ui.node("img", data);
  assert.match(html, /Checking the result/);
  assert.equal((html.match(/<button[^>]*class="image-node__retry"[^>]*disabled=""/g) ?? []).length, 2);
  assert.match(html, /This request cannot be looked up right now/);
});
