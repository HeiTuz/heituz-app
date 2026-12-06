import { t } from "../i18n";
import { promoteSegmentFile } from "../lib/api-segments";
import { SEGMENTS_WAITING, segmentsSession, type SegmentView } from "../lib/segments";
import { segmentNodeFailureText, type SegmentNodeLocalCode } from "../lib/segmentNodeMessages";
import {
  isSegmentNodeLike, pickIsAvailable, promotedSegmentNameOf, reconciledPick, segmentHashOfItems, splitInFlight, splitItemsOfSegments, splitSourceOf, splitStateOf,
  type SplitNodeState, type SplitSource,
} from "../lib/splitNode";
import type { StoreGet, StoreSet } from "./storeFalVideoJob";
import { nodeOf, withState, writeSplit } from "./storeSplitNodeImpl";

/**
 * A segment node's own run (the cloud segmenter). The image run engine never plans it: its one request is the segments panel's, through the same session
 * (`segmentsSession`: a read of what exists, a start only when nothing does, a poll of what is running). What the node adds is where that request is kept and
 * what comes of it:
 *
 *   - the state (`submitting`, `running`, then the result) is written on the node and saved with the graph, so a graph that is opened again knows a segmentation
 *     was under way. It then reads the cloud's answer (GET) and NEVER sends it again: a segmentation counts against an hourly allowance, and the server
 *     forgets a job it was running when it restarts, so a lost one is shown as lost and the user runs it again on purpose.
 *   - the result is the list of cut-outs, each a file in the library's `segments/` folder. They are shown and saved, but a node's output is one flat library file,
 *     so a cut-out is copied (free, local, a name made of the source's hash and the cut-out's index) when the user picks it, and that copy is what the node hands on.
 */

/** The runs this page is watching, by node: the way out of the watch. A node the page is not watching has nothing of its own going on here. */
const watching = new Map<string, { apply(view: SegmentView, force?: boolean): void }>();
/** Nodes whose run was just clicked and are being started, and nodes copying a cut-out. */
const starting = new Set<string>();
const promoting = new Set<string>();

const ENGINE = "cloud-segment" as const;
const stateOf = (get: StoreGet, id: string): SplitNodeState => splitStateOf(nodeOf(get, id)?.data, ENGINE);
const sourceCode = (reason: Extract<SplitSource, { ok: false }>["reason"]): SegmentNodeLocalCode =>
  reason === "noSource" ? "NODE_SOURCE_NONE" : reason === "sourceEmpty" ? "NODE_SOURCE_EMPTY" : "NODE_SOURCE_UNSUPPORTED";

/** What the node shows after a refusal before anything was started: any earlier result is still there, and the reason with it. */
function refuse(set: StoreSet, get: StoreGet, id: string, code: SegmentNodeLocalCode, previous: SplitNodeState): void {
  writeSplit(set, get, id, withState(previous, "failed", { code }));
  get().showToast(segmentNodeFailureText(code), true);
}

/** The segmentation is over without a result (failed, signed out, lost): the node says so and keeps the result of the picture it had before, if the picture is the same. */
function ended(id: string, state: "failed" | "signedOut", code: string | null, sessionId: string | null, set: StoreSet, get: StoreGet): void {
  if (get().activeSessionId !== sessionId || !nodeOf(get, id)) return;
  writeSplit(set, get, id, withState(stateOf(get, id), state, { code }));
  get().scheduleGraphSave();
  if (state === "failed") get().showToast(segmentNodeFailureText(code), true);
}

/** The cloud's answer is a result: the cut-outs the node keeps, and the pick only if it is still one of them (a result of another picture does not have the old file). */
function settle(id: string, filename: string, view: SegmentView, sessionId: string | null, set: StoreSet, get: StoreGet): void {
  if (get().activeSessionId !== sessionId || !nodeOf(get, id)) return;
  const previous = stateOf(get, id);
  const items = splitItemsOfSegments(view.items);
  const sourceHash = segmentHashOfItems(items);
  const next: SplitNodeState = { ...previous, state: "ready", source: { filename }, items, code: null, ...(sourceHash ? { sourceHash } : {}), pick: null };
  writeSplit(set, get, id, { ...next, pick: previous.pick ? reconciledPick({ ...next, pick: previous.pick }) : null });
  get().scheduleGraphSave();
  void get().flushGraphSave("node-complete").catch(() => get().showToast(t("modal.graphSaveFailed"), true));
}

/**
 * Follows the session's view of one picture for one node, and turns each view into the node's state. `lostOnNone`: the page found the segmentation already
 * recorded on the node, so a cloud that knows nothing of it means the job is gone (the server restarted). A page that started it itself waits for the
 * session's own first answer: `none` is what the read before the start says.
 */
function watch(id: string, filename: string, sessionId: string | null, lostOnNone: boolean, set: StoreSet, get: StoreGet): void {
  let seen: SegmentView | null = null, sawRunning = false;
  let unsubscribe: () => void = () => undefined;
  const stop = () => { unsubscribe(); if (watching.get(id) === handle) watching.delete(id); };
  const apply = (view: SegmentView, force = false) => {
    if (!force && view === seen) return;
    seen = view;
    const split = stateOf(get, id);
    if (!nodeOf(get, id) || get().activeSessionId !== sessionId || !splitInFlight(split)) { stop(); return; }
    switch (view.state) {
      case "running":
        sawRunning = true;
        if (split.state !== "running") writeSplit(set, get, id, withState(split, "running"));
        return;
      case "ready": stop(); settle(id, filename, view, sessionId, set, get); return;
      case "failed": stop(); ended(id, "failed", view.code ?? "SEGMENT_FAILED", sessionId, set, get); return;
      case "signedOut": stop(); ended(id, "signedOut", null, sessionId, set, get); return;
      case "none": if (sawRunning || lostOnNone) { stop(); ended(id, "failed", "NODE_SEGMENT_LOST", sessionId, set, get); } return;
    }
  };
  const handle = { apply };
  unsubscribe = segmentsSession.subscribe(() => apply(segmentsSession.snapshot(filename)));
  watching.set(id, handle);
}

/**
 * Runs one segment node on its own button (never the image run). A segmentation the node already has open is only read again. The cloud request is the session's
 * `start`: it reads first and sends only when the cloud has neither a result nor a running job for this picture, so the same picture is never segmented twice.
 */
export async function runSegmentNodeImpl(id: string, set: StoreSet, get: StoreGet): Promise<void> {
  const node = nodeOf(get, id);
  if (!node || !isSegmentNodeLike(node) || starting.has(id) || watching.has(id) || promoting.has(id)) return;
  const previous = stateOf(get, id);
  if (splitInFlight(previous)) { await checkSegmentNodeImpl(id, set, get); return; }
  const sessionId = get().activeSessionId;
  if (!sessionId || get().sessionLoading) return;
  const source = splitSourceOf(get().graphNodes, get().graphEdges, id);
  if (source.ok === false) { refuse(set, get, id, sourceCode(source.reason), previous); return; }
  starting.add(id);
  try {
    // A result of another picture is not kept while this one is made: nothing of the old picture is shown as the new one's, or handed on from it.
    const same = previous.source?.filename === source.filename;
    writeSplit(set, get, id, withState(same ? previous : { ...previous, items: [], pick: null }, "submitting", { source: { filename: source.filename }, code: null }));
    get().scheduleGraphSave();
    watch(id, source.filename, sessionId, false, set, get);
    // Whether the cloud has anything for this picture is learned by a read. When that very read fails (or finds the page signed out) nothing is known about a
    // job that may be running, so nothing is sent: the node ends as failed or signed out and the next click reads again. A view the session already holds is not
    // a read of this click, so it is left to `start` as the segments panel has it.
    const held = segmentsSession.snapshot(source.filename) !== SEGMENTS_WAITING;
    const answer = await segmentsSession.observe(source.filename, false);
    if (!held && (answer.state === "failed" || answer.state === "signedOut")) { watching.get(id)?.apply(answer, true); return; }
    await segmentsSession.start(source.filename);
    // A start that ended on a result already there publishes nothing after it: its answer is read here.
    watching.get(id)?.apply(segmentsSession.snapshot(source.filename), true);
  } finally { starting.delete(id); }
}

/**
 * Reads a segmentation the node has open again (reads only). A page that is opened on a graph saved while it was running comes here: it asks the cloud what became of it,
 * and never starts it again.
 */
export async function checkSegmentNodeImpl(id: string, set: StoreSet, get: StoreGet): Promise<void> {
  const node = nodeOf(get, id);
  const split = node ? stateOf(get, id) : null;
  if (!node || !split || !splitInFlight(split) || starting.has(id) || watching.has(id) || promoting.has(id)) return;
  const sessionId = get().activeSessionId;
  const filename = split.source?.filename;
  if (!filename) { ended(id, "failed", "NODE_SEGMENT_LOST", sessionId, set, get); return; }
  watch(id, filename, sessionId, true, set, get);
  const view = await segmentsSession.observe(filename, false);
  watching.get(id)?.apply(view, true);
}

/**
 * Hands one cut-out downstream: it is copied into the library as a flat file (once, free, local) and that file becomes the node's output. A failure leaves the pick
 * as it was. The cut-out that is already the pick needs no copy.
 */
export async function pickSegmentItemImpl(id: string, filename: string, set: StoreSet, get: StoreGet): Promise<void> {
  const node = nodeOf(get, id);
  if (!node || !isSegmentNodeLike(node) || starting.has(id) || watching.has(id) || promoting.has(id)) return;
  const split = stateOf(get, id);
  if (splitInFlight(split)) return;
  const sessionId = get().activeSessionId;
  if (!sessionId || get().sessionLoading) { get().showToast(t("pickNode.toast.notReady"), true); return; }
  const item = split.items.find((entry) => entry.filename === filename);
  if (split.state !== "ready" || !item) { get().showToast(t("pickNode.toast.resultGone"), true); return; }
  if (!split.source) { get().showToast(t("pickNode.toast.noSourcePicture"), true); return; }
  if (split.sourceHash && split.pick?.filename === promotedSegmentNameOf(split.sourceHash, item.index)) return;
  promoting.add(id);
  try {
    writeSplit(set, get, id, split, { pendingPhase: "promote", pendingStartedAt: Date.now() });
    const promoted = await promoteSegmentFile({ source: split.source.filename, file: item.filename, sessionId });
    if (get().activeSessionId !== sessionId || !nodeOf(get, id)) return;
    const current = stateOf(get, id);
    // Only the copy of a cut-out of this very result can be the pick: an answer for a result that has been replaced meanwhile is dropped.
    if (current.source?.filename !== split.source.filename || !pickIsAvailable(current, promoted.filename)) { writeSplit(set, get, id, current); return; }
    get().recordGraphHistory("split-pick");
    writeSplit(set, get, id, { ...current, pick: { filename: promoted.filename } });
    get().addHistoryItem({ image: promoted.url, url: promoted.url, thumb: promoted.url, filename: promoted.filename, mediaType: "image", providerUrl: null, provider: "cloud",
      format: "png", createdAt: Date.now(), sessionId });
    get().scheduleGraphSave();
  } catch {
    if (get().activeSessionId === sessionId && nodeOf(get, id)) { writeSplit(set, get, id, stateOf(get, id)); get().showToast(segmentNodeFailureText("NODE_PROMOTE_FAILED"), true); }
  } finally { promoting.delete(id); }
}
