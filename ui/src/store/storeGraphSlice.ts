import type { AppState, StoreGet, StoreSet } from "./storeTypes";
import { applySelectedNodeIds } from "../lib/nodeSelection";
import { makeSnapshot, mergeAfterRestore, popRedo, popUndo, pushHistory } from "../lib/nodeHistory";
import { deriveParentServerNodeIds } from "../lib/nodeGraph";
import { pruneNodeRefs, saveNodeRefs } from "../lib/nodeRefStorage";
import { scheduleGraphSaveImpl, flushGraphSaveImpl } from "./storeGraphSave";
import { runNodeBatchImpl } from "./storeNodeGenImpl";
import { generateNodeAnewImpl, reconcileNodeHoldImpl } from "./storeNodeHold";
import { cancelNodeRunPlanImpl, runNodePlanImpl } from "./storeNodeRunPlan";
import { retryFailedBatchCellsImpl } from "./storeBatchRetry";
import { addRootNodeImpl, createRootNodeFromHistoryItemImpl, addChildNodeImpl, addSiblingNodeImpl, addChildNodeAtImpl, duplicateBranchRootImpl, updateNodePromptImpl, deleteNodeImpl, deleteNodesImpl, disconnectEdgesImpl, connectNodesImpl } from "./storeGraphNodeImpl";
import { addNodeReferencesImpl, addNodeReferenceDataUrlImpl, addNodeReferenceFromUrlImpl, removeNodeReferenceImpl, clearNodeReferencesImpl } from "./storeNodeRefImpl";
import { loadSessionsImpl, switchSessionImpl, reconcileGraphPendingImpl, createAndSwitchSessionImpl, renameCurrentSessionImpl, deleteSessionByIdImpl } from "./storeSessionImpl";
import { generateNodeImpl, generateNodeInPlaceImpl, generateNodeVariationImpl, runGenerateNodeImpl } from "./storeGenerateEntryImpl";
import { setGraphNodesImpl, setGraphEdgesImpl, toggleNodeSelectionModeImpl, selectNodeGraphImpl, cancelNodeBatchImpl } from "./storeUIImpl";
import { runNodeVariantEntry } from "./storeNodeVariantEntry";

export const createGraphSlice = (set: StoreSet, get: StoreGet) => ({
  graphNodes: [],
  graphEdges: [],
  graphHistoryPast: [],
  graphHistoryFuture: [],
  recordGraphHistory: (label) => {
    const s = get();
    set({
      graphHistoryPast: pushHistory(s.graphHistoryPast, makeSnapshot(s.graphNodes, s.graphEdges, label)),
      graphHistoryFuture: [],
    });
  },
  undoGraph: () => {
    const s = get();
    const shift = popUndo(
      s.graphHistoryPast,
      makeSnapshot(s.graphNodes, s.graphEdges, "current"),
      s.graphHistoryFuture,
    );
    if (!shift) return false;
    const merged = mergeAfterRestore(shift.restored, s.graphNodes);
    set({
      graphNodes: deriveParentServerNodeIds(merged.nodes, merged.edges),
      graphEdges: merged.edges,
      graphHistoryPast: shift.past,
      graphHistoryFuture: shift.future,
    });
    for (const node of merged.nodes) saveNodeRefs(s.activeSessionId, node.id, node.data.referenceImages ?? []);
    pruneNodeRefs(s.activeSessionId, merged.nodes.map((node) => node.id));
    get().scheduleGraphSave();
    return true;
  },
  redoGraph: () => {
    const s = get();
    const shift = popRedo(
      s.graphHistoryPast,
      makeSnapshot(s.graphNodes, s.graphEdges, "current"),
      s.graphHistoryFuture,
    );
    if (!shift) return false;
    const merged = mergeAfterRestore(shift.restored, s.graphNodes);
    set({
      graphNodes: deriveParentServerNodeIds(merged.nodes, merged.edges),
      graphEdges: merged.edges,
      graphHistoryPast: shift.past,
      graphHistoryFuture: shift.future,
    });
    for (const node of merged.nodes) saveNodeRefs(s.activeSessionId, node.id, node.data.referenceImages ?? []);
    pruneNodeRefs(s.activeSessionId, merged.nodes.map((node) => node.id));
    get().scheduleGraphSave();
    return true;
  },
  setGraphNodes: (graphNodes) => setGraphNodesImpl(graphNodes, set, get),
  setGraphEdges: (graphEdges) => setGraphEdgesImpl(graphEdges, set, get),
  disconnectEdge: (edgeId) => {
    get().disconnectEdges([edgeId]);
  },
  disconnectEdges: (edgeIds) => disconnectEdgesImpl(edgeIds, set, get),
  nodeSelectionMode: false,
  nodeBatchRunning: false,
  nodeBatchStopping: false,
  nodeRunPlan: null,
  toggleNodeSelectionMode: () => toggleNodeSelectionModeImpl(set, get),
  selectAllGraphNodes: () => {
    set({ graphNodes: applySelectedNodeIds(get().graphNodes, get().graphNodes.map((n) => n.id)) });
  },
  selectNodeGraph: (clientId, additive) => selectNodeGraphImpl(clientId, additive, set, get),
  clearNodeSelection: () => {
    set({ graphNodes: applySelectedNodeIds(get().graphNodes, []) });
  },
  cancelNodeBatch: () => cancelNodeBatchImpl(set, get),

  sessions: [],
  activeSessionId: null,
  activeSessionGraphVersion: null,
  loadedSessionGraphId: null,
  sessionLoading: false,

  async loadSessions() { await loadSessionsImpl(set, get); },
  async switchSession(id) {
    await switchSessionImpl(id, (patch) => set((state) => {
      const next = typeof patch === "function" ? patch(state) : patch;
      return next.activeSessionId === id && next.graphNodes
        ? { ...next, loadedSessionGraphId: id }
        : next;
    }), get);
  },
async reconcileGraphPending() { await reconcileGraphPendingImpl(set, get); },
async createAndSwitchSession(title?: string) { await createAndSwitchSessionImpl(title, set, get); },
async renameCurrentSession(title) { await renameCurrentSessionImpl(title, set, get); },
async deleteSessionById(id) { await deleteSessionByIdImpl(id, set, get); },
scheduleGraphSave() {
    scheduleGraphSaveImpl(get, set);
  },

  async flushGraphSave(reason = "manual") {
    await flushGraphSaveImpl(get, set, reason);
  },

  addRootNode: () => addRootNodeImpl(set, get),
createRootNodeFromHistoryItem: (item) => createRootNodeFromHistoryItemImpl(item, set, get),
addChildNode: (parentClientId) => addChildNodeImpl(parentClientId, set, get),

  addSiblingNode: (sourceClientId) => addSiblingNodeImpl(sourceClientId, set, get),

  updateNodePrompt: (clientId, prompt) => updateNodePromptImpl(clientId, prompt, set, get),
addNodeReferences: async (clientId, files) => addNodeReferencesImpl(clientId, files, set, get),
addNodeReferenceDataUrl: (clientId, dataUrl) => addNodeReferenceDataUrlImpl(clientId, dataUrl, set, get),
addNodeReferenceFromUrl: async (clientId, src, filename) => addNodeReferenceFromUrlImpl(clientId, src, filename, set, get),
removeNodeReference: (clientId, index) => removeNodeReferenceImpl(clientId, index, set, get),
clearNodeReferences: (clientId) => clearNodeReferencesImpl(clientId, set, get),
duplicateBranchRoot: (sourceClientId) => duplicateBranchRootImpl(sourceClientId, set, get),

  generateNode: (clientId) => generateNodeImpl(clientId, set, get),

  generateNodeInPlace: (clientId) => generateNodeInPlaceImpl(clientId, set, get),

  generateNodeVariation: (clientId, sizeOverride) => generateNodeVariationImpl(clientId, sizeOverride, set, get),

  runGenerateNode: (clientId, sizeOverride) => runGenerateNodeImpl(clientId, sizeOverride, set, get),

  async runGenerateNodeInPlace(clientId, options = {}) {
    return runNodeVariantEntry(clientId, options, set, get);
  },

  reconcileNodeHold: (clientId) => reconcileNodeHoldImpl(clientId, set, get),

  generateNodeAnew: (clientId) => generateNodeAnewImpl(clientId, get),

  async runNodeBatch(mode, ids) {
    await runNodeBatchImpl(mode, set, get, ids);
  },

  runNodePlan: async (clientId, mode) => { await runNodePlanImpl(clientId, mode, set, get); },
  runNodeScoped: async (ids, mode, reuse, upstreamReuse = reuse) => {
    const [first, ...rest] = ids;
    if (first) await runNodePlanImpl(first, mode, set, get, undefined, {
      targets: rest, reuse, upstreamReuse, forceConfirm: true,
    });
  },

  retryFailedBatchCells: (clientId) => retryFailedBatchCellsImpl(clientId, set, get),

  cancelNodeRunPlan: () => cancelNodeRunPlanImpl(set, get),

  deleteNode: (clientId) => deleteNodeImpl(clientId, set, get),
deleteNodes: (clientIds) => deleteNodesImpl(clientIds, set, get),
addChildNodeAt: (parentClientId, position, sourceHandle) => addChildNodeAtImpl(parentClientId, position, sourceHandle, set, get),

  connectNodes: (sourceClientId, targetClientId, sourceHandle, targetHandle) => connectNodesImpl(sourceClientId, targetClientId, sourceHandle, targetHandle, set, get),
}) satisfies Partial<AppState>;
