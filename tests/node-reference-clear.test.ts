import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

const entry = `
    import React from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { ElementReferenceNode } from "./ui/src/components/node-canvas/ElementReferenceNode.tsx";
    import { NodeReferenceLoader } from "./ui/src/components/node-canvas/NodeReferenceLoader.tsx";
    import { useAppStore } from "./ui/src/store/useAppStore";
    export function clear(data, running = false) {
      const state = useAppStore.getState(), history = [];
      let click, disabled, saves = 0;
      Object.assign(state, {
        activeSessionId: "session", nodeRunPlan: null, nodeBatchRunning: running,
        graphNodes: [{ id: "reference", type: "elementReferenceNode", position: { x: 12, y: 34 }, data },
          { id: "other", data: { prompt: "keep" } }],
        graphEdges: [{ id: "edge", source: "reference", target: "other" }],
        recordGraphHistory(label) { history.push({ label, data: { ...state.graphNodes[0].data } }); },
        setGraphNodes(nodes) { state.graphNodes = nodes; saves++; },
      });
      function Probe() {
        const element = ElementReferenceNode.type({ id: "reference", data, selected: true });
        const loader = React.Children.toArray(element.props.children).find(child => child.type === NodeReferenceLoader);
        const tree = loader.type(loader.props);
        const actions = React.Children.toArray(tree.props.children)[2];
        const button = React.Children.toArray(actions.props.children)[2];
        click = button.props.onClick; disabled = button.props.disabled;
        return tree;
      }
      renderToStaticMarkup(<Probe />);
      if (!disabled) click();
      return { disabled, nodes: state.graphNodes, edges: state.graphEdges, history, saves };
    }
  `;

test("reference clear keeps the node and graph while removing local and library bindings", async () => {
  const ui = await loadUiModule<{
    clear(data: Record<string, unknown>, running?: boolean): {
      disabled: boolean; nodes: Array<{ id: string; data: Record<string, unknown> }>;
      edges: unknown[]; history: Array<{ label: string; data: Record<string, unknown> }>; saves: number;
    };
  }>(entry, [{ name: "styles", setup(build) {
    build.onLoad({ filter: /\.css$/ }, () => ({ loader: "js", contents: "" }));
  } }]);
  for (const source of [{ referencePaths: ["local.png"] }, { elementId: "asset", resolvedRevision: "v1" }]) {
    const data = { ...source, nodeType: "element-reference", elementName: "Portrait", thumbnailUrl: "/generated/a.png",
      refCount: 1, notesPreview: "notes", missing: false, characterSheetReference: "face", compact: true };
    const result = ui.clear(data);
    assert.equal(result.disabled, false);
    assert.deepEqual(result.nodes.map(node => node.id), ["reference", "other"]);
    assert.deepEqual(result.edges, [{ id: "edge", source: "reference", target: "other" }]);
    assert.deepEqual(result.nodes[0].data, { nodeType: "element-reference", elementId: null, elementName: undefined,
      thumbnailUrl: null, refCount: 0, notesPreview: "", missing: false, characterSheetReference: "face", compact: true });
    assert.deepEqual(result.history, [{ label: "reference-clear", data }]);
    assert.equal(result.saves, 1);
  }
  for (const [data, running] of [[{ elementId: null, refCount: 0 }, false], [{ elementId: "asset", refCount: 1 }, true]] as const) {
    const result = ui.clear(data, running);
    assert.equal(result.disabled, true);
    assert.deepEqual(result.history, []);
    assert.equal(result.saves, 0);
  }
});
