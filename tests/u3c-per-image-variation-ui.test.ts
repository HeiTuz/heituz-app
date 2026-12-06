import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * U3c, per image, as the canvas draws it: the save node shows under the slide the prompt the shown image was sent with, but only
 * when the images of a node have different prompts; the MPW node keeps the texts it wrote one per image as a folded, numbered list.
 */

interface Screen {
  setState(patch: Record<string, unknown>): void;
  saveNode(id: string): string;
  mpw(data: Record<string, unknown>): string;
}

async function loadScreen(): Promise<Screen> {
  const screen = await loadUiModule<Screen>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { ReactFlowProvider } from "@xyflow/react";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { ImageSaveNode } from "./ui/src/components/node-canvas/ImageSaveNode.tsx";
    import { PromptWorkflowNode } from "./ui/src/components/node-canvas/PromptWorkflowNode.tsx";
    export const setState = (patch) => Object.assign(useAppStore.getState(), patch);
    export const saveNode = (id) => renderToStaticMarkup(createElement(ReactFlowProvider, null, createElement(ImageSaveNode, { id, selected: false })));
    const base = { prompt: "", clientId: "c", serverNodeId: null, parentServerNodeId: null, imageUrl: null, status: "idle", pendingRequestId: null };
    export const mpw = (data) => renderToStaticMarkup(createElement(ReactFlowProvider, null,
      createElement(PromptWorkflowNode, { id: "mpw", data: { ...base, nodeType: "mpw", ...data }, selected: false })));`);
  screen.setState({ locale: "ko", graphNodes: [], graphEdges: [], nodeRunPlan: null, nodeBatchRunning: false });
  return screen;
}

const generator = (batchImages: Array<{ nodeId: string; url: string; prompt?: string }>) =>
  ({ id: "gen", type: "imageNode", position: { x: 0, y: 0 }, data: { clientId: "gen", status: "ready", n: batchImages.length, batchTotal: batchImages.length, batchImages } });
const saveNode = { id: "save", type: "imageSaveNode", position: { x: 0, y: 0 }, data: { clientId: "save", status: "idle" } };
const link = [{ id: "e", source: "gen", target: "save", sourceHandle: "images-out", targetHandle: "images-in" }];

test("the save node shows the shown image's prompt when the node's images have different prompts", async () => {
  const screen = await loadScreen();
  screen.setState({ graphNodes: [generator([
    { nodeId: "r1", url: "/generated/1.png", prompt: "close-up at the pier, low angle" },
    { nodeId: "r2", url: "/generated/2.png", prompt: "wide shot from the lighthouse" },
  ]), saveNode], graphEdges: link });
  const html = screen.saveNode("save");
  assert.match(html, /class="image-save-node__prompt nodrag"/);
  assert.match(html, /close-up at the pier, low angle/, "the first slide's own prompt");
  assert.doesNotMatch(html, /wide shot from the lighthouse/, "not the other slide's");
  assert.match(html, /aria-expanded="false"[^>]*>문장 펼치기</);
});

test("the save node shows no prompt when all images of a node share one", async () => {
  const screen = await loadScreen();
  screen.setState({ graphNodes: [generator([
    { nodeId: "r1", url: "/generated/1.png", prompt: "the same words" },
    { nodeId: "r2", url: "/generated/2.png", prompt: "the same words" },
  ]), saveNode], graphEdges: link });
  assert.doesNotMatch(screen.saveNode("save"), /image-save-node__prompt/);
});

test("the MPW node lists the texts it wrote one per image, numbered, under the first", async () => {
  const screen = await loadScreen();
  screen.setState({ graphNodes: [], graphEdges: [] });
  const html = screen.mpw({ workflowPhase: "ready", workflowOutput: "first", workflowOutputs: ["first", "second", "third"] });
  assert.match(html, /<details class="workflow-node__outputs nodrag"><summary>문장 3개<\/summary><ol><li>first<\/li><li>second<\/li><li>third<\/li><\/ol><\/details>/);
  assert.doesNotMatch(screen.mpw({ workflowPhase: "ready", workflowOutput: "only" }), /workflow-node__outputs/);
});
