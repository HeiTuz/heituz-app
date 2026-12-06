import { t } from "../i18n";
import { bindingFor, isPickCanvasNode, pickBindingOf, pickIndexOf, pickUpstreamOfCanvas, resolvePick, type PickCandidate, type PickUpstream } from "../../../shared/workflow/pickNode";
import { promoteSegmentFile } from "../lib/api-segments";
import { deriveParentServerNodeIds } from "../lib/nodeGraph";
import { stalePicksOf } from "../lib/pickRebind";
import { splitStateOf } from "../lib/splitNode";
import type { StoreGet, StoreSet } from "./storeFalVideoJob";
import type { GraphNode, ImageNodeData } from "./storeTypes";

/**
 * Choosing one result for a pick node (image.pick). The node's output is derived (shared/workflow/pickNode.ts `resolvePick`, drawn by `derivePickOutputs`), so a
 * choice only writes the two things the derivation reads: the criterion `pickIndex` (the item's number in the upstream result) and the binding `pickBinding`
 * (the file, and the request the upstream result belonged to). Nothing else moves a pick node to another file: not a run of the upstream node, not an edge, not
 * a copy. The same click on an item that is no longer the one the pick was bound to ("use #k again") is how a stale or copied pick is bound again.
 *
 * A layers result is a flat library file already: a choice is a write and costs nothing. A segment result is in the library's `segments/` folder, and a node's
 * output is one flat file, so the click copies the cut-out once (POST /api/segments/promote: free, local, the same source and cut-out always give the same name)
 * and binds that copy. Nothing here reaches the cloud, the KIE lane or any provider.
 */

/** Pick nodes copying a cut-out: a second click is ignored until the first one is over. */
const promoting = new Set<string>();

const nodeOf = (get: StoreGet, id: string): GraphNode | undefined => get().graphNodes.find((node) => node.id === id);

const upstreamOf = (get: StoreGet, id: string): PickUpstream | null => pickUpstreamOfCanvas(
  get().graphNodes.map((node) => ({ id: node.id, type: node.type, data: node.data as unknown as Record<string, unknown> })),
  get().graphEdges.map((edge) => ({ source: edge.source, target: edge.target, sourceHandle: edge.sourceHandle })), id);

/** Writes a choice on its node and derives its output and the nodes after it. `pendingPhase` is the copy in progress, or nothing. */
function writePick(set: StoreSet, get: StoreGet, id: string, patch: Partial<ImageNodeData>): void {
  const graphNodes = get().graphNodes.map((node) => node.id === id
    ? { ...node, data: { ...node.data, pendingPhase: null, pendingStartedAt: null, ...patch } }
    : node);
  set({ graphNodes: deriveParentServerNodeIds(graphNodes, get().graphEdges) });
}

/**
 * Makes the item numbered `index` of the node's upstream result the one this pick node hands on. The canvas offers only choices that can be made, so a click that
 * still cannot be made is dropped, and says why when the user could not have known (the workflow is still opening, the result no longer lists that item, the
 * cut-out has no picture to be copied from). A click that is dropped because the node is busy (a request running, a copy in progress, the item already handed on)
 * says nothing: the node's own line already tells what it is waiting for, and its buttons are off.
 * `record` is false when a caller took the undo snapshot for a whole group of choices (rebindStalePicksImpl).
 */
export async function choosePickItemImpl(id: string, index: number, set: StoreSet, get: StoreGet, record = true): Promise<void> {
  const node = nodeOf(get, id);
  if (!node || !isPickCanvasNode(node) || promoting.has(id)) return;
  const sessionId = get().activeSessionId;
  if (!sessionId || get().sessionLoading) { get().showToast(t("pickNode.toast.notReady"), true); return; }
  const upstream = upstreamOf(get, id);
  // A running request lists its old result until the new one comes; choosing from it would bind a file the request is about to replace.
  if (!upstream || upstream.state === "submitting" || upstream.state === "running") return;
  const candidate = upstream.candidates.find((entry) => entry.index === index);
  if (!candidate) { get().showToast(t("pickNode.toast.resultGone"), true); return; }
  const data = node.data as unknown as Record<string, unknown>;
  const now = resolvePick(upstream, pickIndexOf(data), pickBindingOf(data));
  if (now.state === "ready" && now.file === candidate.file) return;
  if (upstream.type === "image.layers") { bind(set, get, id, upstream, candidate, record); return; }
  await promoteAndBind(id, upstream, candidate, sessionId, set, get, record);
}

/**
 * "Use the earlier picks again" on a split node: every pick node that reads it and holds a choice the new result no longer matches (or was set to a number and
 * never chosen on this result) is chosen again on the item it was set to, one after the other (each segment choice copies a cut-out, and the copies are a few
 * local writes). One undo step undoes them all. A pick whose item the new result does not have is not in the list: it needs a new choice from the user.
 */
export async function rebindStalePicksImpl(upstreamId: string, set: StoreSet, get: StoreGet): Promise<void> {
  const list = stalePicksOf(get().graphNodes, get().graphEdges, upstreamId);
  if (list.length === 0) return;
  const sessionId = get().activeSessionId;
  if (!sessionId || get().sessionLoading) { get().showToast(t("pickNode.toast.notReady"), true); return; }
  get().recordGraphHistory("pick-node-rebind");
  for (const entry of list) await choosePickItemImpl(entry.id, entry.index, set, get, false);
  if (get().activeSessionId !== sessionId) return;
  const left = new Set(stalePicksOf(get().graphNodes, get().graphEdges, upstreamId).map((entry) => entry.id));
  const done = list.filter((entry) => !left.has(entry.id)).length;
  get().showToast(done === list.length ? t("pickNode.toast.reboundAll", { count: done }) : t("pickNode.toast.reboundSome", { done, count: list.length }), done < list.length);
}

function bind(set: StoreSet, get: StoreGet, id: string, upstream: PickUpstream, candidate: PickCandidate, record: boolean): void {
  if (record) get().recordGraphHistory("pick-node-choose");
  writePick(set, get, id, { pickIndex: candidate.index, pickBinding: bindingFor(upstream, candidate) });
  get().scheduleGraphSave();
}

async function promoteAndBind(id: string, upstream: PickUpstream, candidate: PickCandidate, sessionId: string, set: StoreSet, get: StoreGet, record: boolean): Promise<void> {
  // The cut-outs were made from one picture of the library, which the result remembers; a result that is not finished has no such picture to copy from.
  const upstreamNode = nodeOf(get, upstream.nodeId);
  const source = upstreamNode ? splitStateOf(upstreamNode.data, "cloud-segment").source : null;
  if (upstream.state !== "ready") return;
  if (!source) { get().showToast(t("pickNode.toast.noSourcePicture"), true); return; }
  promoting.add(id);
  try {
    writePick(set, get, id, { pendingPhase: "promote", pendingStartedAt: Date.now() });
    const promoted = await promoteSegmentFile({ source: source.filename, file: candidate.filename, sessionId });
    if (get().activeSessionId !== sessionId || !nodeOf(get, id)) return;
    // The answer binds only when the pick still reads the same result: the same upstream node, the same item, the copy of that very cut-out. A result that was
    // replaced, a pick that was rewired or a graph that was changed meanwhile drops it (the copy stays in the library: it is the same file for the same cut-out).
    const now = upstreamOf(get, id);
    const current = now?.candidates.find((entry) => entry.index === candidate.index);
    if (!now || now.nodeId !== upstream.nodeId || now.state !== "ready" || !current || current.file !== promoted.filename) { writePick(set, get, id, {}); return; }
    // The undo snapshot is taken of the pick as it stood before the choice: with the copy still marked as under way it would be restored as a node that
    // waits for a copy no one is making (a split node is protected from that by holdsSplit in nodeHistory.ts, a pick node has no such guard).
    writePick(set, get, id, {});
    if (record) get().recordGraphHistory("pick-node-choose");
    writePick(set, get, id, { pickIndex: current.index, pickBinding: bindingFor(now, current) });
    get().addHistoryItem({ image: promoted.url, url: promoted.url, thumb: promoted.url, filename: promoted.filename, mediaType: "image", providerUrl: null, provider: "cloud",
      format: "png", createdAt: Date.now(), sessionId });
    get().scheduleGraphSave();
  } catch {
    if (get().activeSessionId === sessionId && nodeOf(get, id)) { writePick(set, get, id, {}); get().showToast(t("pickNode.fail.promote"), true); }
  } finally { promoting.delete(id); }
}
