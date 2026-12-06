import { planNodeRun, type PlanSubmission } from "../lib/api-runs";
import { dirtyMarks, hasResult, MAX_PREVIEW_TARGETS, previewNodeData, previewScope, previewTargets, type TargetVerdict } from "../lib/dirtyPreview";
import { upstreamNodeIds } from "../lib/nodeRunPlan";
import { useDirtyPreviewStore } from "./dirtyPreviewStore";
import { useMpwStore } from "./mpwStore";
import { nodeInputsOf, runSettingsOf } from "./storeRunContext";
import type { AppState } from "./storeTypes";

/**
 * The "changed" marks. After a graph is saved, a setting a run is made with changes, a session opens or a run ends, and things have
 * been quiet for a moment, the server is asked what a run of only what changed would do (a dry run: nothing is stored and no
 * provider is called). The nodes it would run again, that already have a result, wear a mark. At most one dry run is on its way at
 * any time: a question that arrives while one is out is answered after it.
 *
 * A dry run that fails leaves its nodes marked "not checked" rather than unmarked: a missing mark would say "nothing changed".
 */

type StoreGet = () => AppState;

/** How long the graph has to stay saved and untouched before the server is asked. */
export const PREVIEW_IDLE_MS = 1500;

let timer: ReturnType<typeof setTimeout> | null = null;
let busy = false;
let askedAgain = false;
let seq = 0;
let lastSignature = "";

/** The preview waits while a run is under way: its own nodes change on every step, and the run ends with a save that asks again. */
function runIsBusy(state: AppState): boolean {
  return Boolean(state.nodeRunPlan) || state.nodeBatchRunning || state.sessionLoading
    || state.graphNodes.some((node) => node.data.status === "pending" || node.data.status === "reconciling");
}

/** The panel values and prompt-writer preferences a dry run is made with: they stand in for what a node does not carry itself. */
function settingsOf(state: AppState) {
  const prefs = useMpwStore.getState();
  return runSettingsOf(state, { engine: prefs.engine, models: { ...prefs.models } }, state.getResolvedSize());
}

/** What the answer depends on: the nodes (without where they sit), their edges and the settings. Moving a node asks nothing. */
function signatureOf(state: AppState): string {
  return JSON.stringify([state.activeSessionId, state.graphNodes.map((node) => [node.id, node.type, previewNodeData(node.data)]), state.graphEdges, settingsOf(state)]);
}

async function askTarget(state: AppState, sessionId: string, graphVersion: number, target: string): Promise<TargetVerdict> {
  const scope = previewScope(state.graphNodes, state.graphEdges, target);
  const submission: PlanSubmission = {
    sessionId, graphVersion, targets: [target], mode: "dirty", requestId: `dp_${Date.now().toString(36)}_${++seq}`,
    // The target is judged too: with `if-same-input` a target whose inputs are the ones of an earlier result takes it, so it is not "changed".
    reuse: "if-same-input",
    settings: settingsOf(state),
    nodeInputs: nodeInputsOf(state.graphNodes, [target, ...upstreamNodeIds(state.graphNodes, state.graphEdges, target)]),
  };
  try {
    return { scope, plan: await planNodeRun(submission) };
  } catch {
    // The mark for these nodes is "not checked"; the user is not interrupted by a background question.
    return { scope, plan: null };
  }
}

/** Asks the server about the graph as it stands and publishes the marks. Exported for tests; the app calls `scheduleDirtyPreview`. */
export async function runDirtyPreview(get: StoreGet): Promise<void> {
  if (busy) { askedAgain = true; return; }
  const state = get();
  const sessionId = state.activeSessionId;
  const graphVersion = state.activeSessionGraphVersion;
  if (!sessionId || graphVersion == null || state.uiMode !== "node" || runIsBusy(state)) return;
  const signature = signatureOf(state);
  const known = useDirtyPreviewStore.getState();
  if (signature === lastSignature && known.sessionId === sessionId) return;
  if (!state.graphNodes.some(hasResult)) {
    lastSignature = signature;
    useDirtyPreviewStore.setState({ sessionId, marks: {} });
    return;
  }
  busy = true;
  try {
    const targets = previewTargets(state.graphNodes, state.graphEdges);
    const verdicts: TargetVerdict[] = [];
    for (const target of targets.slice(0, MAX_PREVIEW_TARGETS)) verdicts.push(await askTarget(state, sessionId, graphVersion, target));
    for (const target of targets.slice(MAX_PREVIEW_TARGETS)) verdicts.push({ scope: previewScope(state.graphNodes, state.graphEdges, target), plan: null });
    const now = get();
    // The graph moved on while the server was asked: these marks are about a graph that is gone. The save that moved it asks again.
    if (now.activeSessionId !== sessionId || now.activeSessionGraphVersion !== graphVersion) return;
    // A question that could not be answered is asked again by the next save, even if nothing else changed.
    lastSignature = verdicts.every((verdict) => verdict.plan) ? signature : "";
    useDirtyPreviewStore.setState({ sessionId, marks: dirtyMarks(state.graphNodes, verdicts) });
  } finally {
    busy = false;
    if (askedAgain) { askedAgain = false; scheduleDirtyPreview(get); }
  }
}

/** Called after a graph save went through, or when something a question depends on changed: asks once things have been quiet for `PREVIEW_IDLE_MS`. */
export function scheduleDirtyPreview(get: StoreGet): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void runDirtyPreview(get); }, PREVIEW_IDLE_MS);
}

/**
 * What can make a question newly askable or newly different without a graph save: the session and whether it is loaded, whether this
 * is the node screen, whether a run is under way, and the settings a dry run is made with (the panel values and the prompt writer).
 */
function watchKeyOf(state: AppState): string {
  return JSON.stringify([state.activeSessionId, state.activeSessionGraphVersion == null, state.uiMode === "node", runIsBusy(state), settingsOf(state)]);
}

/**
 * Keeps the marks current between saves: a panel or prompt-writer setting that changes, a session that opens, a run that ends and a
 * return to the node screen all ask again (the question is dropped if the graph has not changed, see `runDirtyPreview`). Returns the
 * function that stops watching. Asks once at the start, so a canvas that opens on a session with results gets its marks.
 */
export function watchDirtyPreview(store: { getState: () => AppState; subscribe: (listener: () => void) => () => void }): () => void {
  let key = watchKeyOf(store.getState());
  const onChange = () => {
    const next = watchKeyOf(store.getState());
    if (next === key) return;
    key = next;
    scheduleDirtyPreview(store.getState);
  };
  const stopApp = store.subscribe(onChange);
  const stopMpw = useMpwStore.subscribe(onChange);
  scheduleDirtyPreview(store.getState);
  return () => { stopApp(); stopMpw(); };
}

/** For tests: forget the timer, the busy flag and what was last asked. */
export function resetDirtyPreviewForTests(): void {
  if (timer) clearTimeout(timer);
  timer = null; busy = false; askedAgain = false; lastSignature = "";
  useDirtyPreviewStore.setState({ sessionId: null, marks: {} });
}
