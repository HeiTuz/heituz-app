import { t } from "../i18n";
import { cancelInflight } from "../lib/api-inflight";
import { lookAgainForLayers } from "../lib/api-layers";
import { inHistoryInsertOrder, layersHistoryItems, layersResponseFromItems, type LayersOptions, type LayersResponse } from "../lib/layers";
import { deriveParentServerNodeIds } from "../lib/nodeGraph";
import {
  defaultPickOf, isFlatLibraryFile, isLayersNodeLike, layersOptionsOfNode, splitInFlight, splitItemsOfLayers, splitOutputOf, splitStateOf, splitStatusOf,
  type SplitNodeState, type SplitPrice,
} from "../lib/splitNode";
import type { StoreGet, StoreSet } from "./storeFalVideoJob";
import type { GraphNode, ImageNodeData } from "./storeTypes";

/**
 * A layers node saved by an earlier version. The layer decomposition lane is closed, so nothing here sends a request: the node shows the result it
 * holds, hands one of its files downstream, and reads an open or doubtful request again (reads only: /api/inflight and the history) or stops it.
 */

const checking = new Set<string>();

export const nodeOf = (get: StoreGet, id: string): GraphNode | undefined => get().graphNodes.find((node) => node.id === id);
const priceOf = (value: { amount?: number | null; unit?: string | null } | undefined): SplitPrice | undefined =>
  value ? { amount: typeof value.amount === "number" ? value.amount : null, unit: typeof value.unit === "string" ? value.unit : null } : undefined;

/**
 * Puts a split state on its node, with the output that goes with it (the picked file's stem and URL together, or neither) and the status the canvas reads.
 * The parents derived for the nodes after it follow, since they read this node's `serverNodeId`.
 */
export function writeSplit(set: StoreSet, get: StoreGet, id: string, split: SplitNodeState, patch: Partial<ImageNodeData> = {}): void {
  const output = splitOutputOf(split);
  const graphNodes = get().graphNodes.map((node) => node.id === id
    ? { ...node, data: { ...node.data, ...patch, split, serverNodeId: output.serverNodeId, imageUrl: output.imageUrl, status: patch.pendingPhase ? "pending" : splitStatusOf(split, output.imageUrl !== null),
      pendingRequestId: null, recoveryRequestId: null, pendingPhase: patch.pendingPhase ?? null, pendingStartedAt: patch.pendingStartedAt ?? null, error: undefined, errorInfo: null } }
    : node);
  set({ graphNodes: deriveParentServerNodeIds(graphNodes, get().graphEdges) });
}

export const withState = (split: SplitNodeState, state: SplitNodeState["state"], more: Partial<SplitNodeState> = {}): SplitNodeState => ({ ...split, state, ...more });

/** Puts a finished decomposition on its node (when that node's graph is the one on screen) and its images in the history. */
function settle(id: string, requestId: string, answer: LayersResponse, options: Pick<LayersOptions, "prompt" | "textRecognition">, sessionId: string | null, set: StoreSet, get: StoreGet): void {
  // The history gets the images whichever graph is open: they are in the library under this session already.
  for (const entry of inHistoryInsertOrder(layersHistoryItems({ sessionId }, answer, options))) get().addHistoryItem(entry);
  get().showToast(t("layers.savedToast", { count: String(answer.count) }));
  const node = nodeOf(get, id);
  if (!node || get().activeSessionId !== sessionId) return;
  const previous = splitStateOf(node.data);
  const items = splitItemsOfLayers(answer.images);
  // A new result does not have the old file: the pick starts again at the base image.
  const next: SplitNodeState = { ...previous, state: "ready", requestId, items, pick: defaultPickOf("kie-layers", items), code: null, capped: answer.capped,
    ...(priceOf(answer.estimate) ? { estimate: priceOf(answer.estimate)! } : {}), ...(priceOf(answer.billed) ? { billed: priceOf(answer.billed)! } : {}) };
  writeSplit(set, get, id, next);
  get().scheduleGraphSave();
  void get().flushGraphSave("node-complete").catch(() => get().showToast(t("modal.graphSaveFailed"), true));
}

/** The request is in doubt: it may have been accepted and billed. The node keeps its id and the earlier result, and only reads the request again. */
function inDoubt(id: string, requestId: string, code: string | null, sessionId: string | null, set: StoreSet, get: StoreGet): void {
  const node = nodeOf(get, id);
  if (!node || get().activeSessionId !== sessionId) return;
  writeSplit(set, get, id, withState(splitStateOf(node.data), "doubt", { requestId, code }));
  get().scheduleGraphSave();
}

/**
 * Looks a request up again (reads only): re-attaches to the request fal accepted, then reads what is stored under the request. Nothing is ever sent for the
 * node here. What is found settles the node; what is not found leaves a request that no one is waiting for in doubt, since it may still be running or done.
 */
export async function checkLayersNodeImpl(id: string, set: StoreSet, get: StoreGet): Promise<void> {
  const node = nodeOf(get, id);
  const split = node ? splitStateOf(node.data) : null;
  const requestId = split?.requestId;
  if (!node || !split || !requestId || (!splitInFlight(split) && split.state !== "doubt") || checking.has(id)) return;
  const sessionId = get().activeSessionId;
  checking.add(id);
  try {
    let found: ReturnType<typeof layersResponseFromItems> = null, items: Awaited<ReturnType<typeof lookAgainForLayers>> = [];
    try { items = await lookAgainForLayers(requestId); found = layersResponseFromItems(items); } catch {
      get().showToast(t("layersNode.toast.checkFailed"), true);
      if (get().activeSessionId === sessionId && splitInFlight(splitStateOf(nodeOf(get, id)?.data))) inDoubt(id, requestId, null, sessionId, set, get);
      return;
    }
    if (found) { settle(id, requestId, found, split.options ?? layersOptionsOfNode(node.data), sessionId, set, get); return; }
    get().showToast(t("layers.checkNone"));
    if (get().activeSessionId === sessionId && splitInFlight(splitStateOf(nodeOf(get, id)?.data))) inDoubt(id, requestId, null, sessionId, set, get);
  } finally { checking.delete(id); }
}

/** Stops the request of a node on the server (the layers panel's own cancel). Before it is recorded there is nothing to stop. */
export async function cancelLayersNodeImpl(id: string, get: StoreGet): Promise<void> {
  const split = splitStateOf(nodeOf(get, id)?.data);
  const requestId = splitInFlight(split) ? split.requestId : null;
  if (requestId) await cancelInflight(requestId).catch(() => undefined);
}

/** Hands another file of the result downstream: the output is that file's stem and URL, and the nodes after it are re-derived. */
export function pickSplitItemImpl(id: string, filename: string, set: StoreSet, get: StoreGet): void {
  const node = nodeOf(get, id);
  if (!node || !isLayersNodeLike(node)) return;
  const split = splitStateOf(node.data);
  if (splitInFlight(split) || !isFlatLibraryFile(filename) || !split.items.some((item) => item.filename === filename) || split.pick?.filename === filename) return;
  get().recordGraphHistory("split-pick");
  writeSplit(set, get, id, { ...split, pick: { filename } });
  get().scheduleGraphSave();
}
