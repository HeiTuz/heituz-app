import { InfoTip } from "./controls/InfoTip";
import { getNextRootPosition } from "../lib/nodeLayout";
import { PromptWorkflowNode } from "./node-canvas/PromptWorkflowNode";
import { buildPaletteInsertion, commitGraphSnapshot, sidebarCommandInsertion } from "../lib/nodeStudioGraph";
import "../styles/workflow-node.css";
import "../styles/node-save-flow.css";
import "../styles/split-node.css";
import "../styles/layers-node.css";
import "../styles/segment-node.css";
import "../styles/pick-node.css";
import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  Controls,
  applyNodeChanges,
  applyEdgeChanges,
  ReactFlowProvider,
  ConnectionMode,
  type NodeChange,
  type EdgeChange,
  type NodeMouseHandler,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useAppStore, type GraphNode, type GraphEdge } from "../store/useAppStore";
import { watchDirtyPreview } from "../store/storeDirtyPreview";
import { ImageNode } from "./ImageNode";
import { NodeBatchBar } from "./NodeBatchBar";
import { useI18n } from "../i18n";
import { NodeMinimap } from "./node-canvas/NodeMinimap";
import { ElementReferenceNode } from "./node-canvas/ElementReferenceNode";
import { NodeCanvasContextMenu } from "./node-canvas/NodeCanvasContextMenu";
import { NodeCanvasEmptyState } from "./node-canvas/NodeCanvasEmptyState";
import { NodeSessionTitle } from "./node-canvas/NodeSessionTitle";
import { NodeStudioOverlays } from "./node-canvas/NodeStudioOverlays";
import { useNodeCanvasPointer } from "./node-canvas/useNodeCanvasPointer";
import { useNodeStudioController } from "./node-canvas/useNodeStudioController";
import { useNodeFocusFollow, useReadableCanvasFit } from "./node-canvas/useReadableCanvasFit";
import { requestNodeFocus, selectOnly, useNodeFocus } from "../store/storeGraphNodeFocus";
import { getImageParentEdges } from "../lib/nodeGraph";
import { ImageSaveNode } from "./node-canvas/ImageSaveNode";
import { TextSaveNode } from "./node-canvas/TextSaveNode";
import { VideoNode } from "./node-canvas/VideoNode";
import { FalVideoNode } from "./node-canvas/FalVideoNode";
import { LayersNode } from "./node-canvas/LayersNode";
import { SegmentNode } from "./node-canvas/SegmentNode";
import { PickNode } from "./node-canvas/PickNode";
import { canvasFitViewOptions } from "../lib/canvasFitPadding";
import { mayDeleteNodes } from "./node-canvas/deleteNodesConfirmed";
import { guardNode } from "./node-canvas/guardNode";
import { RenderBoundary } from "./RenderBoundary";

const SAVE_NODE_Z_INDEX = 1001;

// Every node kind draws behind its own boundary: one node that throws while it is drawn does not take the graph with it. Made once, so the types stay stable.
const GuardedPromptNode = guardNode(PromptWorkflowNode);
const nodeTypes = {
  imageNode: guardNode(ImageNode),
  textNode: GuardedPromptNode,
  mpwNode: GuardedPromptNode,
  elementReferenceNode: guardNode(ElementReferenceNode), imageSaveNode: guardNode(ImageSaveNode), textSaveNode: guardNode(TextSaveNode), videoNode: guardNode(VideoNode),
  falVideoNode: guardNode(FalVideoNode), layersNode: guardNode(LayersNode), segmentNode: guardNode(SegmentNode), pickNode: guardNode(PickNode),
};

function NodeCanvasInner() {
  const { t } = useI18n();
  const nodes = useAppStore((s) => s.graphNodes);
  // The save node is where a batch is read, so it stays above the generators around it, even over a selected one
  // (React Flow lifts a selected node by 1000; this is its own ordering, not a stylesheet layer).
  const flowNodes = useMemo(() => nodes.map((node) => (node.type === "imageSaveNode" ? { ...node, zIndex: SAVE_NODE_Z_INDEX } : node)), [nodes]);
  const edges = useAppStore((s) => s.graphEdges);
  const setGraphNodes = useAppStore((s) => s.setGraphNodes);
  const setGraphEdges = useAppStore((s) => s.setGraphEdges);
  const disconnectEdges = useAppStore((s) => s.disconnectEdges);
  const addRootNode = useAppStore((s) => s.addRootNode);
  const deleteNodes = useAppStore((s) => s.deleteNodes);
  const nodeSelectionMode = useAppStore((s) => s.nodeSelectionMode);
  const selectNodeGraph = useAppStore((s) => s.selectNodeGraph);
  const sessionLoading = useAppStore((s) => s.sessionLoading);

  // Sidebar/palette click: "image-generate" grows the graph like the toolbar, every other command appends its own node kind.
  const addCommandNode = (commandType: string) => {
    if (sidebarCommandInsertion(commandType) === "root") {
      addRootNode();
      return true;
    }
    const next = buildPaletteInsertion({ graph: { nodes, edges }, position: getNextRootPosition(nodes), commandType });
    if (!commitGraphSnapshot({ ...next, reason: "palette" })) return false;
    // The node that was just added is the one the person is looking for: it is chosen and brought into view.
    const added = next.nodes[next.nodes.length - 1];
    if (added && !nodes.some((node) => node.id === added.id)) {
      useAppStore.setState({ graphNodes: selectOnly(useAppStore.getState().graphNodes, added.id) });
      requestNodeFocus(added.id, "added");
    }
    return true;
  };
  const wrapperRef = useRef<HTMLDivElement>(null);
  const studio = useNodeStudioController(wrapperRef);
  const pointer = useNodeCanvasPointer(wrapperRef, studio, sessionLoading);
  useReadableCanvasFit();
  useNodeFocusFollow();
  // The "changed" marks follow the settings a run is made with and the session, not only the saves of the graph.
  useEffect(() => watchDirtyPreview(useAppStore), []);

  const labelledEdges = useMemo(() => {
    const imageEdges = getImageParentEdges(nodes, edges);
    const incomingCount = new Map<string, number>();
    const imageEdgeIds = new Set(imageEdges.map((edge) => edge.id));
    for (const edge of imageEdges) {
      incomingCount.set(edge.target, (incomingCount.get(edge.target) ?? 0) + 1);
    }
    const seenTargets = new Set<string>();
    return edges.map((edge) => {
      if (!imageEdgeIds.has(edge.id)) return edge;
      const isBase = !seenTargets.has(edge.target);
      seenTargets.add(edge.target);
      if ((incomingCount.get(edge.target) ?? 0) < 2) return edge;
      return {
        ...edge,
        label: t(isBase ? "edge.roleBase" : "edge.roleRef"),
        labelBgPadding: [6, 3] as [number, number],
        labelBgStyle: {
          fill: isBase ? "var(--accent)" : "var(--surface-2)",
        },
        labelStyle: { fill: isBase ? "var(--accent-ink)" : "var(--text)", fontSize: "var(--fs-caption)", fontWeight: 600 },
        style: isBase ? edge.style : { ...edge.style, strokeDasharray: "6 4" },
      };
    });
  }, [edges, nodes, t]);

  // Changes apply to the nodes as the store holds them now, not to the render's copy: a node that is resized by a data change
  // (a save node shown large) reports its new size before the next render, and a stale copy would take the data change back.
  const onNodesChange = useCallback(
    (changes: NodeChange[]) =>
      setGraphNodes(applyNodeChanges(changes, useAppStore.getState().graphNodes) as GraphNode[]),
    [setGraphNodes],
  );
  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      const removedEdgeIds = changes
        .filter((change) => change.type === "remove")
        .map((change) => change.id);
      if (removedEdgeIds.length > 0) {
        if (nodeSelectionMode) return;
        disconnectEdges(removedEdgeIds);
        return;
      }
      setGraphEdges(applyEdgeChanges(changes, edges) as GraphEdge[]);
    },
    [disconnectEdges, edges, nodeSelectionMode, setGraphEdges],
  );

  const onNodesDelete = useCallback(
    (deleted: GraphNode[]) => deleteNodes(deleted.map((n) => n.id)),
    [deleteNodes],
  );
  const onNodeClick: NodeMouseHandler<GraphNode> = useCallback(
    (event, node) => {
      if (!nodeSelectionMode) return;
      event.preventDefault();
      selectNodeGraph(node.id, event.metaKey || event.ctrlKey);
    },
    [nodeSelectionMode, selectNodeGraph],
  );

  return (
    <main
      className={`node-canvas${nodes.length === 0 ? " node-canvas--empty" : ""}`}
      aria-label={t("nav.workflow")}
      ref={wrapperRef}
      tabIndex={0}
      onKeyDown={studio.onKeyDown}
      {...pointer.mainProps}
    >
      {sessionLoading && <div className="node-canvas__loading">{t("nodeCanvas.loading")}</div>}
      <ReactFlow
            nodes={flowNodes}
            edges={labelledEdges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={studio.onConnect}
            onConnectEnd={studio.onConnectEnd}
            isValidConnection={studio.isValidConnection}
            onDragOver={studio.onDragOver}
            onDrop={(event) => void studio.onDropElement(event)}
            onBeforeDelete={({ nodes: leaving }) => mayDeleteNodes(leaving.map((node) => node.id))}
            onNodesDelete={onNodesDelete}
            onNodeClick={onNodeClick}
            // A move with an event is the person's own (a drag, the wheel, a pinch); the canvas moving itself has none. The run that ends later does not pull the view away from what they were just doing.
            onMoveStart={(event) => { if (event) useNodeFocus.getState().panStart(); }}
            onMoveEnd={(event) => { if (event) useNodeFocus.getState().panEnd(Date.now()); }}
            nodeTypes={nodeTypes}
            {...pointer.flowProps}
            connectionMode={ConnectionMode.Loose}
            connectionRadius={32}
            selectionOnDrag={nodeSelectionMode}
            multiSelectionKeyCode={nodeSelectionMode ? null : undefined}
            panOnDrag={nodeSelectionMode ? [2] : true}
            fitView
            fitViewOptions={canvasFitViewOptions}
            deleteKeyCode={nodeSelectionMode ? null : ["Delete", "Backspace"]}
            proOptions={{ hideAttribution: true }}
          >
            {nodes.length === 0 ? <div className="node-studio-empty-overlay"><NodeCanvasEmptyState hasRecentGraph={studio.hasRecentGraph} onStartBlank={() => { if (!sessionLoading) addRootNode(); }} onOpenTemplates={studio.openTemplates} onResumeRecent={studio.resumeRecent} /></div> : null}
            {nodes.length > 0 ? <NodeBatchBar /> : null}
            {/* The bars, the sidebar and the dialogs over the canvas: when they cannot be drawn the graph stays and a card in the corner offers the retry. */}
            <RenderBoundary scope="panel" floating>
              <NodeStudioOverlays studio={studio} graphEmpty={nodes.length === 0} disabled={sessionLoading} onAddCommand={addCommandNode} />
            </RenderBoundary>
            <Background
              gap={24}
              size={1.6}
              color="var(--node-canvas-grid)"
              variant={BackgroundVariant.Dots}
            />
            <Controls className="node-canvas__controls" fitViewOptions={canvasFitViewOptions} />
            <NodeSessionTitle />
            <NodeMinimap />
          </ReactFlow>
      <NodeCanvasContextMenu {...pointer.menuProps} />
      {nodes.length > 0 ? (
        <>
          <button
            type="button"
            className="node-canvas__add-root"
            onClick={() => addRootNode()}
            title={t("nodeCanvas.addRootTitle")}
          >
            +
          </button>
          <div className="node-canvas__hint">
            <InfoTip label={t("nodeStudio.name")}>{t("nodeCanvas.hint")}</InfoTip>
          </div>
        </>
      ) : null}
    </main>
  );
}

export function NodeCanvas() {
  return (
    <ReactFlowProvider>
      <NodeCanvasInner />
    </ReactFlowProvider>
  );
}
