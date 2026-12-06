import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

interface Rendered {
  setState(patch: Record<string, unknown>): void;
  mpw(data: Record<string, unknown>): string;
}

const load = () => loadUiModule<Rendered>(`
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { ReactFlowProvider } from "@xyflow/react";
  import { useAppStore } from "./ui/src/store/useAppStore";
  import { PromptWorkflowNode } from "./ui/src/components/node-canvas/PromptWorkflowNode.tsx";
  export const setState = (patch) => { Object.assign(useAppStore.getState(), patch); };
  const base = { prompt: "", clientId: "c", serverNodeId: null, parentServerNodeId: null, imageUrl: null, status: "idle", pendingRequestId: null };
  export const mpw = (data) => renderToStaticMarkup(createElement(ReactFlowProvider, null,
    createElement(PromptWorkflowNode, { id: "mpw", data: { ...base, nodeType: "mpw", ...data }, selected: false })));`);

const sink = (id: string) => ({ id, type: id === "save" ? "textSaveNode" : "imageNode", position: { x: 0, y: 0 }, data: id === "save" ? { nodeType: "text-save" } : { model: id } });
const graph = (targets: string[]) => ({
  graphNodes: [{ id: "mpw", type: "mpwNode", position: { x: 0, y: 0 }, data: { nodeType: "mpw" } }, ...targets.map(sink)],
  graphEdges: targets.map((id) => ({ id: `e-${id}`, source: "mpw", target: id, sourceHandle: "prompt-out", targetHandle: "prompt-in" })),
});

test("an MPW node feeding a model that rewrites prompts itself says so; other targets get no note", async () => {
  const r = await load();
  r.setState({ locale: "en", imageModel: "gpt-6-luna", ...graph(["seedream-5-5"]) });
  assert.match(r.mpw({}), /data-testid="mpw-expansion-note"[^>]*>Seedream 5\.5 rewrites every prompt itself and this cannot be turned off/);
  r.setState({ locale: "ko" });
  assert.match(r.mpw({}), /모델은 모든 프롬프트를 스스로 다시 씁니다\. 끌 수 없으므로/);
  r.setState({ locale: "en", ...graph(["wan-3.0"]) });
  assert.match(r.mpw({}), /can rewrite prompts itself\. The app turns that off/);
  r.setState(graph(["gpt-image-2-5-flare"]));
  assert.doesNotMatch(r.mpw({}), /mpw-expansion-note/);
  r.setState(graph(["save"]));
  assert.doesNotMatch(r.mpw({}), /mpw-expansion-note/, "a text-save node is not an image model");
});

test("a node with no model of its own takes the panel's model for the note", async () => {
  const r = await load();
  r.setState({ locale: "en", imageModel: "seedream-5-5", graphNodes: [graph([]).graphNodes[0], { id: "n", type: "imageNode", position: { x: 0, y: 0 }, data: {} }],
    graphEdges: [{ id: "e", source: "mpw", target: "n", sourceHandle: "prompt-out", targetHandle: "prompt-in" }] });
  assert.match(r.mpw({}), /mpw-expansion-note/);
});

test("an MPW node feeding a text-save node folds its output, and shows the button either way", async () => {
  const r = await load();
  r.setState({ locale: "en", ...graph(["save"]) });
  const open = r.mpw({ workflowOutput: "a sentence", workflowPhase: "ready" });
  assert.match(open, /aria-expanded="true"[^>]*>Hide Output</);
  assert.match(open, /<output[^>]*>a sentence<\/output>/);
  const folded = r.mpw({ workflowOutput: "a sentence", workflowPhase: "ready", outputCollapsed: true });
  assert.match(folded, /aria-expanded="false"[^>]*>Show Output</);
  assert.doesNotMatch(folded, /<output/);
  r.setState(graph(["flare"]));
  const unlinked = r.mpw({ workflowOutput: "a sentence", workflowPhase: "ready", outputCollapsed: true });
  assert.doesNotMatch(unlinked, /Show Output|Hide Output/, "no text-save node: nothing to fold for");
  assert.match(unlinked, /<output[^>]*>a sentence<\/output>/, "the output stays visible without a text-save node");
});
