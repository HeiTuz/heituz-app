import {recoverCreditGraphNodes} from './storeNodeCreditRecovery';
import {executeNodeCreditFixture} from '../lib/nodeCreditFixture';
import { runMpwSelection, ownsNodeRequest, completedNodeData, type NodeRunSnapshot } from "../lib/nodeExecutionSnapshot";
import { useMpwStore } from "./mpwStore";
import { generatedSourceFilename } from "../lib/generatedSource";
import { promptNodeKind, incomingPromptEdge, isTextSaveNode } from "../lib/workflowPrompt";
import { isVideoNode } from "../lib/videoNodeKind";
import { isDerivedImageNode, isPickNode, isSplitNode } from "../lib/splitNodeKind";
import { buildFixtureRequest, requestFailureMessage } from "./storeNodeFixtureRequest";
import { runSettingsOf, nodeInputsOf } from "./storeRunContext";
import { executionOf, showPromptSteps } from "./storeRunResults";
import type { ClientNodeId } from "../lib/graph";
import { postRunStream } from "../lib/api";
import { holdOfFailure } from "./storeNodeHold";
import { settleRunSubmissions } from "./storeNodeRunPlan";
import { isUnclearSubmitError } from "../lib/runSubmissionGuard";
import {
  deriveParentServerNodeIds,
  getImageParentEdges,
  getIncomingImageEdges,
} from "../lib/nodeGraph";
import { getSelectedNodeIds } from "../lib/nodeSelection";
import {
  getUnselectedDownstreamIds,
  collectDownstream,
  findCycleNodeIds,
  nodeHasImage,
  topologicalSortSelected,
  validateBatchDependencies,
  type NodeBatchMode,
} from "../lib/nodeBatch";
import { handleError } from "../lib/errorHandler";
import { buildNodeErrorInfo } from "../lib/nodeErrorInfo";
import { markCreditsBilled } from "../lib/policyRefusal";
import { billingOfValues } from "./anewBilling";
import { t } from "../i18n";
import {
  type PersistedInFlight,
  isCanceledGenerationError,
} from "./storeHelpers";
import type { AppState } from "./storeTypes";
import { clearFlightAbort, registerFlightAbort } from "./flightAbortRegistry";
import { collectElementInputs } from "../lib/nodeElementInputs";
import { stylingRunBlock } from "../lib/stylingProblems";
type StoreSet = (p: Partial<AppState>) => void; type StoreGet = () => AppState;
const nodeGenerationLocks = new Set<string>();
export async function runGenerateNodeInPlaceImpl(
  clientId: ClientNodeId,
  options: {
    sizeOverride?: string;
    parentServerNodeIdOverride?: string | null;
    suppressToast?: boolean;
    supersedesAttemptId?: string; // the user's explicit "generate anew" over an attempt that may have been billed
  },
  set: StoreSet,
  get: StoreGet,
  saveInflightFn: (list: PersistedInFlight[]) => void,
): Promise<string | null> {
  if (nodeGenerationLocks.has(clientId)) return null;
  nodeGenerationLocks.add(clientId);
  // A submission of this node whose answer was lost may be in the ledger: that is asked first, and nothing new is sent while it is open.
  if (get().graphNodes.find((n) => n.id === clientId)?.data.runSubmission && await settleRunSubmissions(set, get) !== "clear") {
    nodeGenerationLocks.delete(clientId);
    return null;
  }
  const beforeRepair = get().graphNodes;
  const repairedNodes = deriveParentServerNodeIds(beforeRepair, get().graphEdges);
  if (repairedNodes.some((node, index) => node !== beforeRepair[index])) {
    set({ graphNodes: repairedNodes });
  }
  const current = get(), resolvedSize = current.getResolvedSize();
  const clicked = {...current,graphNodes:structuredClone(repairedNodes),graphEdges:structuredClone(current.graphEdges),getResolvedSize:()=>resolvedSize};
  const prefs = useMpwStore.getState();
  const mpwPrefs = {enabled:prefs.enabled,engine:prefs.engine,models:{...prefs.models}};
  const node = clicked.graphNodes.find((n) => n.id === clientId);
  if (!node) {
    nodeGenerationLocks.delete(clientId);
    return null;
  }
  if(node.data.pendingExecution?.credit?.submissionAttempted){try{await recoverCreditGraphNodes(get,set);return get().graphNodes.find(n=>n.id===clientId)?.data.serverNodeId??null;}finally{nodeGenerationLocks.delete(clientId);}}
  const creditFixture = (node.data.provider || clicked.provider) === 'kie' ? node.data.creditFixture : undefined;
  if(creditFixture){let unsupported=true;try{unsupported=collectElementInputs(clicked.graphNodes,clicked.graphEdges,[clientId]).length>0||runMpwSelection(clicked.graphNodes,clicked.graphEdges,clientId,mpwPrefs).some(m=>m.enabled);}catch{/* Invalid chains are unsupported in this text-only mock. */}
    if(unsupported){get().showToast('CREDIT_FIXTURE_INPUT_UNSUPPORTED',true);nodeGenerationLocks.delete(clientId);return null;}}
  // A missing element blocks the run (the engine reads the elements itself, as they are at the moment it runs).
  const missingElement = collectElementInputs(clicked.graphNodes, clicked.graphEdges, [clientId]).find((input) => input.missing);
  if (missingElement) {
    get().showToast(t("node.elementMissing", { name: missingElement.name }), true);
    nodeGenerationLocks.delete(clientId);
    return null;
  }
  if (promptNodeKind(node)) { nodeGenerationLocks.delete(clientId); return null; }
  // A styling node that cannot run (no model photo, a mixed dress, extra inputs ...) is told before anything is sent; the engine refuses the same before billing.
  const stylingBlock = stylingRunBlock(clicked.graphNodes, clicked.graphEdges, [clientId]);
  if (stylingBlock) {
    get().showToast(t(`styling.problem.${stylingBlock.problem}`), true);
    nodeGenerationLocks.delete(clientId);
    return null;
  }
  // What can be told without asking the engine: a node with nothing to say, and an image edge with no image behind it yet.
  if (!incomingPromptEdge(clicked.graphEdges, clientId) && !node.data.prompt.trim()) {
    get().showToast(t("toast.promptRequired"), true);
    nodeGenerationLocks.delete(clientId);
    return null;
  }
  const effectiveParentServerNodeId = options.parentServerNodeIdOverride !== undefined ? options.parentServerNodeIdOverride : node.data.parentServerNodeId;
  const incoming = getIncomingImageEdges(clicked.graphNodes, clicked.graphEdges, clientId);
  const externalSrc = !effectiveParentServerNodeId && incoming.length === 1 ? generatedSourceFilename(clicked.graphNodes.find(n => n.id === incoming[0].source)?.data.imageUrl) : null;
  if (incoming.length > 0 && !effectiveParentServerNodeId && !externalSrc) {
    get().showToast(t("node.parentImageRequired"), true);
    nodeGenerationLocks.delete(clientId);
    return null;
  }
  if(get().activeSessionId!==clicked.activeSessionId||!get().graphNodes.some(n=>n.id===clientId)){nodeGenerationLocks.delete(clientId);return null;}
  const prompt = node.data.prompt;
  const requestSessionId = clicked.activeSessionId;
  const startedAt = Date.now();
  const randSuffix = Math.random().toString(36).slice(2, 6);
  const flightId = `fn_${clientId}_${startedAt}_${randSuffix}`;
  const controller = new AbortController();
  registerFlightAbort(flightId, controller);
  const nextInFlight: PersistedInFlight[] = [
    ...get().inFlight,
    {
      id: flightId,
      prompt,
      startedAt,
      kind: "node",
      sessionId: requestSessionId,
      clientNodeId: clientId,
    },
  ];
  saveInflightFn(nextInFlight);
  set({
    graphNodes: get().graphNodes.map((n) =>
      n.id === clientId
        ? {
            ...n,
            data: {
              ...n.data,
              status: "pending",
              pendingRequestId: flightId,
              recoveryRequestId: flightId,
              pendingPhase: "queued",
              pendingStartedAt: startedAt,
              partialImageUrl: null,
              error: undefined,
              errorInfo: null, ledgerHold: null,
            },
          }
        : n,
    ),
    activeGenerations: get().activeGenerations + 1,
    inFlight: nextInFlight,
  });
  get().startInFlightPolling();
  let graphMutated = true;
  let submitted = false;
  let lostSubmission = false;
  try {
    const stillOwned=()=>get().activeSessionId===requestSessionId&&get().graphNodes.some(n=>n.id===clientId&&ownsNodeRequest(n.data,flightId));
    if(!stillOwned())return null;
    const streamHandlers = {
      onPartial: (partial: { image: string }) => {
        if (get().activeSessionId !== requestSessionId) return;
        set({
          graphNodes: get().graphNodes.map((n) =>
            n.id === clientId && ownsNodeRequest(n.data,flightId)
              ? { ...n, data: { ...n.data, status: "pending", partialImageUrl: partial.image, pendingPhase: "partial" } }
              : n,
          ),
        });
      },
      onPhase: (phase: { phase?: string }) => {
        if (get().activeSessionId !== requestSessionId) return;
        if (!phase.phase) return;
        set({
          graphNodes: get().graphNodes.map((n) =>
            n.id === clientId && ownsNodeRequest(n.data,flightId)
              ? { ...n, data: { ...n.data, pendingPhase: phase.phase ?? n.data.pendingPhase } }
              : n,
          ),
        });
      },
    };
    let res;
    let execution: NodeRunSnapshot;
    if (creditFixture) {
      // The credit fixture (a mock of the paid path, replaced when credits move to the server) still
      // keeps its pre-submission evidence in the node itself, and builds the request it quotes in the app.
      const built = await buildFixtureRequest(clientId, clicked, mpwPrefs, set, get, { parentFromRun: false });
      if (built.ok === false) { const message = requestFailureMessage(built); if (message) get().showToast(message, true); return null; }
      const { request } = built.built;
      // Recovery finds the job by the request id the snapshot carries, as it did when the snapshot was made with the request.
      execution = { ...built.built.execution, request: { ...built.built.execution.request, requestId: flightId } };
      set({graphNodes:get().graphNodes.map(n=>n.id===clientId?{...n,data:{...n.data,pendingExecution:execution}}:n)});
      get().scheduleGraphSave();await get().flushGraphSave('manual');
      if(!stillOwned())return null;
      res = await executeNodeCreditFixture({ ...request, requestId: flightId, sessionId: requestSessionId, clientNodeId: clientId },execution,creditFixture,async()=>{
        if(!stillOwned())throw Error('CREDIT_EXECUTION_CHANGED');
        set({graphNodes:get().graphNodes.map(n=>n.id===clientId?{...n,data:{...n.data,pendingExecution:structuredClone(execution)}}:n)});
        get().scheduleGraphSave();await get().flushGraphSave('manual');
        if(!stillOwned())throw Error('CREDIT_EXECUTION_CHANGED');
      });
    } else {
      // The run is planned from the saved graph, so the pending node is saved first and the
      // version the server must find is the one that save produced. The execution ledger on the
      // server, not the graph, is what remembers this submission.
      get().scheduleGraphSave();await get().flushGraphSave('manual');
      if(!stillOwned())return null;
      const graphVersion=get().activeSessionGraphVersion;
      if(requestSessionId==null||graphVersion==null)throw new Error(t('modal.graphSaveFailed'));
      try {
        submitted = true;
        res = await postRunStream({ sessionId: requestSessionId, graphVersion, targets: [clientId], mode: "node", requestId: flightId,
          // The target node is named so its own model (what the confirm dialog showed) leads the panel model, as in the plan path.
          settings: runSettingsOf(clicked, mpwPrefs, resolvedSize, node),
          nodeInputs: nodeInputsOf(clicked.graphNodes, [clientId], { [clientId]: { size: options.sizeOverride, parentNodeId: options.parentServerNodeIdOverride } }),
          // Pressing Generate on a node asks for a fresh prompt too, as it always did: the engine takes an earlier one only when asked to.
          upstreamReuse: "never",
          ...(options.supersedesAttemptId ? { supersedesAttemptId: options.supersedesAttemptId } : {}) },
          streamHandlers, { signal: controller.signal });
      } finally {
        await showPromptSteps(set, get, requestSessionId, flightId);
      }
      execution = await executionOf(flightId, res, prompt);
    }
    if(res.requestId&&res.requestId!==flightId)throw Error("Node result request mismatch");
    if (get().activeSessionId === requestSessionId) {
      set({
        graphNodes: get().graphNodes.map((n) => {
          if (n.id !== clientId || !ownsNodeRequest(n.data,flightId)) return n;
          return {...n,data:completedNodeData(n.data,res,execution)};
        }),
      });
      graphMutated = true;
      if (!options.suppressToast) {
        get().showToast(t("toast.nodeCreated", { id: res.nodeId.slice(0, 8), elapsed: res.elapsed }));
      }
    }
    return res.nodeId;
    // cross-session: result will be restored via recoverGraphNodesFromHistory
    // when the user returns to the originating session.
  } catch (caught) {
    const err = markCreditsBilled(caught, billingOfValues(node.data));
    if (isCanceledGenerationError(err)) {
      if (get().activeSessionId === requestSessionId) {
        set({
          graphNodes: get().graphNodes.map((n) =>
            n.id === clientId && ownsNodeRequest(n.data,flightId)
              ? {
                  ...n,
                  data: {
                    ...n.data,
                    status: n.data.imageUrl ? "ready" : "empty",
                    pendingRequestId: null,
                    recoveryRequestId: null,
                    pendingPhase: null,
                    pendingStartedAt: null,
                    partialImageUrl: null,
                    error: undefined,
                    errorInfo: null,
                    pendingExecution: undefined,
                  },
                }
              : n,
          ),
        });
        graphMutated = true;
      }
      return null;
    }
    const msg = err instanceof Error ? err.message : t("toast.nodeCreateFailed");
    const hold = await holdOfFailure(err, flightId);
    // The submission went out and nothing came back: the server may have taken it, so the node is held until the ledger says.
    const lost = submitted && !hold && isUnclearSubmitError(err);
    if (get().activeSessionId === requestSessionId) {
      set({
        graphNodes: get().graphNodes.map((n) =>
          n.id === clientId && ownsNodeRequest(n.data,flightId)
            ? {
                ...n,
                data: {
                  ...n.data,
                  status: "error",
                  pendingRequestId: null,
                  pendingPhase: null,
                  pendingStartedAt: null,
                  partialImageUrl: null,
                  error: msg,
                  errorInfo: buildNodeErrorInfo(err), ledgerHold: hold,
                  ...(lost ? { recoveryRequestId: flightId, runSubmission: { requestId: flightId, at: Date.now() } } : {}),
                },
              }
            : n,
        ),
      });
      graphMutated = true;
      if (lost) lostSubmission = true;
      else handleError(err, get());
    }
    // cross-session: silent — user is on a different graph
    return null;
  } finally {
    nodeGenerationLocks.delete(clientId);
    const ownedFlight = get().inFlight.some(f=>f.id===flightId);
    const remaining = get().inFlight.filter((f) => f.id !== flightId);
    saveInflightFn(remaining);
    clearFlightAbort(flightId);
    set({
      activeGenerations: Math.max(remaining.length, get().activeGenerations - (ownedFlight?1:0)),
      inFlight: remaining,
    });
    if (get().activeSessionId === requestSessionId && graphMutated) {
      get().scheduleGraphSave();
      void get().flushGraphSave("node-complete").catch(()=>get().showToast(t('modal.graphSaveFailed'),true));
    }
    // The answer was lost: the ledger is asked once now, and again in a moment if it does not know the request yet.
    if (lostSubmission && get().activeSessionId === requestSessionId) await settleRunSubmissions(set, get);
  }
}
export async function runNodeBatchImpl(
  mode: NodeBatchMode,
  set: StoreSet,
  get: StoreGet, ids?: readonly string[],
): Promise<void> {
  if (get().nodeBatchRunning) return;
  // Element reference nodes are inputs, never generation targets (Socrates B4).
  const requestedIds = ids ?? getSelectedNodeIds(get().graphNodes);
  // Video nodes never run with the image batch; they are counted so the user is told, never left thinking they ran.
  const skippedVideo = requestedIds.filter((id) => isVideoNode(get().graphNodes.find((n) => n.id === id))).length;
  const skippedSplit = requestedIds.filter((id) => isSplitNode(get().graphNodes.find((n) => n.id === id))).length;
  // A pick node makes no image either; it is left out of the batch the same way and, when nothing else was chosen, said so.
  const skippedPick = requestedIds.filter((id) => isPickNode(get().graphNodes.find((n) => n.id === id))).length;
  const selectedIds = requestedIds
    .filter((id) => !["elementReferenceNode", "imageSaveNode"].includes(get().graphNodes.find((n) => n.id === id)?.type ?? "") && !promptNodeKind(get().graphNodes.find(n => n.id === id) ?? {}) && !isTextSaveNode(get().graphNodes.find(n => n.id === id)) && !isDerivedImageNode(get().graphNodes.find((n) => n.id === id)));
  if (selectedIds.length === 0) {
    get().showToast(skippedVideo > 0 ? t("videoNode.toast.batchOnlyVideo") : skippedSplit > 0 ? t("splitNode.toast.ownButton") : skippedPick > 0 ? t("pickNode.toast.noRun") : t("nodeBatch.noneSelected"), true);
    return;
  }
  if (skippedVideo > 0) get().showToast(t("videoNode.toast.batchSkipped", { count: skippedVideo }), true);
  const imageEdges = getImageParentEdges(get().graphNodes, get().graphEdges);
  const blocked = validateBatchDependencies(get().graphNodes, imageEdges, selectedIds);
  if (blocked.length > 0) {
    get().showToast(t("nodeBatch.parentRequired", { count: blocked.length }), true);
    return;
  }
  const cycleIds = findCycleNodeIds(get().graphNodes, get().graphEdges, selectedIds);
  if (cycleIds.length > 0) {
    get().showToast(t("nodeBatch.cycleBlocked", { count: cycleIds.length }), true);
    return;
  }
  const orderedIds = topologicalSortSelected(get().graphNodes, imageEdges, selectedIds);
  const selectedSet = new Set(selectedIds);
  const candidates = orderedIds.filter((id) => {
    if (mode === "regenerate-all") return true;
    const node = get().graphNodes.find((n) => n.id === id);
    return node ? !nodeHasImage(node) : false;
  });
  if (candidates.length === 0) {
    get().showToast(t("nodeBatch.nothingToRun"));
    return;
  }
  // Missing element inputs block the whole batch (upstream traversal —
  // per-candidate re-fetch happens inside each runGenerateNodeInPlace).
  const batchElementInputs = collectElementInputs(get().graphNodes, get().graphEdges, candidates);
  const batchMissing = batchElementInputs.find((input) => input.missing);
  if (batchMissing) {
    get().showToast(t("node.elementMissing", { name: batchMissing.name }), true);
    return;
  }
  set({ nodeBatchRunning: true, nodeBatchStopping: false });
  let completed = 0;
  let failedCount = 0;
  let skippedCount = 0;
  const skipIds = new Set<string>();
  try {
    for (const candidateId of candidates) {
      if (get().nodeBatchStopping) break;
      if (skipIds.has(candidateId)) {
        skippedCount += 1;
        continue;
      }
      const repairedNodes = deriveParentServerNodeIds(get().graphNodes, get().graphEdges);
      if (repairedNodes.some((node, index) => node !== get().graphNodes[index])) {
        set({ graphNodes: repairedNodes });
      }
      const parentOverride = repairedNodes.find((node) => node.id === candidateId)
        ?.data.parentServerNodeId ?? null;
      const nodeId = get().videoModelSelected
        ? await get().runVideoGenerate(candidateId as ClientNodeId).then(() => {
            const n = get().graphNodes.find((nd) => nd.id === candidateId);
            return n?.data.serverNodeId ?? null;
          })
        : await get().runGenerateNodeInPlace(candidateId as ClientNodeId, {
            parentServerNodeIdOverride: parentOverride,
            suppressToast: true,
          });
      if (!nodeId) {
        // Partial failure (020, wp2): skip everything downstream of the
        // failed node but keep independent candidates running.
        failedCount += 1;
        for (const id of collectDownstream(imageEdges, candidateId)) skipIds.add(id);
        continue;
      }
      completed += 1;
      const downstream = new Set(getUnselectedDownstreamIds(imageEdges, selectedSet));
      const nextNodes = get().graphNodes.map((n) => {
        if (!downstream.has(n.id)) return n;
        return {
          ...n,
          data: {
            ...n.data,
            status: "stale" as const,
            error: t("nodeBatch.staleBecauseParentChanged"),
          },
        };
      });
      set({
        graphNodes: deriveParentServerNodeIds(nextNodes, get().graphEdges),
      });
    }
    if (failedCount > 0) {
      get().showToast(
        t("nodeBatch.partialFinished", {
          done: completed,
          failed: failedCount,
          skipped: skippedCount,
          total: candidates.length,
        }),
        true,
      );
    } else {
      get().showToast(t("nodeBatch.finished", { done: completed, total: candidates.length }));
    }
    get().scheduleGraphSave();
  } finally {
    set({ nodeBatchRunning: false, nodeBatchStopping: false });
  }
}
