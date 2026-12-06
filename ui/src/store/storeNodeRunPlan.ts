import { getRunByRequestId, offlineRunAccounts, planNodeRun, postRunCancel, submitNodeRun, type PlanSubmission, type RunPlanView, type RunView } from "../lib/api-runs";
import { askPlanConfirm } from "../lib/confirmQueue";
import { readCreditContext } from "../hooks/useCreditPlan";
import { planSpendsCredits } from "../lib/creditPlanModel";
import { handleError } from "../lib/errorHandler";
import { deriveParentServerNodeIds } from "../lib/nodeGraph";
import { upstreamNodeIds, runIsMoving, runNeedsCloudConsent, stepOutcome } from "../lib/nodeRunPlan";
import { openCloudConsent } from "../lib/cloudConsentPrompt";
import { isDontAsked, rememberDontAsk } from "../lib/planDontAsk";
import { markCreditsBilled } from "../lib/policyRefusal";
import { isUnclearSubmitError, submissionNeverArrived } from "../lib/runSubmissionGuard";
import { planDialogModel, type PlanDialogModel, type PlanDialogOutcome, type PlanRowKind } from "../lib/runPlanDialogModel";
import { isTextSaveNode, promptNodeKind } from "../lib/workflowPrompt";
import { isDirectRunNode, isPickNode, isSplitNode } from "../lib/splitNodeKind";
import { isVideoNode } from "../lib/videoNodeKind";
import { nodeDisplayName } from "../lib/nodeDisplayName";
import { requestNodeFocus } from "./storeGraphNodeFocus";
import { nodeWordsOf, workflowText } from "../i18n/uiWorkflow";
import { t } from "../i18n";
import { useMpwStore } from "./mpwStore";
import { runSettingsOf, nodeInputsOf } from "./storeRunContext";
import { patchPromptNodes } from "./storeRunResults";
import { collectElementInputs } from "../lib/nodeElementInputs";
import { stylingRunBlock } from "../lib/stylingProblems";
import { applyLedgerRun } from "./storeLedgerRuns";
import type { AppState, GraphNode, ImageNodeData } from "./storeTypes";

/**
 * "Run up to this node" (upstream) and "run what changed" (dirty).
 *
 * The app resolves a request for every generation node the target depends on (prompt after MPW, options,
 * references: those come from state the server does not have) and asks the server for the plan first. The
 * server decides what runs, what takes an earlier result and what is left alone, and what it may cost; the
 * user confirms that plan, and only that plan is started (the plan hash goes back with the submission). The
 * run is then followed in the ledger: each node takes the verdict of its own step as it arrives. Nothing here
 * resubmits anything; a failed or doubtful step ends its part of the run and the user decides what next.
 */

type StoreSet = (p: Partial<AppState>) => void;
type StoreGet = () => AppState;
/** targets: more final image nodes planned with the clicked one in one upstream run (their shared steps run once). */
type NodePlanOptions = { insideBatch?: boolean; sizeOverride?: string; supersedesAttemptId?: string; count?: number; retrySlots?: number[]; forceConfirm?: boolean; targets?: readonly string[]; reuse?: "never" | "if-same-input"; upstreamReuse?: "never" | "if-same-input" };
export type PlanRunMode = "upstream" | "dirty";

const POLL_MS = 1000;
const FOLLOW_GIVE_UP_MS = 2 * 60 * 60_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function patchNodes(set: StoreSet, get: StoreGet, change: (node: GraphNode) => GraphNode | null, only?: ReadonlySet<string>): void {
  set({ graphNodes: get().graphNodes.map((node) => (only && !only.has(node.id) ? node : (change(node) ?? node))) });
}

/** The name a person reads for a node of the plan (lib/nodeDisplayName): never the node's id. */
function nodeLabel(clicked: AppState, id: string): string {
  return nodeDisplayName({ nodes: clicked.graphNodes, edges: clicked.graphEdges }, id, nodeWordsOf(clicked.locale)) || workflowText(clicked.locale, "kindOther");
}

/** A missing element blocks the run, and the toast names it (the engine reads the elements itself, as they are when it runs). */
function missingElementToast(clicked: AppState, ids: string[], get: StoreGet): boolean {
  const missing = collectElementInputs(clicked.graphNodes, clicked.graphEdges, ids).find((input) => input.missing);
  if (!missing) return false;
  get().showToast(t("node.elementMissing", { name: missing.name }), true);
  return true;
}

/** A styling node that cannot run blocks the run before the plan: the toast names what to fix (the engine refuses the same, before billing). */
function stylingProblemToast(clicked: AppState, ids: string[], get: StoreGet): boolean {
  const block = stylingRunBlock(clicked.graphNodes, clicked.graphEdges, ids);
  if (!block) return false;
  get().showToast(t(`styling.problem.${block.problem}`), true);
  return true;
}

/** What a node left alone by the plan is, for the row that says so (the plan names only its id). */
function kindOfNode(nodes: GraphNode[], id: string): PlanRowKind | null {
  const node = nodes.find((candidate) => candidate.id === id);
  if (!node) return null;
  const prompt = promptNodeKind(node);
  return prompt === "mpw" ? "mpw" : prompt === null ? "image" : null;
}

/** Nodes the ledger holds because an earlier attempt of theirs may have been billed and its outcome is not known (I1): a step for one of them cannot be confirmed. */
function heldNodeIdsOf(nodes: readonly GraphNode[]): string[] {
  return nodes.filter((node) => node.data.ledgerHold).map((node) => node.id);
}

/**
 * The user's answer to the plan, from the app's dialog: what they confirmed (the spend ceiling, "don't ask again"), or null for
 * no. A plan the user asked not to be asked about again while the app is open is confirmed without the dialog; the key names the
 * lanes that run, so a different setup asks again. A plan with a step for a held node is not confirmed at all: the dialog offers
 * the way to what needs a check instead of a run button.
 */
async function confirmPlan(plan: RunPlanView, mode: PlanRunMode, clicked: AppState,
  ask: (model: PlanDialogModel) => Promise<PlanDialogOutcome | null>, forceConfirm = false): Promise<PlanDialogOutcome | null> {
  const nodes = clicked.graphNodes;
  const credit = planSpendsCredits(plan) ? await readCreditContext() : {};
  const model = planDialogModel(plan, { ...credit, lead: mode, labelOf: (id) => nodeLabel(clicked, id), kindOf: (id) => kindOfNode(nodes, id), heldNodeIds: heldNodeIdsOf(nodes) });
  // A forced confirm (a per-cell retry) always shows the dialog: "don't ask again" is bypassed and not remembered.
  if (!forceConfirm && isDontAsked(model.dontAskKey)) return { spendCap: null, dontAsk: true };
  const outcome = await ask(model);
  if (!forceConfirm && outcome?.dontAsk && model.dontAskKey) rememberDontAsk(model.dontAskKey);
  return outcome;
}

/** `plan` is the one the user confirmed, when there is one: a refusal of a run that spends credits carries the credits notice. */
function planError(get: StoreGet, error: unknown, plan: RunPlanView | null = null): void {
  const credits = plan?.steps.some((step) => step.disposition === "run" && step.lane.billing === "credits") ?? false;
  handleError(markCreditsBilled(error, credits ? "credits" : null), get());
}

/** A node asked for n images has n steps; the node follows the first (the run's own request), the others are stored results. */
const firstStepPerNode = <T extends { readonly nodeId: string }>(steps: readonly T[]): T[] =>
  steps.filter((step, index) => steps.findIndex((other) => other.nodeId === step.nodeId) === index);

/** The node of every step takes what the ledger says about that step; a step still working changes nothing. */
function applyRun(set: StoreSet, get: StoreGet, run: RunView, owned: ReadonlyMap<string, string>): void {
  patchPromptNodes(set, get, run);
  const steps = new Map(firstStepPerNode(run.steps.filter((step) => step.nodeType === "image.generate")).map((step) => [step.nodeId, step] as const));
  patchNodes(set, get, (node) => {
    const step = steps.get(node.id);
    const jobId = owned.get(node.id);
    if (!step || !jobId || step.requestId !== jobId) return null;
    const current = node.data.pendingRequestId ?? node.data.recoveryRequestId;
    if (current !== jobId) return null;
    return applyLedgerRun(node, run, jobId);
  });
}

/** The nodes a plan has a generation step for, with the request id of the first step of each (the one the node follows). */
type PlannedSteps = { readonly requestId: string; readonly steps: readonly { readonly nodeId: string; readonly nodeType: string; readonly requestId: string | null }[] };
const ownedOf = (plan: PlannedSteps): Map<string, string> =>
  new Map(firstStepPerNode(plan.steps.filter((step) => step.nodeType === "image.generate" && step.requestId)).map((step) => [step.nodeId, step.requestId!] as const));

function markPending(set: StoreSet, get: StoreGet, plan: PlannedSteps, retrySlots?: number[]): Map<string, string> {
  const owned = ownedOf(plan);
  const startedAt = Date.now();
  const bySlot = new Map((retrySlots ?? []).map((slot) => [slot, true] as const));
  patchNodes(set, get, (node) => {
    const jobId = owned.get(node.id);
    if (!jobId) return null;
    if (retrySlots?.length) {
      // A per-cell retry keeps the cells it shows: only the retried slots go back to working, and the run is
      // remembered so its steps can be merged back into the cells when the ledger answers.
      const cells = (node.data.batchCells ?? []).map((cell) => (bySlot.has(cell.slot)
        ? { ...cell, state: "working" as const, reasonCode: null, reason: null } : cell));
      return { ...node, data: { ...node.data, status: "pending", pendingRequestId: jobId, recoveryRequestId: jobId,
        pendingPhase: "queued", pendingStartedAt: startedAt, partialImageUrl: null, batchCells: cells,
        batchRetry: { requestId: plan.requestId, slots: [...retrySlots] }, error: undefined, errorInfo: null, ledgerHold: null, runSubmission: null } };
    }
    return { ...node, data: { ...node.data, status: "pending", pendingRequestId: jobId, recoveryRequestId: jobId,
      pendingPhase: "queued", pendingStartedAt: startedAt, partialImageUrl: null, batchImages: undefined,
      batchCells: undefined, batchRetry: null, batchTotal: node.data.n ?? 1, error: undefined, errorInfo: null, ledgerHold: null, runSubmission: null } };
  });
  return owned;
}

type NodeBeforeSubmit = Pick<ImageNodeData, "recoveryRequestId" | "batchRetry" | "runSubmission">;

/**
 * Written to the nodes of a plan just before it is submitted. If the answer to the submission is lost, the node still holds
 * the id of what was sent (`recoveryRequestId`), the retry's slot mapping (`batchRetry`) and the fact that the server may have
 * taken it (`runSubmission`), so the ledger can be asked by that id and the same work is not sent a second time. Returns what
 * the nodes held before, for a submission that is refused outright.
 */
function guardSubmission(set: StoreSet, get: StoreGet, plan: PlannedSteps, retrySlots?: number[]): Map<string, NodeBeforeSubmit> {
  const owned = ownedOf(plan);
  const before = new Map<string, NodeBeforeSubmit>();
  const at = Date.now();
  patchNodes(set, get, (node) => {
    const jobId = owned.get(node.id);
    if (!jobId) return null;
    before.set(node.id, { recoveryRequestId: node.data.recoveryRequestId, batchRetry: node.data.batchRetry, runSubmission: node.data.runSubmission });
    return { ...node, data: { ...node.data, recoveryRequestId: jobId, runSubmission: { requestId: plan.requestId, at },
      ...(retrySlots?.length ? { batchRetry: { requestId: plan.requestId, slots: [...retrySlots] } } : {}) } };
  });
  return before;
}

/** The server refused the submission outright: the nodes go back to what they held before it. */
function undoGuard(set: StoreSet, get: StoreGet, requestId: string, before: ReadonlyMap<string, NodeBeforeSubmit>): void {
  patchNodes(set, get, (node) => {
    const held = before.get(node.id);
    if (!held || node.data.runSubmission?.requestId !== requestId) return null;
    return { ...node, data: { ...node.data, ...held } };
  });
}

/** The ledger knows the request (`found`) or has had it long enough to be sure it never arrived: the guard has done its work. */
function dropGuard(set: StoreSet, get: StoreGet, requestId: string, found: boolean): void {
  patchNodes(set, get, (node) => {
    if (node.data.runSubmission?.requestId !== requestId) return null;
    if (found) return { ...node, data: { ...node.data, runSubmission: null } };
    // Never received: nothing was sent, so the id and the retry mapping written for it mean nothing.
    return { ...node, data: { ...node.data, runSubmission: null, recoveryRequestId: null,
      batchRetry: node.data.batchRetry?.requestId === requestId ? null : node.data.batchRetry } };
  });
}

/**
 * Follows the run in the ledger until it ends. If the user moves to another session the nodes of this one are left
 * as they are (pending, with the step's request id): opening the session again asks the ledger and restores them.
 */
async function follow(set: StoreSet, get: StoreGet, sessionId: string, requestId: string, owned: ReadonlyMap<string, string>): Promise<RunView | null> {
  let last: RunView | null = null;
  const deadline = Date.now() + FOLLOW_GIVE_UP_MS;
  while (Date.now() < deadline && get().activeSessionId === sessionId) {
    const run = await getRunByRequestId(requestId).catch(() => null);
    if (run) {
      last = run;
      if (get().activeSessionId === sessionId) applyRun(set, get, run, owned);
      if (!runIsMoving(run)) return run;
    }
    await sleep(POLL_MS);
  }
  return last;
}

/**
 * The node a run that ended is shown at: the first one that failed (or could not be confirmed), else the last one that made something (the
 * final step of a run is the one the person asked for). The canvas decides whether to go there (not when the person has just moved it).
 */
function focusAfterRun(run: RunView): void {
  const generated = run.steps.filter((step) => step.nodeType === "image.generate");
  const problem = generated.find((step) => ["failed", "dismissed", "doubt"].includes(stepOutcome(step)));
  if (problem) { requestNodeFocus(problem.nodeId, "error"); return; }
  const done = generated.filter((step) => stepOutcome(step) === "done").at(-1);
  if (done && run.state !== "canceled") requestNodeFocus(done.nodeId, "done");
}

function finishToast(get: StoreGet, run: RunView): void {
  focusAfterRun(run);
  if (runNeedsCloudConsent(run)) openCloudConsent();
  const count = (outcome: string) => run.steps.filter((step) => stepOutcome(step) === outcome).length;
  const done = count("done"), failed = count("failed") + count("dismissed"), skipped = count("skipped"), doubt = count("doubt");
  if (doubt > 0) get().showToast(t("nodeRun.blocked", { done, doubt, skipped }), true);
  else if (run.state === "succeeded") get().showToast(t("nodeRun.finished", { done, total: run.steps.length }));
  else if (run.state === "canceled") get().showToast(t("nodeRun.canceled"), true);
  else get().showToast(t("nodeRun.partial", { done, failed, skipped }), true);
}

type Settled = "clear" | "blocked" | "followed";
const RESETTLE_MS = 5_000;
const RESETTLE_MAX = 20;
let resettleTimer: ReturnType<typeof setTimeout> | null = null;
let resettleCount = 0;

const guardedIdsOf = (nodes: readonly GraphNode[]): string[] => nodes.filter((node) => node.data.runSubmission).map((node) => node.id);

/**
 * Asks the ledger about every run whose submission was lost for the given nodes, and takes its word: a run it knows is followed
 * (nothing is sent again), a request it does not know yet keeps the nodes blocked, and one it has not known for the whole grace
 * period never arrived, so the nodes are free again. A ledger that cannot be asked keeps them blocked. The caller owns `nodeRunPlan`.
 */
async function settleGuards(set: StoreSet, get: StoreGet, sessionId: string, ids: readonly string[], quiet = false): Promise<Settled> {
  const guards = new Map<string, number>();
  for (const node of get().graphNodes) {
    const guard = node.data.runSubmission;
    if (guard && ids.includes(node.id)) guards.set(guard.requestId, Math.min(guards.get(guard.requestId) ?? guard.at, guard.at));
  }
  if (!guards.size) return "clear";
  let waiting = false, followed = false;
  for (const [requestId, at] of guards) {
    const run = await getRunByRequestId(requestId).catch(() => undefined);
    if (get().activeSessionId !== sessionId) return "blocked";
    if (run === undefined) { waiting = true; continue; }
    if (run) {
      // The ledger has it: the nodes wait for it like for any run they started (so nothing else is sent for them), and it is followed.
      const slots = get().graphNodes.find((node) => node.data.runSubmission?.requestId === requestId && node.data.batchRetry?.requestId === requestId)?.data.batchRetry?.slots;
      const owned = markPending(set, get, run, slots);
      dropGuard(set, get, requestId, true);
      followed = true;
      const target = run.steps.find((step) => step.requestId === run.requestId && step.nodeType === "image.generate")?.nodeId ?? "";
      set({ nodeRunPlan: { requestId: run.requestId, target, mode: run.mode === "dirty" ? "dirty" : "upstream", stopping: false } });
      const last = await follow(set, get, sessionId, run.requestId, owned);
      if (last && !runIsMoving(last)) finishToast(get, last);
    } else if (submissionNeverArrived(at, Date.now())) dropGuard(set, get, requestId, false);
    else waiting = true;
  }
  if (waiting) {
    if (!quiet) get().showToast(t("nodeRun.submissionUnconfirmed"), true);
    scheduleResettle(set, get);
    return "blocked";
  }
  return followed ? "followed" : "clear";
}

/** Checks the lost submissions again in a moment, so a node is not left blocked until the user presses something. */
function scheduleResettle(set: StoreSet, get: StoreGet): void {
  if (resettleTimer !== null || resettleCount >= RESETTLE_MAX) return;
  resettleCount += 1;
  resettleTimer = setTimeout(() => {
    resettleTimer = null;
    void settleRunSubmissions(set, get, true).then((settled) => { if (settled === "clear" || settled === "followed") resettleCount = 0; });
  }, RESETTLE_MS);
}

/** Settles every lost submission of the open session. Nothing is submitted; it reads the ledger and follows what it finds. */
export async function settleRunSubmissions(set: StoreSet, get: StoreGet, quiet = false): Promise<Settled> {
  const sessionId = get().activeSessionId;
  const ids = guardedIdsOf(get().graphNodes);
  if (!sessionId || !ids.length) return "clear";
  if (get().nodeRunPlan) { scheduleResettle(set, get); return "blocked"; }
  set({ nodeRunPlan: { requestId: "", target: "", mode: "upstream", stopping: false } });
  try {
    return await settleGuards(set, get, sessionId, ids, quiet);
  } finally {
    set({ nodeRunPlan: null });
    if (get().activeSessionId === sessionId) get().scheduleGraphSave();
  }
}

export async function runNodePlanImpl(
  clientId: string, mode: PlanRunMode, set: StoreSet, get: StoreGet,
  ask: (model: PlanDialogModel) => Promise<PlanDialogOutcome | null> = askPlanConfirm, options: NodePlanOptions = {},
): Promise<boolean> {
  if (get().nodeRunPlan || (get().nodeBatchRunning && !options.insideBatch)) return false;
  const repaired = deriveParentServerNodeIds(get().graphNodes, get().graphEdges);
  if (repaired.some((node, index) => node !== get().graphNodes[index])) set({ graphNodes: repaired });
  const resolvedSize = options.sizeOverride ?? get().getResolvedSize();
  const clicked: AppState = { ...get(), graphNodes: structuredClone(repaired), graphEdges: structuredClone(get().graphEdges), getResolvedSize: () => resolvedSize };
  const target = clicked.graphNodes.find((node) => node.id === clientId);
  const sessionId = clicked.activeSessionId;
  // A video node has its own run button; the image run engine would not plan it, so say so instead of doing nothing.
  if (target && isVideoNode(target)) { get().showToast(t("videoNode.toast.ownButton"), true); return false; }
  if (target && isSplitNode(target)) { get().showToast(t("splitNode.toast.ownButton"), true); return false; }
  // A pick node makes nothing: there is no run to start from it, only a choice to make on the node.
  if (target && isPickNode(target)) { get().showToast(t("pickNode.toast.noRun"), true); return false; }
  if (!target || promptNodeKind(target) || target.type === "elementReferenceNode" || target.type === "imageSaveNode" || isTextSaveNode(target) || !sessionId) return false;
  const targets = [clientId, ...new Set((options.targets ?? []).filter((id) => id !== clientId))];
  // The extra targets are image nodes (a video node reads them); the run takes 8 targets at most (shared/run/schema.ts).
  const imageNode = (id: string) => { const node = clicked.graphNodes.find((entry) => entry.id === id); return node?.type === "imageNode" && !isDirectRunNode(node); };
  if (targets.length > 8 || !targets.slice(1).every(imageNode) || (targets.length > 1 && mode !== "upstream")) return false;
  set({ nodeRunPlan: { requestId: "", target: clientId, mode, stopping: false } });
  let started = false;
  let planned: RunPlanView | null = null;
  let lost = false;
  let before: Map<string, NodeBeforeSubmit> | null = null;
  let accepted: RunPlanView | null = null;
  let succeeded = false;
  try {
    const ids = [...new Set(targets.flatMap((id) => [...upstreamNodeIds(clicked.graphNodes, clicked.graphEdges, id), id]))];
    if (missingElementToast(clicked, ids, get) || stylingProblemToast(clicked, ids, get)) return false;
    // A run of these nodes whose answer was lost may be in the ledger: that is asked first, and nothing new is sent while it is open.
    if (await settleGuards(set, get, sessionId, ids) !== "clear") { started = true; return false; }
    get().scheduleGraphSave();
    await get().flushGraphSave("manual");
    const graphVersion = get().activeSessionGraphVersion;
    if (graphVersion == null || get().activeSessionId !== sessionId) { get().showToast(t("modal.graphSaveFailed"), true); return false; }
    const requestId = `np_${clientId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const prefs = useMpwStore.getState();
    const submission: PlanSubmission = { sessionId, graphVersion, targets, mode, requestId, ...(options.reuse ? { reuse: options.reuse } : {}),
      ...(options.upstreamReuse ? { upstreamReuse: options.upstreamReuse } : {}), ...(options.supersedesAttemptId ? { supersedesAttemptId: options.supersedesAttemptId } : {}),
      ...(options.count != null ? { count: options.count, ...(options.retrySlots?.length === options.count ? { slots: [...options.retrySlots] } : {}) } : {}),
      settings: runSettingsOf(clicked, { engine: prefs.engine, models: { ...prefs.models } }, resolvedSize, target), nodeInputs: nodeInputsOf(clicked.graphNodes, ids) };
    const plan = await planNodeRun(submission);
    planned = plan;
    const outcome = await confirmPlan(plan, mode, clicked, ask, options.forceConfirm);
    if (!outcome) return false;
    // The nodes hold what was sent before it is sent, so an answer that never comes back cannot make the next press a new request.
    before = get().activeSessionId === sessionId ? guardSubmission(set, get, plan, options.retrySlots) : null;
    started = true;
    const answer = await submitNodeRun({ ...submission, expectedPlanHash: plan.planHash, ...(outcome.spendCap === null ? {} : { spendCap: outcome.spendCap }) });
    // An answer with no steps is one the app could not read: the run may still have been taken.
    if (!Array.isArray(answer?.steps)) throw new TypeError("The answer to the submission could not be read");
    accepted = answer;
    // The user may have moved to another session while the plan was shown. The run goes on on the server; the nodes of
    // this session are matched to it by their step ids when the session is opened again.
    if (get().activeSessionId !== sessionId) return false;
    const owned = markPending(set, get, accepted, options.retrySlots);
    set({ nodeRunPlan: { requestId, target: clientId, mode, stopping: false } });
    const run = await follow(set, get, sessionId, requestId, owned);
    if (run && !runIsMoving(run)) finishToast(get, run);
    succeeded = run?.state === "succeeded";
  } catch (error) {
    if (before && !accepted && isUnclearSubmitError(error)) lost = true;
    else {
      // Refused outright, or failed after the answer: the guard written for the submission has no more to say.
      if (before && !accepted && get().activeSessionId === sessionId) undoGuard(set, get, planned?.requestId ?? "", before);
      const accounts = offlineRunAccounts(error);
      if (planned && accounts.length > 0) await confirmPlan({ ...planned, accounts }, mode, clicked, ask);
      else planError(get, error, planned);
    }
  } finally {
    set({ nodeRunPlan: null });
    if (started && get().activeSessionId === sessionId) {
      get().scheduleGraphSave();
      void get().flushGraphSave("node-complete").catch(() => get().showToast(t("modal.graphSaveFailed"), true));
    }
  }
  // The answer was lost: the ledger is asked once now, and again in a moment if it does not know the request yet.
  if (lost && get().activeSessionId === sessionId) await settleRunSubmissions(set, get);
  return succeeded;
}

/**
 * What a run of these targets would do and cost, asked as a dry run for the "expected for this run" line over the canvas: nothing is
 * stored, held, sent or billed, nothing is written to the session or the graph, and the answer is never confirmed against (a run asks
 * for its own plan and the user confirms that one; `submitNodeRun` is not called here). The request id is its own (`qp_`), never a run's.
 * Null when the graph is not in a state to ask (no saved session yet, or no target, or more than the eight a run takes).
 */
export function planForEstimate(get: StoreGet, targets: readonly string[], mode: PlanRunMode, reuse: "never" | "if-same-input", upstreamReuse: "never" | "if-same-input"): Promise<RunPlanView> | null {
  const state = get();
  const sessionId = state.activeSessionId;
  const graphVersion = state.activeSessionGraphVersion;
  const first = targets[0];
  if (!sessionId || graphVersion == null || !first || targets.length > 8) return null;
  const nodes = deriveParentServerNodeIds(state.graphNodes, state.graphEdges);
  const target = nodes.find((node) => node.id === first);
  const ids = [...new Set(targets.flatMap((id) => [...upstreamNodeIds(nodes, state.graphEdges, id), id]))];
  const resolvedSize = state.getResolvedSize();
  const prefs = useMpwStore.getState();
  return planNodeRun({ sessionId, graphVersion, targets: [...targets], mode, requestId: `qp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`, reuse, upstreamReuse,
    settings: runSettingsOf(state, { engine: prefs.engine, models: { ...prefs.models } }, resolvedSize, target), nodeInputs: nodeInputsOf(nodes, ids) });
}

/**
 * A session opened while a run of several nodes is still going in the ledger: its nodes are followed again
 * from where they stand. (The page that started the run followed it; a reload or another window does not
 * know about it, so the pending nodes it finds are matched to the run by their step's request id.)
 */
export async function resumeNodeRunImpl(run: RunView, set: StoreSet, get: StoreGet): Promise<void> {
  const sessionId = get().activeSessionId;
  if (get().nodeRunPlan || !sessionId || run.sessionId !== sessionId) return;
  const owned = new Map(firstStepPerNode(run.steps).flatMap((step) => (step.requestId && step.nodeType === "image.generate" ? [[step.nodeId, step.requestId] as const] : [])));
  const target = run.steps.find((step) => step.requestId === run.requestId && step.nodeType === "image.generate")?.nodeId ?? "";
  set({ nodeRunPlan: { requestId: run.requestId, target, mode: run.mode === "dirty" ? "dirty" : "upstream", stopping: false } });
  try {
    const last = await follow(set, get, sessionId, run.requestId, owned);
    if (last && !runIsMoving(last)) finishToast(get, last);
  } catch (error) {
    planError(get, error);
  } finally {
    set({ nodeRunPlan: null });
    if (get().activeSessionId === sessionId) get().scheduleGraphSave();
  }
}

/** Stops the run in progress: what has not been sent is canceled, what is in flight is asked to stop. */
export async function cancelNodeRunPlanImpl(set: StoreSet, get: StoreGet): Promise<void> {
  const active = get().nodeRunPlan;
  if (!active?.requestId || active.stopping) return;
  set({ nodeRunPlan: { ...active, stopping: true } });
  try {
    await postRunCancel(active.requestId);
  } catch {
    get().showToast(t("toast.cancelFailed"), true);
    set({ nodeRunPlan: { ...active, stopping: false } });
  }
}

