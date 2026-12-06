import { getRunByRequestId, postRunReconcile, type RunView } from "../lib/api-runs";
import { askConfirm } from "../lib/confirmQueue";
import { nodeAnewModel } from "../lib/nodeExecutionConsent";
import type { AnewDialogModel } from "../lib/runPlanDialogModel";
import { isCanceledInDoubt } from "../lib/canceledInDoubt";
import { holdFromRefusal, holdFromRun, type NodeLedgerHold } from "../lib/nodeLedgerHold";
import { stepAsRun } from "../lib/nodeRunPlan";
import { t } from "../i18n";
import type { ClientNodeId } from "../lib/graph";
import { applyLedgerRun } from "./storeLedgerRuns";
import type { AppState, GraphNode } from "./storeTypes";

type StoreSet = (p: Partial<AppState>) => void;
type StoreGet = () => AppState;

/**
 * Nodes whose earlier generation may have been billed and is not known to have finished.
 * Two things can be done with such a node, and only these two:
 *
 *   check again    the server reads - the staged files, and a GET toward the provider for an
 *                  accepted task. It cannot create a generation, so it can be pressed freely.
 *   generate anew  a confirmed decision that names the attempt in doubt. The earlier work may
 *                  have been billed and this one may be billed again; the earlier attempt stays
 *                  in the ledger and, if it finishes later, keeps its own result.
 *
 * There is deliberately no "retry".
 */

const LOOKUP_POLL_MS = 2_000;
const LOOKUP_GIVE_UP_MS = 5 * 60_000;

/**
 * The attempt that now holds the node, when a failure says so: the server refused because an
 * earlier attempt is in doubt (it names it), or this very attempt ended with an unknown outcome (the
 * ledger is asked which attempt that is). Any other failure holds nothing.
 */
export async function holdOfFailure(err: unknown, requestId: string): Promise<NodeLedgerHold | null> {
  const failure = err as { code?: unknown; details?: unknown; outcome?: unknown } | null;
  if (failure?.code === "RUN_STEP_UNCERTAIN") return holdFromRefusal(failure.details);
  // A cancel that came after the request was submitted: the server's answer to the cancel already names the attempt in doubt.
  if (isCanceledInDoubt(err)) {
    const named = err.cancel.holds[0];
    if (named) {
      return { requestId: named.requestId ?? requestId, runId: err.runId, attemptId: named.attemptId, state: "unknown", stage: named.stage ?? null,
        reasonCode: named.reasonCode ?? "CANCELED_AFTER_SUBMIT", reconcilable: named.reconcilable };
    }
  }
  if (failure?.outcome !== "unknown") return null;
  try {
    const run = await getRunByRequestId(requestId);
    return run ? holdFromRun(stepAsRun(run, requestId)) : null;
  } catch {
    return null;
  }
}

const checking = new Set<string>();

function patchNode(set: StoreSet, get: StoreGet, clientId: string, patch: (node: GraphNode) => GraphNode): void {
  set({ graphNodes: get().graphNodes.map((node) => (node.id === clientId ? patch(node) : node)) });
}

const withChecking = (hold: NodeLedgerHold | null | undefined, on: boolean): NodeLedgerHold | null =>
  (hold ? { ...hold, checking: on } : null);

/** Takes what the ledger now says about the node; a run that is still being worked on changes nothing. */
function adopt(set: StoreSet, get: StoreGet, clientId: string, run: RunView | null, requestId: string): void {
  if (!run) return;
  patchNode(set, get, clientId, (node) => applyLedgerRun(node, run, requestId) ?? node);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A lookup the server started in the background is followed until it settles, parks again, or takes too long. */
async function followLookup(set: StoreSet, get: StoreGet, clientId: string, requestId: string): Promise<RunView | null> {
  const deadline = Date.now() + LOOKUP_GIVE_UP_MS;
  let run: RunView | null = null;
  while (Date.now() < deadline) {
    await sleep(LOOKUP_POLL_MS);
    run = await getRunByRequestId(requestId);
    adopt(set, get, clientId, run, requestId);
    const mine = run ? stepAsRun(run, requestId) : null;
    const working = mine !== null && (mine.state === "running" || mine.state === "planned") && !holdFromRun(mine);
    if (!working) break;
  }
  return run;
}

export async function reconcileNodeHoldImpl(clientId: ClientNodeId, set: StoreSet, get: StoreGet): Promise<void> {
  const hold = get().graphNodes.find((node) => node.id === clientId)?.data.ledgerHold;
  if (!hold || checking.has(clientId)) return;
  checking.add(clientId);
  patchNode(set, get, clientId, (node) => ({ ...node, data: { ...node.data, ledgerHold: withChecking(node.data.ledgerHold, true) } }));
  let settled = false;
  try {
    const answer = await postRunReconcile(hold.requestId);
    adopt(set, get, clientId, answer.run, hold.requestId);
    const run = answer.lookupStarted ? await followLookup(set, get, clientId, hold.requestId) : answer.run;
    settled = (run ? stepAsRun(run, hold.requestId).state : null) === "succeeded";
    get().showToast(t(settled ? "node.recheckSettled" : "node.recheckStill"), !settled);
  } catch {
    get().showToast(t("node.recheckFailed"), true);
  } finally {
    checking.delete(clientId);
    patchNode(set, get, clientId, (node) => ({ ...node, data: { ...node.data, ledgerHold: withChecking(node.data.ledgerHold, false) } }));
    if (settled) get().scheduleGraphSave();
  }
}

/**
 * The confirmed "generate anew". Nothing is sent unless the user agrees in the app's dialog, which names the one attempt in
 * doubt and says the earlier work may have been billed. If the hold changed while the dialog was open, what the user saw is
 * no longer what would be sent, so nothing is.
 */
export async function generateNodeAnewImpl(
  clientId: ClientNodeId, get: StoreGet, ask: (model: AnewDialogModel) => Promise<boolean> = askConfirm,
): Promise<void> {
  const node = get().graphNodes.find((candidate) => candidate.id === clientId);
  const hold = node?.data.ledgerHold;
  if (!node || !hold || hold.checking) return;
  if (!await ask(nodeAnewModel(node, hold.attemptId, get()))) return;
  if (get().graphNodes.find((candidate) => candidate.id === clientId)?.data.ledgerHold?.attemptId !== hold.attemptId) {
    get().showToast(t("hold.changedWhileAsking"), true);
    return;
  }
  await get().runGenerateNodeInPlace(clientId, { supersedesAttemptId: hold.attemptId });
}
