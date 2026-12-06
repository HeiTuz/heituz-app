import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readSourceTree } from "./_readTree.mjs";
import { touchLen } from "./_cssLength.ts";

const root = process.cwd();

function readSource(path) {
  return readSourceTree(path);
}

describe("node UI compact metadata contract", () => {
  it("keeps node metadata in a fixed clipped footer slot", () => {
    const component = readSource("ui/src/components/ImageNode.tsx");
    const css = readSource("ui/src/index.css");
    const statusRule = /\.image-node__status\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";
    const actionsRule = /\.image-node__actions\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";

    assert.match(component, /className="image-node__status"/);
    assert.match(component, /title=\{!managed && d\.errorInfo\?\.code \? `\$\{statusLabel\} \[\$\{d\.errorInfo\.code\}\]` : statusLabel\}/);
    assert.match(statusRule, /overflow:\s*hidden/);
    assert.match(statusRule, /text-overflow:\s*ellipsis/);
    assert.match(statusRule, /white-space:\s*nowrap/);
    assert.match(actionsRule, /display:\s*flex/);
    assert.match(actionsRule, /flex:\s*0 1 auto/);
    assert.match(actionsRule, /flex-wrap:\s*wrap/);
    assert.match(actionsRule, /align-items:\s*center/);
  });

  it("keeps preview height fixed while node width follows generated aspect ratio", () => {
    const component = readSource("ui/src/components/ImageNode.tsx");
    const css = readSource("ui/src/index.css");
    const nodeRule = /\.image-node\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";
    const previewRule = /\.image-node__preview\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";
    const imageRule = /\.image-node__preview img[\s,][\s\S]*?\{[^}]*\}/s.exec(css)?.[0] ?? "";

    const sizing = readSource("ui/src/lib/nodePreviewWidth.ts");

    assert.match(sizing, /export function getPreviewWidth\(source: PreviewSource\): number/);
    assert.match(sizing, /NODE_PREVIEW_HEIGHT \* \(width \/ height\)/);
    assert.match(component, /"--node-preview-w": `\$\{getPreviewWidth\(d\)\}px`/);
    assert.match(nodeRule, /width:\s*var\(--node-preview-w,\s*240px\)/);
    assert.match(previewRule, /height:\s*var\(--node-preview-h,\s*240px\)/);
    assert.doesNotMatch(previewRule, /aspect-ratio:\s*1 \/ 1/);
    assert.match(imageRule, /object-fit:\s*contain/);
  });

  it("persists returned node output size so aspect-ratio layout survives reload", async () => {
    const store = readSource("ui/src/store/useAppStore.ts");
    const api = readSource("ui/src/lib/nodeApi.ts");
    assert.match(api, /size\?: string \| null/);
    // A completion records the result's size (and measured pixels) in `resultExecution`, which the reload mapper spreads
    // back as is; the node's own `size` stays an editable input and is only restored, never assigned from a completion.
    assert.match(store, /size: \(d\.size \?\? null\) as string \| null/);
    assert.match(store, /\.\.\.\(d as unknown as ImageNodeData\),/);
    assert.match(store, /size: recovered\.size \?\? n\.data\.size \?\? null/);
    const { completedNodeData } = await import("../ui/src/lib/nodeExecutionSnapshot.ts");
    const { getPreviewWidth } = await import("../ui/src/lib/nodePreviewWidth.ts");
    const data: any = { size: "1024x1024", status: "empty", prompt: "p" };
    const snapshot: any = { request: { provider: "openai", model: "m", size: "1024x1024", prompt: "p" }, referenceDigests: [], mpw: [] };
    const done: any = completedNodeData(data, { nodeId: "n1", url: "/generated/n1.png", size: "1536x1024", width: 1536, height: 1024 }, snapshot);
    assert.equal(done.resultExecution?.result?.size, "1536x1024");
    assert.equal(done.size, "1024x1024");
    assert.equal(getPreviewWidth(done), 360);
    assert.equal(getPreviewWidth(JSON.parse(JSON.stringify(done))), 360);
  });

  it("uses compact regenerate labels", () => {
    const en = readSource("ui/src/i18n/en.json");
    const ko = readSource("ui/src/i18n/ko.json");

    assert.match(en, /"regenerate":\s*"Regen"/);
    assert.match(ko, /"regenerate":\s*"재생성"/);
    assert.doesNotMatch(en, /"regenerate":\s*"Regenerate"/);
  });

  it("keeps the empty-node generate button readable in the compact footer", () => {
    const component = readSource("ui/src/components/ImageNode.tsx");
    // The node's own surface is in ui-node.css, which the footer imports (it is not behind index.css).
    const css = readFileSync(join(root, "ui/src/styles/ui-node.css"), "utf8");
    const en = readSource("ui/src/i18n/en.json");
    const generateRule = /\.image-node__generate\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";

    assert.match(component, /className="image-node__generate"/);
    assert.match(component, /const generateName = t\(creditPending \? "workflow\.creditCheck" : "node\.generateTitle"\)/);
    assert.match(component, /label=\{generateName\}/);
    assert.match(component, /variant="primary"/, "Generate is the node's one main action");
    assert.match(generateRule, new RegExp(String.raw`min-width:\s*${touchLen()}`));
    assert.match(en, /"generate":\s*"Gen"/);
    assert.match(en, /"generateTitle":\s*"Generate node image"/);
  });

  it("keeps canvas overlays readable in both theme palettes", () => {
    const cssPaths = [
      "ui/src/index.css",
      ...readdirSync(join(root, "ui/src/styles"))
        .filter((f) => f.endsWith(".css"))
        .map((f) => `ui/src/styles/${f}`),
    ];
    const css = cssPaths.map((p) => readFileSync(join(root, p), "utf8")).join("\n");
    const rootRule = /:root\s*\{[^}]*--on-scrim:\s*#f7f7f7[^}]*\}/s.exec(css)?.[0] ?? "";
    const hintRule = /\.node-canvas__hint\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";
    const loadingRule = /\.node-canvas__loading\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";

    assert.match(rootRule, /--on-scrim:\s*#f7f7f7/);
    // The light palette was reintroduced deliberately (devlog 260821b). Scrim
    // text must stay readable in BOTH themes: the light override block must
    // redefine --on-scrim so scrim chips never go dark-on-dark.
    const lightRule = /:root\[data-theme="light"\]\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";
    assert.match(lightRule, /--on-scrim:\s*#ffffff/);
    // The light palette keeps the chip scrim dark, so white text stays readable on it.
    assert.match(lightRule, /--chip-scrim:\s*rgba\(20,\s*20,\s*20,/);
    assert.match(hintRule, /color:\s*var\(--on-scrim\)/);
    assert.match(hintRule, /background:\s*var\(--chip-scrim\)/);
    assert.match(loadingRule, /color:\s*var\(--on-scrim\)/);
  });

  it("makes node connection handles easier to target", () => {
    const canvas = readSource("ui/src/components/NodeCanvas.tsx");
    const component = readSource("ui/src/components/ImageNode.tsx");
    const css = readSource("ui/src/index.css");
    const handleRule = /\.image-node__handle\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";
    const hitRule = /\.image-node__handle::before\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";
    const hoverRule = /\.image-node:hover \.image-node__handle,[^{]+\{[^}]*\}/s.exec(css)?.[0] ?? "";

    assert.match(component, /type="source"/);
    assert.match(component, /type="target"/);
    assert.match(component, /id=\{`source-\$\{handleId\}`\}/);
    assert.match(component, /id=\{`target-\$\{handleId\}`\}/);
    assert.match(canvas, /ConnectionMode/);
    assert.match(canvas, /connectionMode=\{ConnectionMode\.Loose\}/);
    assert.match(canvas, /connectionRadius=\{32\}/);
    assert.match(handleRule, /transition:/);
    assert.match(hitRule, /inset:\s*-9px/);
    assert.match(hoverRule, /width:\s*14px !important/);
    assert.match(hoverRule, /height:\s*14px !important/);
    assert.match(hoverRule, /box-shadow:/);
  });

  it("keeps node canvas dot grid visible for empty and zoomed-out graphs", () => {
    const canvas = readSource("ui/src/components/NodeCanvas.tsx");
    const css = readSource("ui/src/index.css");
    const canvasRule = /\.node-canvas\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";
    const emptyRule = /\.node-canvas--empty\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";

    assert.match(canvas, /BackgroundVariant/);
    assert.match(canvas, /node-canvas--empty/);
    assert.match(canvas, /variant=\{BackgroundVariant\.Dots\}/);
    assert.match(canvas, /size=\{1\.6\}/);
    assert.match(canvas, /color="var\(--node-canvas-grid\)"/);
    assert.match(canvasRule, /--node-canvas-grid:/);
    assert.match(emptyRule, /radial-gradient\(circle,\s*var\(--node-canvas-grid\)\s*1px/);
    assert.match(emptyRule, /\/\s*24px 24px/);
  });

  it("renders one visible connection dot per node side", () => {
    const css = readSource("ui/src/index.css");
    const sourceRule = /\.image-node__handle--source\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";
    const targetRule = /\.image-node__handle--target\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";
    const topRule = /\.image-node__handle--top\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";
    const rightRule = /\.image-node__handle--right\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";
    const bottomRule = /\.image-node__handle--bottom\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";
    const leftRule = /\.image-node__handle--left\s*\{[^}]*\}/s.exec(css)?.[0] ?? "";

    assert.match(sourceRule, /z-index:\s*2/);
    assert.match(targetRule, /opacity:\s*0/);
    assert.match(targetRule, /pointer-events:\s*none/);
    assert.match(topRule, /left:\s*50% !important/);
    assert.match(rightRule, /top:\s*50% !important/);
    assert.match(bottomRule, /left:\s*50% !important/);
    assert.match(leftRule, /top:\s*50% !important/);
    assert.doesNotMatch(css, /calc\(50% [+-] 12px\)/);
  });

  it("preserves directional node connection handles through connect and session save", () => {
    const controller = readSource("ui/src/components/node-canvas/useNodeConnectionController.ts");
    const store = readSource("ui/src/store/storeGraphSave.ts");

    assert.match(controller, /connectNodes\(connection\.source,\s*connection\.target,\s*connection\.sourceHandle,\s*connection\.targetHandle\)/);
    assert.match(controller, /state\.isValid \|\| state\.toNode \|\| state\.toHandle/);
    assert.match(store, /sourceHandle:\s*e\.sourceHandle \?\? null/);
    assert.match(store, /targetHandle:\s*e\.targetHandle \?\? null/);
    assert.match(store, /sourceHandle:\s*typeof data\.sourceHandle === "string" \? data\.sourceHandle : null/);
    assert.match(store, /targetHandle:\s*typeof data\.targetHandle === "string" \? data\.targetHandle : null/);
  });

  it("uses one graph edge serializer for normal and refresh saves", () => {
    const store = readSource("ui/src/store/useAppStore.ts");

    assert.match(store, /SessionGraphEdge/);
    assert.match(store, /function serializeGraphEdgesForSave\(graphEdges: GraphEdge\[\]\): SessionGraphEdge\[\]/);
    assert.match(store, /const edges = serializeGraphEdgesForSave\(graphEdges\)/);
    assert.match(store, /const edges = serializeGraphEdgesForSave\(s\.graphEdges\)/);
    assert.doesNotMatch(store, /data:\s*\{\s*\}\s*\}\)\)/);
  });

  it("flushes node completion saves without waiting for debounce", () => {
    const store = readSource("ui/src/store/useAppStore.ts");

    assert.match(store, /"node-complete"/);
    assert.match(store, /void get\(\)\.flushGraphSave\("node-complete"\)/);
    const nodeRun = readSource("ui/src/store/storeNodeGenImpl.ts");
    assert.match(nodeRun, /void get\(\)\.flushGraphSave\("node-complete"\)/);
    return import("../ui/src/lib/nodeExecutionSnapshot.ts").then(({ completedNodeData }) => {
      const snapshot: any = { request: { provider: "openai", model: "m", size: "1024x1024", prompt: "p" }, referenceDigests: [], mpw: [] };
      const done = completedNodeData({ status: "generating", prompt: "p" } as any, { nodeId: "srv1", url: "/generated/srv1.png" }, snapshot);
      assert.equal(done.serverNodeId, "srv1");
      assert.equal(done.imageUrl, "/generated/srv1.png");
      assert.equal(done.status, "ready");
    });
  });

  it("uses handle-aware edge ids for node connections", () => {
    const store = readSource("ui/src/store/useAppStore.ts");

    assert.match(store, /function newGraphEdgeId\(/);
    assert.match(store, /sourceHandle\?: string \| null/);
    assert.match(store, /targetHandle\?: string \| null/);
    assert.match(store, /const sourceAnchor = sourceHandle \?\? "auto"/);
    assert.match(store, /const targetAnchor = targetHandle \?\? "auto"/);
    assert.match(store, /return `\$\{sourceClientId\}:\$\{sourceAnchor\}->\$\{targetClientId\}:\$\{targetAnchor\}`/);
    // A connection stores the handles it was normalized to (an image edge lands on its slot, U7).
    assert.match(store, /id:\s*newGraphEdgeId\(sourceClientId,\s*targetClientId,\s*connection\.sourceHandle,\s*connection\.targetHandle\)/);
  });

  it("uses the same edge id helper for programmatic child edges", () => {
    const store = readSource("ui/src/store/useAppStore.ts");

    assert.match(store, /const DEFAULT_CHILD_SOURCE_HANDLE = "source-right"/);
    // A child, sibling or branch node is a fresh image node: its image goes on the first slot.
    assert.match(store, /const DEFAULT_CHILD_TARGET_HANDLE = imgHandleOf\(ORIGINAL_SLOT\)/);
    assert.match(store, /function addChildNodeImpl[\s\S]*?newGraphEdgeId\(parentClientId,\s*clientId,\s*DEFAULT_CHILD_SOURCE_HANDLE,\s*DEFAULT_CHILD_TARGET_HANDLE\)/);
    assert.match(store, /function addSiblingNodeImpl[\s\S]*?newGraphEdgeId\(parentClientId,\s*clientId,\s*DEFAULT_CHILD_SOURCE_HANDLE,\s*DEFAULT_CHILD_TARGET_HANDLE\)/);
    assert.match(store, /sourceHandle:\s*DEFAULT_CHILD_SOURCE_HANDLE/);
    assert.match(store, /targetHandle:\s*DEFAULT_CHILD_TARGET_HANDLE/);
  });

  it("preserves the dragged source handle when creating a child node from a connector", () => {
    const controller = readSource("ui/src/components/node-canvas/useNodeConnectionController.ts");
    const insertion = readSource("ui/src/lib/nodeStudioGraph.ts");
    const store = readSource("ui/src/store/storeGraphNodeImpl.ts");

    // Drag-end resolves the dragged handle into the palette's source port;
    // the inserted child edge inherits that exact handle and takes `img1`.
    assert.match(controller, /resolveNodePort\(node, state\.fromHandle\?\.id, "output"\)/);
    assert.match(insertion, /sourceHandle: input\.sourcePort\.handleId/);
    assert.match(insertion, /`\$\{input\.sourcePort\.nodeId\}:\$\{input\.sourcePort\.handleId\}->\$\{id\}:\$\{targetHandle\}`/);
    assert.match(store, /function normalizeNodeHandleId\(/);
    assert.match(store, /function addChildNodeAtImpl[\s\S]*?sourceHandle/);
    assert.match(store, /const normalizedSourceHandle =[\s\S]*?normalizeNodeHandleId\(sourceHandle,\s*"source"\) \?\? DEFAULT_CHILD_SOURCE_HANDLE/);
    assert.match(store, /const targetHandle = DEFAULT_CHILD_TARGET_HANDLE/);
    assert.match(store, /id:\s*newGraphEdgeId\(parentClientId,\s*clientId,\s*normalizedSourceHandle,\s*targetHandle\)/);
    assert.match(store, /sourceHandle:\s*normalizedSourceHandle/);
    assert.match(store, /targetHandle,/);
  });
});
