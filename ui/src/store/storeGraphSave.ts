import { kieTrackingFields } from "../lib/kieTracking";
import {completedNodeData} from '../lib/nodeExecutionSnapshot';
import { workflowRenderer } from "../lib/workflowPrompt";
import { isDerivedImageNode } from "../lib/splitNodeKind";
import { fetchApi } from "../lib/api-core";
import type { GenerateItem } from "../types";
import type { SessionFull, SessionGraphEdge } from "../lib/api";
import {
  getSession as apiGetSession,
  saveSessionGraph,
} from "../lib/api";
import { applyLedgerRun } from "./storeLedgerRuns";
import { loadGraphRecovery, type GraphRecovery } from "./storeGraphSaveRecovery";
import { sanitizeForSave } from "../lib/graphSaveNodeData";
import { compressImage } from "../lib/image";
import { type ClientNodeId } from "../lib/graph";
import { migrateImageInputEdges } from "../../../shared/workflow/imageInputSlots";
import { migrateLegacyKieSeedreamData } from "../../../shared/workflow/legacyKieSeedream";
import { deriveParentServerNodeIds } from "../lib/nodeGraph";
import { graphSaveToastText } from "../lib/graphSaveRejection";
import { loadNodeRefs, pruneNodeRefs } from "../lib/nodeRefStorage";
import { isVideoItem } from "../lib/videoMedia";
import { t } from "../i18n";
import { scheduleDirtyPreview } from "./storeDirtyPreview";
import { GRAPH_TAB_ID_KEY } from "./persistenceRegistry";
import { saveSelectedFilename } from "./storePersistence";
import { markCreateResult } from "./createVisibleImage";
import {
  findHistoryDuplicate,
  preserveHistoryMetadata,
  withoutHistoryDuplicate,
  retainHistoryItems,
} from "./storeHelpers";
import type {
  AppState,
  ImageNodeData,
  ImageNodeStatus,
  GraphNode,
  GraphEdge,
  GraphSaveReason,
  GraphSaveResult,
} from "./storeTypes";
function mapSessionNode(n: SessionFull["nodes"][number], session: SessionFull): GraphNode {
  // A session saved with the KIE Seedream 5.5 model opens on the fal one (shared/workflow/legacyKieSeedream.ts); the next save keeps it.
  const d = migrateLegacyKieSeedreamData((n.data ?? {}) as Record<string, unknown>) as Partial<ImageNodeData>;
  const explicitImageUrl =
    typeof d.imageUrl === "string" && d.imageUrl.length > 0 ? d.imageUrl : null;
  const fallbackImageUrl =
    typeof d.serverNodeId === "string" && d.serverNodeId.length > 0
      ? `/generated/${d.serverNodeId}.png`
      : null;
  const imageUrl = explicitImageUrl ?? fallbackImageUrl;
  // Spread first so element/branch fields the mapper does not manage
  // (nodeType, elementId, elementName, thumbnailUrl, refCount, notesPreview,
  // missing, provider, resolvedRevision) survive save→reload (Socrates B2).
  const data: ImageNodeData = {
    ...(d as unknown as ImageNodeData),
    clientId: n.id as ClientNodeId,
    serverNodeId: (d.serverNodeId ?? null) as string | null,
    parentServerNodeId: (d.parentServerNodeId ?? null) as string | null,
    prompt: typeof d.prompt === "string" ? d.prompt : "",
    imageUrl,
    status: (d.status ?? (imageUrl ? "ready" : "empty")) as ImageNodeStatus,
    pendingRequestId: (d.pendingRequestId ?? null) as string | null,
    recoveryRequestId: (d.recoveryRequestId ?? null) as string | null,
    pendingPhase: (d.pendingPhase ?? null) as string | null,
    pendingStartedAt:
      typeof d.pendingStartedAt === "number" ? d.pendingStartedAt : null,
    partialImageUrl: null,
    error: d.error as string | undefined,
    elapsed: d.elapsed as number | undefined,
    reasoningEffort: d.reasoningEffort as ImageNodeData["reasoningEffort"] | undefined,
    webSearchCalls: d.webSearchCalls as number | undefined,
    model: (d.model ?? null) as string | null,
    size: (d.size ?? null) as string | null,
    referenceImages: loadNodeRefs(session.id, n.id),
    video: (d.video ?? null) as ImageNodeData["video"],
  };
  return {
    id: n.id,
    // Restore the renderer discriminator from data (element nodes save with
    // data.nodeType = "element-reference"; image nodes have none).
    type: workflowRenderer(undefined, d as Record<string, unknown>),
    position: { x: n.x, y: n.y },
    data,
  };
}

export function mapSessionToGraph(session: SessionFull): {
  graphNodes: GraphNode[];
  graphEdges: GraphEdge[];
  graphVersion: number;
} {
  const graphNodes = session.nodes.map((n) => mapSessionNode(n, session));
  const storedEdges: GraphEdge[] = session.edges.map((e) => {
    const data = (e.data ?? {}) as Record<string, unknown>;
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: typeof data.sourceHandle === "string" ? data.sourceHandle : null,
      targetHandle: typeof data.targetHandle === "string" ? data.targetHandle : null,
    };
  });
  // A session saved before the slots (`source-in`, `refs-in`, positional `target-*`) opens with its images on numbered
  // slots. The conversion happens here, where the graph is read, so the baseline a reopened session is judged against is
  // already the converted one: opening a session is not an edit, and it neither dirties the graph nor ends the form
  // banner's quiet. A session that already is on slots comes through unchanged (migrateImageInputEdges is idempotent).
  const graphEdges = migrateImageInputEdges(graphNodes, storedEdges);
  return {
    graphNodes: deriveParentServerNodeIds(graphNodes, graphEdges),
    graphEdges,
    graphVersion: session.graphVersion,
  };
}

const SAVE_DEBOUNCE_MS = 800;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let isSavingGraph = false;
let needsGraphSave = false;
let activeGraphSavePromise: Promise<GraphSaveResult> | null = null;
let graphSaveSeq = 0;
let graphDirtyRevision = 0;
let savedGraphRevision = 0;
let graphDirtySessionId: string | null = null;

function getGraphTabId(): string {
  try {
    const existing = sessionStorage.getItem(GRAPH_TAB_ID_KEY);
    if (existing) return existing;
    const next = `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    sessionStorage.setItem(GRAPH_TAB_ID_KEY, next);
    return next;
  } catch {
    return "tab_unavailable";
  }
}

function serializeGraphEdgesForSave(graphEdges: GraphEdge[]): SessionGraphEdge[] {
  return graphEdges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    data: {
      ...(e.data ?? {}),
      sourceHandle: e.sourceHandle ?? null,
      targetHandle: e.targetHandle ?? null,
    },
  }));
}

export async function recoverGraphNodesFromHistory(
  get: () => AppState,
  set: (patch: Partial<AppState>) => void,
): Promise<void> {
  const recovery = await loadGraphRecovery(get, set);
  if (!recovery) return;
  let changed = false;
  if (get().activeSessionId !== recovery.sid) return;
  const next = get().graphNodes.map((n) => {
    const recovered = recoverGraphNode(n, recovery);
    if (!recovered) return n;
    changed = true;
    return recovered;
  });
  if (!changed) return;
  set({ graphNodes: next });
  scheduleGraphSaveImpl(get, set, "recovery");
}

function recoverGraphNode(n: GraphNode, { sid, items, ledgerRuns }: GraphRecovery): GraphNode | null {
  // A split node keeps its own request and results; a pick node has no request at all, and its output is derived from its split node.
  if (isDerivedImageNode(n)) return null;
  if ((n.data.imageUrl || n.data.serverNodeId) && !(n.data.pendingRequestId ?? n.data.recoveryRequestId) && !n.data.ledgerHold) return null;
  const startedAt = n.data.pendingStartedAt ?? 0;
  const requestKey = n.data.pendingRequestId ?? n.data.recoveryRequestId ?? null;
  const holdKey = n.data.ledgerHold?.requestId ?? null;
  const ledgerRun = requestKey || holdKey ? ledgerRuns.get((requestKey ?? holdKey)!) : undefined;
  if (ledgerRun) {
    return applyLedgerRun(n, ledgerRun, (requestKey ?? holdKey)!);
  }
  // A node held by the ledger is not guessed at from history: only the ledger can release it.
  if (!requestKey && holdKey) return null;
  const byRequest = requestKey
    ? items.find(
        (h) =>
          (h.sessionId ?? null) === sid &&
          (h.requestId ?? null) === requestKey,
      )
    : null;
  // A known request identity must not fall back to an older version of the
  // same client node. Legacy saves without request IDs retain that fallback.
  const recovered = requestKey ? byRequest : items.find(
    (h) =>
      (h.sessionId ?? null) === sid &&
      (h.clientNodeId ?? null) === n.id &&
      (!startedAt || (h.createdAt ?? 0) >= startedAt),
  );
  if (!recovered) return null;
  if(n.data.pendingExecution && n.data.pendingExecution.request.requestId!==requestKey)return null;
  return restoreHistoryNode(n, recovered);
}

function restoreHistoryNode(n: GraphNode, recovered: GraphRecovery["items"][number]): GraphNode {
  if(n.data.pendingExecution && recovered.nodeId)return {...n,data:completedNodeData(n.data,{
    ...recovered,nodeId:recovered.nodeId,
    reasoningEffort:recovered.reasoningEffort as ImageNodeData['reasoningEffort'],
  },n.data.pendingExecution)};
  return {
    ...n,
    data: {
      ...n.data,
      status: "ready" as const,
      ...kieTrackingFields(recovered.kie),
      imageUrl: recovered.url,
      serverNodeId: recovered.nodeId ?? n.data.serverNodeId,
      size: recovered.size ?? n.data.size ?? null,
      elapsed: recovered.elapsed ?? n.data.elapsed,
      reasoningEffort: (recovered.reasoningEffort as ImageNodeData["reasoningEffort"]) ?? n.data.reasoningEffort,
      video: recovered.video ?? n.data.video ?? null,
      pendingRequestId: null,
      recoveryRequestId: null,
      pendingPhase: null,
      pendingStartedAt: null,
      partialImageUrl: null,
      error: undefined,
    },
  };
}

async function reloadSessionAfterConflict(
  get: () => AppState,
  set: (patch: Partial<AppState>) => void,
): Promise<void> {
  const id = get().activeSessionId;
  if (!id) return;
  const { session } = await apiGetSession(id);
  const { graphNodes, graphEdges, graphVersion } = mapSessionToGraph(session);
  set({
    graphNodes,
    graphEdges,
    activeSessionGraphVersion: graphVersion, loadedSessionGraphId: id,
  });
  get().showToast(t("toast.sessionReloadedElsewhere"), true);
  await recoverGraphNodesFromHistory(get, set).catch(() => {});
}
async function doSave(
  get: () => AppState,
  set: (patch: Partial<AppState>) => void,
  reason: GraphSaveReason,
): Promise<GraphSaveResult> {
  const id = get().activeSessionId;
  const graphVersion = get().activeSessionGraphVersion;
  if (!id) return "skipped";
  if (graphVersion == null) return "skipped";
  const { graphNodes, graphEdges, sessionLoading } = get();
  if (sessionLoading) return "skipped";
  if (graphNodes.length === 0 && graphVersion > 0 && get().loadedSessionGraphId !== id) return "skipped";
  const nodes = graphNodes.map((n) => ({
    id: n.id,
    x: n.position.x,
    y: n.position.y,
    data: sanitizeForSave(n.data),
  }));
  const edges = serializeGraphEdgesForSave(graphEdges);
  const saveId = `gs_${Date.now().toString(36)}_${++graphSaveSeq}`;
  try {
    const res = await saveSessionGraph(id, graphVersion, nodes, edges, {
      saveId,
      saveReason: reason,
      tabId: getGraphTabId(),
    });
    if (get().activeSessionId !== id) return "skipped";
    pruneNodeRefs(id, get().graphNodes.map((n) => n.id));
    set({ activeSessionGraphVersion: res.graphVersion, loadedSessionGraphId: id });
    scheduleDirtyPreview(get);
    // The server stores a graph without the edges that point at nodes it was not sent; say so.
    if (res.droppedEdges && res.droppedEdges > 0) get().showToast(t("toast.graphSaveDroppedEdges", { count: res.droppedEdges }), true);
    return "saved";
  } catch (err) {
    if ((err as { status?: number }).status === 409) {
      await reloadSessionAfterConflict(get, set);
      return "conflict";
    }
    console.warn("[sessions] save failed:", err);
    // A refused save keeps the old graph on disk; say so instead of failing quietly in the background.
    const rejection = graphSaveToastText(err, t);
    if (rejection) get().showToast(rejection, true);
    return "failed";
  }
}

async function runGraphSaveQueue(
  get: () => AppState,
  set: (patch: Partial<AppState>) => void,
  reason: GraphSaveReason,
): Promise<GraphSaveResult> {
  if (isSavingGraph) {
    needsGraphSave = true;
    if (activeGraphSavePromise) return activeGraphSavePromise;
    return "skipped";
  }

  isSavingGraph = true;
  activeGraphSavePromise = (async () => {
    let nextReason = reason;
    let lastResult: GraphSaveResult;
    do {
      needsGraphSave = false;
      const revision = graphDirtyRevision;
      lastResult = await doSave(get, set, nextReason);
      if (lastResult === "saved" || lastResult === "conflict") savedGraphRevision = revision;
      if (lastResult === "conflict" || lastResult === "failed") break;
      nextReason = "queued";
    } while (needsGraphSave);
    return lastResult;
  })().finally(() => {
    isSavingGraph = false;
    activeGraphSavePromise = null;
  });

  return activeGraphSavePromise;
}

/** The number of the latest graph change. A save that has covered it (`graphSavedAtLeast`) has put every change up to it on the server. */
export const graphRevisionNow = (): number => graphDirtyRevision;
/** Whether a save has gone through (or met a newer graph) for the change `revision` and everything before it: unlike a flush that returned, a save that was skipped does not count. */
export const graphSavedAtLeast = (revision: number): boolean => savedGraphRevision >= revision;

export function scheduleGraphSaveImpl(
  get: () => AppState,
  set: (patch: Partial<AppState>) => void,
  reason: GraphSaveReason = "debounced",
): void {
  const s = get();
  if (!s.activeSessionId) return;
  if (s.sessionLoading) return;
  graphDirtySessionId = s.activeSessionId;
  graphDirtyRevision++;
  if (isSavingGraph) needsGraphSave = true;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void runGraphSaveQueue(get, set, reason);
  }, SAVE_DEBOUNCE_MS);
}

export async function flushGraphSaveImpl(
  get: () => AppState,
  set: (patch: Partial<AppState>) => void,
  reason: GraphSaveReason = "manual",
): Promise<void> {
  const shouldSaveNow = graphDirtySessionId === get().activeSessionId && (saveTimer !== null || graphDirtyRevision !== savedGraphRevision);
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (isSavingGraph) {
    needsGraphSave = true;
    const result = activeGraphSavePromise ? await activeGraphSavePromise : "skipped";
    if (result === "failed") throw new Error(t("modal.graphSaveFailed"));
    return;
  }
  if (shouldSaveNow) {
    const result = await runGraphSaveQueue(get, set, reason);
    if (result === "failed") throw new Error(t("modal.graphSaveFailed"));
  }
}
export function flushGraphSaveBeacon(get: () => AppState): void {
  const s = get();
  if (!s.activeSessionId) return;
  if (s.activeSessionGraphVersion == null) return;
  if (s.sessionLoading) return;
  if (s.graphNodes.length === 0 && s.activeSessionGraphVersion > 0 && s.loadedSessionGraphId !== s.activeSessionId) return;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const nodes = s.graphNodes.map((n) => ({
    id: n.id,
    x: n.position.x,
    y: n.position.y,
    data: sanitizeForSave(n.data),
  }));
  const edges = serializeGraphEdgesForSave(s.graphEdges);
  const url = `/api/sessions/${encodeURIComponent(s.activeSessionId)}/graph`;
  const body = JSON.stringify({ nodes, edges });
  try {
    void fetchApi(url, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "If-Match": String(s.activeSessionGraphVersion),
        "X-Imggen2-Graph-Save-Id": `gs_${Date.now().toString(36)}_${++graphSaveSeq}`,
        "X-Imggen2-Graph-Save-Reason": "beforeunload",
        "X-Imggen2-Tab-Id": getGraphTabId(),
      },
      body,
      keepalive: true,
    }).catch(() => { /* Keep the draft; unload has no response UI. */ });
  } catch { /* best-effort: unload has no response UI; the local draft is kept */ }
}

type AddHistoryOptions = {
  autoSelectStartedAt?: number;
  /** Set false by results the create screen does not own (asset generation): they become current without being shown there. */
  showInCreate?: boolean;
  /** Set false by screens with their own result view (the styles screen): the row joins the history and nothing is selected. */
  select?: boolean;
};

export async function addHistory(
  item: GenerateItem,
  set: (p: Partial<AppState>) => void,
  get: () => AppState,
  options: AddHistoryOptions = {},
): Promise<void> {
  const thumb = isVideoItem(item)
    ? undefined
    : await compressImage(item.image).catch(() => item.image);
  const url = item.filename ? `/generated/${item.filename}` : item.image;
  const withThumb: GenerateItem = {
    ...item,
    thumb,
    url,
    createdAt: item.createdAt || Date.now(),
  };
  const state = get();
  const existing = findHistoryDuplicate(state.history, withThumb);
  const merged = preserveHistoryMetadata(withThumb, existing);
  const historyWithoutDuplicate = withoutHistoryDuplicate(state.history, merged);
  const history = retainHistoryItems(
    [merged, ...historyWithoutDuplicate],
    state.loadedHistoryRetainLimit + 1,
  );
  const userSelectedDuringGeneration =
    options.autoSelectStartedAt != null &&
    state.lastHistorySelectedAt > options.autoSelectStartedAt;
  const shouldAutoSelect =
    options.select !== false &&
    !userSelectedDuringGeneration &&
    (
      !state.currentImage ||
      options.autoSelectStartedAt == null ||
      state.lastHistorySelectedAt <= options.autoSelectStartedAt
    );
  if (shouldAutoSelect) {
    saveSelectedFilename(merged.filename ?? null);
  }
  set({
    history,
    ...(shouldAutoSelect ? { currentImage: merged } : {}),
    ...(shouldAutoSelect && options.showInCreate !== false ? markCreateResult(merged) : {}),
    loadedHistoryRetainLimit: Math.max(
      state.loadedHistoryRetainLimit,
      Math.min(state.history.length + 1, state.loadedHistoryRetainLimit + 1),
    ),
    unseenGeneratedCount: state.unseenGeneratedCount + 1,
  });
}

export function selectCurrentSessionId(state: AppState): string | null {
  for (const item of state.history) {
    if (item.sessionId) return item.sessionId;
  }
  return null;
}
