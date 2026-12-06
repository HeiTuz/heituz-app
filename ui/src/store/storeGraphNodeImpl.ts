import { isValidFlowConnection, normalizeFlowConnection } from "../lib/nodeConnectionValidation";
import { DEFAULT_INPUT_COUNT, ORIGINAL_SLOT, shownInputCount } from "../../../shared/workflow/imageInputSlots";
import { imgHandleOf, imgSlotOf } from "../../../shared/workflow/edgePorts";
import { isStylingNodeData } from "../../../shared/workflow/styling";
import { cancelInflight } from "../lib/api";
import { newClientNodeId, type ClientNodeId } from "../lib/graph";
import { nodeMaxImageInputs } from "../lib/imageInputSlots";
import {
  deriveParentServerNodeIds,
  wouldCreateCycle,
} from "../lib/nodeGraph";
import { newNodeWorkflowDraft } from "../lib/imageOptionSupport";
import { subscriptionNodeData } from '../lib/subscriptionNodeData';
import { getNextChildPosition, getNextRootPosition } from "../lib/nodeLayout";
import { clearNodeRefs as clearStoredNodeRefs, saveNodeRefs } from "../lib/nodeRefStorage";
import { isVideoUrl, extractLastFrame } from "../lib/videoMedia";
import { t } from "../i18n";
import { compressReferenceSource } from "./storeHelpers";
import type { GraphNode, GraphEdge, StoreSet, StoreGet } from "./storeTypes";

export { addRootNodeImpl, createRootNodeFromHistoryItemImpl } from "./storeGraphNodeFocus";

/** A node made here follows the panel, except on the Grok account lane, where it takes the lane's own model, size and quality. */
function newNodeDraft(get: StoreGet): Partial<NonNullable<GraphNode["data"]>> {
  const workflowDraft = newNodeWorkflowDraft(get());
  return get().provider === 'grok' ? subscriptionNodeData(get()) : workflowDraft ? { workflowDraft } : {};
}

const DEFAULT_CHILD_SOURCE_HANDLE = "source-right";
/** A child, sibling or branch node is always a fresh image node, whose images go on numbered slots (U7): the first one. */
const DEFAULT_CHILD_TARGET_HANDLE = imgHandleOf(ORIGINAL_SLOT);

function newGraphEdgeId(
  sourceClientId: ClientNodeId,
  targetClientId: ClientNodeId,
  sourceHandle?: string | null,
  targetHandle?: string | null,
): string {
  const sourceAnchor = sourceHandle ?? "auto";
  const targetAnchor = targetHandle ?? "auto";
  return `${sourceClientId}:${sourceAnchor}->${targetClientId}:${targetAnchor}`;
}

function normalizeNodeHandleId(
  handleId: string | null | undefined,
  type: "source" | "target",
): string | null {
  if (!handleId) return null;
  return handleId.startsWith(`${type}-`) ? handleId : null;
}

export function addChildNodeImpl(
  parentClientId: ClientNodeId,
  set: StoreSet,
  get: StoreGet,
): ClientNodeId {
  const parent = get().graphNodes.find((n) => n.id === parentClientId);
  if (!parent) return parentClientId;
  get().recordGraphHistory("add-child");
  const clientId = newClientNodeId();
  const node: GraphNode = {
    id: clientId,
    type: "imageNode",
    position: getNextChildPosition(parent, get().graphNodes, get().graphEdges),
    data: {
      clientId,
      serverNodeId: null,
      parentServerNodeId: parent.data.serverNodeId,
      ...(parent.data.creditFixture?{creditFixture:structuredClone(parent.data.creditFixture),provider:parent.data.provider,model:parent.data.model,size:parent.data.size}:{}),
      prompt: isVideoUrl(parent.data.imageUrl) ? (parent.data.prompt || "") : "",
      imageUrl: null,
      status: "empty",
      pendingRequestId: null,
      pendingPhase: null,
      ...newNodeDraft(get),
    },
  };
  const edge: GraphEdge = {
    id: newGraphEdgeId(parentClientId, clientId, DEFAULT_CHILD_SOURCE_HANDLE, DEFAULT_CHILD_TARGET_HANDLE),
    source: parentClientId,
    target: clientId,
    sourceHandle: DEFAULT_CHILD_SOURCE_HANDLE,
    targetHandle: DEFAULT_CHILD_TARGET_HANDLE,
  };
  set({
    graphNodes: [...get().graphNodes, node],
    graphEdges: [...get().graphEdges, edge],
  });
  get().scheduleGraphSave();

  if (parent.data.imageUrl && isVideoUrl(parent.data.imageUrl)) {
    const videoSrc = parent.data.imageUrl;
    if (parent.data.video && parent.data.video.topic) {
      get().setVideoTopic(parent.data.video.topic);
    }
    void (async () => {
      try {
        const frameDataUrl = await extractLastFrame(videoSrc);
        set({
          graphNodes: get().graphNodes.map((n) =>
            n.id === clientId
              ? { ...n, data: { ...n.data, referenceImages: [frameDataUrl] } }
              : n,
          ),
        });
        get().scheduleGraphSave();
      } catch { /* non-fatal */ }
    })();
  }

  return clientId;
}

export function addSiblingNodeImpl(
  sourceClientId: ClientNodeId,
  set: StoreSet,
  get: StoreGet,
): ClientNodeId {
  const source = get().graphNodes.find((n) => n.id === sourceClientId);
  if (!source) return sourceClientId;
  get().recordGraphHistory("add-sibling");

  const incomingEdge = get().graphEdges.find((e) => e.target === sourceClientId);
  if (!incomingEdge) {
    const clientId = newClientNodeId();
    const node: GraphNode = {
      id: clientId,
      type: "imageNode",
      position: getNextRootPosition(get().graphNodes),
      data: {
        clientId,
        serverNodeId: null,
        parentServerNodeId: null,
        prompt: source.data.prompt,
        ...(source.data.creditFixture?{creditFixture:structuredClone(source.data.creditFixture),provider:source.data.provider,model:source.data.model,size:source.data.size}:{}),
        imageUrl: null,
        status: "empty",
        pendingRequestId: null,
        pendingPhase: null,
        ...newNodeDraft(get),
      },
    };
    set({ graphNodes: [...get().graphNodes, node] });
    get().scheduleGraphSave();
    return clientId;
  }

  const parentClientId = incomingEdge.source;
  const parent = get().graphNodes.find((n) => n.id === parentClientId);
  if (!parent) return sourceClientId;

  const clientId = newClientNodeId();
  const node: GraphNode = {
    id: clientId,
    type: "imageNode",
    position: getNextChildPosition(parent, get().graphNodes, get().graphEdges),
    data: {
      clientId,
      serverNodeId: null,
      parentServerNodeId: source.data.parentServerNodeId,
      prompt: source.data.prompt,
        ...(source.data.creditFixture?{creditFixture:structuredClone(source.data.creditFixture),provider:source.data.provider,model:source.data.model,size:source.data.size}:{}),
      imageUrl: null,
      status: "empty",
      pendingRequestId: null,
      pendingPhase: null,
      ...newNodeDraft(get),
    },
  };
  const edge: GraphEdge = {
    id: newGraphEdgeId(parentClientId, clientId, DEFAULT_CHILD_SOURCE_HANDLE, DEFAULT_CHILD_TARGET_HANDLE),
    source: parentClientId,
    target: clientId,
    sourceHandle: DEFAULT_CHILD_SOURCE_HANDLE,
    targetHandle: DEFAULT_CHILD_TARGET_HANDLE,
  };
  set({
    graphNodes: [...get().graphNodes, node],
    graphEdges: [...get().graphEdges, edge],
  });
  get().scheduleGraphSave();
  return clientId;
}

export function addChildNodeAtImpl(
  parentClientId: ClientNodeId,
  position: { x: number; y: number },
  sourceHandle: string | undefined | null,
  set: StoreSet,
  get: StoreGet,
): ClientNodeId {
  const parent = get().graphNodes.find((n) => n.id === parentClientId);
  if (!parent) return parentClientId;
  get().recordGraphHistory("add-child-at");
  const clientId = newClientNodeId();
  const normalizedSourceHandle =
    normalizeNodeHandleId(sourceHandle, "source") ?? DEFAULT_CHILD_SOURCE_HANDLE;
  // The new node takes the image on its first slot whatever side it was dropped from: the slots are the node's input
  // places now, not the position of the dot the drag started at (U7).
  const targetHandle = DEFAULT_CHILD_TARGET_HANDLE;
  const node: GraphNode = {
    id: clientId,
    type: "imageNode",
    position,
    data: {
      clientId,
      serverNodeId: null,
      parentServerNodeId: parent.data.serverNodeId,
      ...(parent.data.creditFixture?{creditFixture:structuredClone(parent.data.creditFixture),provider:parent.data.provider,model:parent.data.model,size:parent.data.size}:{}),
      prompt: "",
      imageUrl: null,
      status: "empty",
      pendingRequestId: null,
      pendingPhase: null,
      ...newNodeDraft(get),
    },
  };
  const edge: GraphEdge = {
    id: newGraphEdgeId(parentClientId, clientId, normalizedSourceHandle, targetHandle),
    source: parentClientId,
    target: clientId,
    sourceHandle: normalizedSourceHandle,
    targetHandle,
  };
  set({
    graphNodes: [...get().graphNodes, node],
    graphEdges: [...get().graphEdges, edge],
  });
  get().scheduleGraphSave();
  return clientId;
}

export function duplicateBranchRootImpl(
  sourceClientId: ClientNodeId,
  set: StoreSet,
  get: StoreGet,
): ClientNodeId {
  const source = get().graphNodes.find((n) => n.id === sourceClientId);
  if (!source) return sourceClientId;
  const sessionId = get().activeSessionId;
  get().recordGraphHistory("duplicate-branch");
  const clientId = newClientNodeId();
  const node: GraphNode = {
    id: clientId,
    type: "imageNode",
    position: { x: source.position.x + 420, y: source.position.y + 40 },
    data: {
      clientId,
      serverNodeId: null,
      parentServerNodeId: null,
      prompt: source.data.prompt,
        ...(source.data.creditFixture?{creditFixture:structuredClone(source.data.creditFixture),provider:source.data.provider,model:source.data.model,size:source.data.size}:{}),
      imageUrl: null,
      status: "empty",
      pendingRequestId: null,
      pendingPhase: null,
      ...newNodeDraft(get),
    },
  };
  set({ graphNodes: [...get().graphNodes, node] });
  get().scheduleGraphSave();
  if (source.data.imageUrl) {
    const sourceUrl = source.data.imageUrl;
    void (async () => {
      try {
        const dataUrl = await compressReferenceSource(sourceUrl, "node-reference.png");
        if (get().activeSessionId !== sessionId || !get().graphNodes.some((n) => n.id === clientId)) return;
        saveNodeRefs(sessionId, clientId, [dataUrl]);
        set({
          graphNodes: get().graphNodes.map((n) =>
            n.id === clientId
              ? { ...n, data: { ...n.data, referenceImages: [dataUrl] } }
              : n,
          ),
        });
        get().scheduleGraphSave();
      } catch { /* non-fatal */ }
    })();
  }
  return clientId;
}
export function updateNodePromptImpl(
  clientId: ClientNodeId,
  prompt: string,
  set: StoreSet,
  get: StoreGet,
): void {
  // A styling node's prompt is composed from its options and photos; no text box, inspector or prompt library writes it by hand.
  if (isStylingNodeData(get().graphNodes.find((n) => n.id === clientId)?.data ?? {})) return;
  set({
    graphNodes: get().graphNodes.map((n) =>
      n.id === clientId ? { ...n, data: { ...n.data, prompt } } : n,
    ),
  });
  get().scheduleGraphSave();
}
export function deleteNodeImpl(
  clientId: ClientNodeId,
  set: StoreSet,
  get: StoreGet,
): void {
  const doomed = get().graphNodes.find((n) => n.id === clientId);
  if (!doomed) return;
  get().recordGraphHistory("delete-node");
  const reqId = doomed?.data?.pendingRequestId;
  if (reqId) void cancelInflight(reqId);
  clearStoredNodeRefs(get().activeSessionId, clientId);
  const graphNodes = get().graphNodes.filter((n) => n.id !== clientId);
  const graphEdges = get().graphEdges.filter((e) => e.source !== clientId && e.target !== clientId);
  set({
    graphNodes: deriveParentServerNodeIds(graphNodes, graphEdges),
    graphEdges,
  });
  get().scheduleGraphSave();
}

export function deleteNodesImpl(
  clientIds: ClientNodeId[],
  set: StoreSet,
  get: StoreGet,
): void {
  const idSet = new Set(clientIds);
  if (idSet.size === 0) return;
  get().recordGraphHistory("delete-nodes");
  for (const clientId of idSet) clearStoredNodeRefs(get().activeSessionId, clientId);
  for (const n of get().graphNodes) {
    if (idSet.has(n.id) && n.data?.pendingRequestId) {
      void cancelInflight(n.data.pendingRequestId);
    }
  }
  const graphNodes = get().graphNodes.filter((n) => !idSet.has(n.id));
  const graphEdges = get().graphEdges.filter((e) => !idSet.has(e.source) && !idSet.has(e.target));
  set({
    graphNodes: deriveParentServerNodeIds(graphNodes, graphEdges),
    graphEdges,
  });
  get().scheduleGraphSave();
}

export function disconnectEdgesImpl(
  edgeIds: string[],
  set: StoreSet,
  get: StoreGet,
): void {
  const edgeIdSet = new Set(edgeIds);
  if (edgeIdSet.size === 0) return;
  const removedEdges = get().graphEdges.filter((edge) => edgeIdSet.has(edge.id));
  if (removedEdges.length === 0) return;
  get().recordGraphHistory("disconnect-edges");
  const nextEdges = get().graphEdges.filter((edge) => !edgeIdSet.has(edge.id));
  const removedTargets = new Set(removedEdges.map((edge) => edge.target));
  const nextNodes = get().graphNodes.map((node) => {
    if (!removedTargets.has(node.id)) return node;
    const remainingIncoming = nextEdges.find((edge) => edge.target === node.id);
    const remainingParent = remainingIncoming
      ? get().graphNodes.find((candidate) => candidate.id === remainingIncoming.source)
      : null;
    return {
      ...node,
      data: {
        ...node.data,
        parentServerNodeId: remainingParent?.data.serverNodeId ?? null,
      },
    };
  });
  set({ graphNodes: deriveParentServerNodeIds(nextNodes, nextEdges), graphEdges: nextEdges });
  get().scheduleGraphSave();
  void get().flushGraphSave("edge-disconnect");
  get().showToast(t("edge.disconnected"));
}

/** How many image input slots a node's model takes, read from the graph being edited. */
function maxImageInputsOf(get: StoreGet): (targetId: string) => number {
  return (targetId) => {
    const node = get().graphNodes.find((entry) => entry.id === targetId);
    return node ? nodeMaxImageInputs(get(), node.data) : DEFAULT_INPUT_COUNT;
  };
}

/** A connection that may be added, with the target handle its node's slots put it on. Null when the slot is taken. */
function slotConnection(
  input: { source: ClientNodeId; target: ClientNodeId; sourceHandle: string | null | undefined; targetHandle: string | null | undefined },
  nodes: GraphNode[],
  edges: GraphEdge[],
  maxInputsOf: (targetId: string) => number,
): { connection: GraphEdge | { sourceHandle?: string | null; targetHandle?: string | null }; slot: number; target: GraphNode | undefined } | null {
  // An image node takes its images in numbered slots: a connection that still names an old handle moves onto the first
  // free slot, and a node whose slot the connection already names refuses the drop.
  const connection = normalizeFlowConnection(input, nodes, edges, maxInputsOf);
  const target = nodes.find((n) => n.id === input.target);
  const slot = target?.type === "imageNode" ? imgSlotOf(connection.targetHandle) : null;
  if (slot !== null && edges.some((edge) => edge.target === input.target && imgSlotOf(edge.targetHandle) === slot)) return null;
  return { connection, slot: slot ?? 0, target };
}

export function connectNodesImpl(
  sourceClientId: ClientNodeId,
  targetClientId: ClientNodeId,
  sourceHandle: string | null | undefined,
  targetHandle: string | null | undefined,
  set: StoreSet,
  get: StoreGet,
): void {
  if (sourceClientId === targetClientId) return;
  const maxInputsOf = maxImageInputsOf(get);
  if ((sourceHandle === "prompt-out" || targetHandle === "prompt-in") && !isValidFlowConnection({ source: sourceClientId, target: targetClientId, sourceHandle, targetHandle }, get().graphNodes, get().graphEdges, maxInputsOf)) return;
  const nodes = get().graphNodes;
  const edges = get().graphEdges;
  const resolved = slotConnection({ source: sourceClientId, target: targetClientId, sourceHandle, targetHandle }, nodes, edges, maxInputsOf);
  if (!resolved) {
    get().showToast(t("nodeStudio.compatibility.cardinality"), true);
    return;
  }
  const { connection, slot, target } = resolved;
  if (edges.some((e) => e.source === sourceClientId && e.target === targetClientId)) return;
  if (wouldCreateCycle(edges, sourceClientId, targetClientId)) {
    get().showToast(t("edge.cycleBlocked"), true);
    return;
  }
  const source = nodes.find((n) => n.id === sourceClientId);
  if (!source) return;
  get().recordGraphHistory("connect-nodes");
  const graphEdges = [
    ...edges,
    {
      id: newGraphEdgeId(sourceClientId, targetClientId, connection.sourceHandle, connection.targetHandle),
      source: sourceClientId,
      target: targetClientId,
      sourceHandle: connection.sourceHandle,
      targetHandle: connection.targetHandle,
    },
  ];
  // A slot beyond the ones the node draws grows the drawn count with the edge, in the same update.
  const shown = target ? shownInputCount(target.data.inputCount, edges, targetClientId, maxInputsOf(targetClientId)) : 0;
  const graphNodes = target && slot > shown
    ? nodes.map((node) => node.id === targetClientId ? { ...node, data: { ...node.data, inputCount: slot } } : node)
    : nodes;
  set({
    graphNodes: deriveParentServerNodeIds(graphNodes, graphEdges),
    graphEdges,
  });
  get().scheduleGraphSave();
}
