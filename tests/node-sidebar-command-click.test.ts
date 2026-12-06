import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { GraphNode } from "../ui/src/store/useAppStore.ts";

// nodeStudioGraph imports the app store (for commitGraphSnapshot), whose import
// chain touches import.meta.env; a stand-in store keeps this a pure-lib test.
mock.module("../ui/src/store/useAppStore.ts", {
  namedExports: {
    useAppStore: { getState: () => ({ recordGraphHistory() {}, scheduleGraphSave() {} }) },
  },
});

const { buildPaletteInsertion, sidebarCommandInsertion } = await import("../ui/src/lib/nodeStudioGraph.ts");

const read = (path: string) => readFileSync(path, "utf8");

const textNode: GraphNode = {
  id: "n_text", type: "textNode", position: { x: 0, y: 0 },
  data: { clientId: "n_text", serverNodeId: null, parentServerNodeId: null, prompt: "", imageUrl: null, status: "empty", pendingRequestId: null },
};

function insertedNode(commandType: string) {
  const out = buildPaletteInsertion({ graph: { nodes: [textNode], edges: [] }, position: { x: 100, y: 200 }, commandType });
  return out.nodes[out.nodes.length - 1];
}

describe("sidebarCommandInsertion — pure branch decision", () => {
  it("routes image-generate to the root path (toolbar-style root image node)", () => {
    assert.equal(sidebarCommandInsertion("image-generate"), "root");
  });

  it("routes every other command to the palette path", () => {
    assert.equal(sidebarCommandInsertion("image-save"), "palette");
    assert.equal(sidebarCommandInsertion("image-load"), "palette");
    assert.equal(sidebarCommandInsertion("text-input"), "palette");
    assert.equal(sidebarCommandInsertion("mpw"), "palette");
    assert.equal(sidebarCommandInsertion("auth-claude"), "palette");
    assert.equal(sidebarCommandInsertion("auth-codex"), "palette");
    assert.equal(sidebarCommandInsertion("auth-grok"), "palette");
  });
});

describe("buildPaletteInsertion — command-kind-specific node selection", () => {
  it("image-save builds an imageSaveNode with nodeType image-save", () => {
    const node = insertedNode("image-save");
    assert.equal(node.type, "imageSaveNode");
    assert.equal(node.data.nodeType, "image-save");
  });

  it("image-load builds an elementReferenceNode with nodeType element-reference", () => {
    const node = insertedNode("image-load");
    assert.equal(node.type, "elementReferenceNode");
    assert.equal(node.data.nodeType, "element-reference");
  });

  it("image-generate is decided by the branch function, not the palette builder", () => {
    assert.equal(sidebarCommandInsertion("image-generate"), "root");
  });

  it("text-input and MPW commands build prompt nodes", () => {
    const text = insertedNode("text-input");
    assert.equal(text.type, "textNode");
    assert.equal(text.data.nodeType, "text-input");

    const mpw = insertedNode("mpw");
    assert.equal(mpw.type, "mpwNode");
    assert.equal(mpw.data.nodeType, "mpw");

    // The per-account model commands were folded into MPW (the engine is chosen inside the node): no auth-* command builds a node now.
    for (const engine of ["codex", "claude", "grok"] as const) assert.notEqual(insertedNode(`auth-${engine}`).type, "mpwNode");
  });

  it("attaches no edge when no source port is given (unconnected append)", () => {
    const out = buildPaletteInsertion({ graph: { nodes: [textNode], edges: [] }, position: { x: 100, y: 200 }, commandType: "image-save" });
    assert.equal(out.edges.length, 0);
    assert.equal(out.nodes.length, 2);
  });
});

describe("sidebar click wiring — source contracts", () => {
  const canvasSource = read("ui/src/components/NodeCanvas.tsx");
  const overlaysSource = read("ui/src/components/node-canvas/NodeStudioOverlays.tsx");
  const contextMenuSource = read("ui/src/components/node-canvas/NodeCanvasContextMenu.tsx");
  const sidebarPanelsSource = read("ui/src/components/node-canvas/NodeStudioSidebarPanels.tsx");

  it("NodeStudioOverlays has no onAddRoot fallback branch", () => {
    assert.doesNotMatch(overlaysSource, /onAddRoot/, "the onAddRoot fallback must be gone");
    assert.doesNotMatch(overlaysSource, /onAddPrompt/, "onAddPrompt must be replaced by onAddCommand");
    assert.match(overlaysSource, /onAddCommand\(type: string\): boolean/);
    assert.match(overlaysSource, /showToast\(t\("nodeStudio\.insertFailed"\), true\)/);
    assert.match(overlaysSource, /if \(!onAddCommand\(type\)\) \{ showToast\(t\("nodeStudio\.insertFailed"\), true\); return false; \}\s*recordRecentCommandType\(type\);/, "a node that did not land says so; one that landed is credited to the recent list");
    assert.doesNotMatch(overlaysSource, /promptCommandData/, "branching must go through the pure helper");
  });

  it("NodeCanvas routes clicks through addCommandNode with a boolean result", () => {
    assert.match(canvasSource, /const addCommandNode = \(commandType: string\)/);
    assert.match(canvasSource, /sidebarCommandInsertion\(commandType\) === "root"/);
    assert.match(canvasSource, /if \(!commitGraphSnapshot\(\{ \.\.\.next, reason: "palette" \}\)\) return false;/);
    assert.match(canvasSource, /onAddCommand=\{addCommandNode\}/);
    assert.doesNotMatch(canvasSource, /onAddPrompt=|onAddRoot=/);
  });

  it("quick-add row and canvas context menu expose the image-save command", () => {
    assert.match(sidebarPanelsSource, /onAddCommand\("image-save"\)/);
    assert.match(sidebarPanelsSource, /t\("node\.saveImages"\)/);
    assert.match(contextMenuSource, /onAddCommand\("image-save"\)/);
    assert.match(contextMenuSource, /t\("node\.saveImages"\)/);
  });
});
