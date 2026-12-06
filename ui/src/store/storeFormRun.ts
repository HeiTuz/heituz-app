import { getRunByRequestId, postRunReconcile, type RunView } from "../lib/api-runs";
import { segmentsSession } from "../lib/segments";
import { listRunsInStates, type TemplateRunPlanView, type TemplateSubmission } from "../lib/api-template-runs";
import {
  BASIC_IMAGE_TEMPLATE, FORM_NODES, bindingsKeyOf, laneIsTemplateOnly, type FormBindings,
} from "../lib/basicImageForm";
import { holdsToDecideOver } from "../lib/classicHold";
import { askConfirm, askPlanConfirm } from "../lib/confirmQueue";
import { handleError } from "../lib/errorHandler";
import { notifyGenerated } from "./feedbackToasts";
import { captureLaneRequest, type LaneRequestIdentity } from "../lib/laneCooldownUi";
import { settingsRowsOf } from "../lib/formFieldLabel";
import { runIsMoving, stepOutcome } from "../lib/nodeRunPlan";
import { markCreditsBilled } from "../lib/policyRefusal";
import { restartedStepOf, stoppedByUser } from "../lib/reviewHold";
import {
  anewDialogModel, type AnewAsk, type AnewDialogModel,
} from "../lib/runPlanDialogModel";
import { digestReferenceCount, templateHoldsOf, templateRunsToFollow, type TemplateHold } from "../lib/templateHolds";
import { billingOfValues } from "./anewBilling";
import { anewWithUploads } from "./reattachFlow";
import { t } from "../i18n";
import type { GenerateItem } from "../types";
import { useFormRunStore, type FormRunState } from "./formRunState";
import { startConfirmedPlan, type Ask } from "./storeFormPlan";
import { disownInflight, ownInflight } from "./ownedInflight";
import { saveInFlight } from "./storeHelpers";
import { mpwHeldOffModel, mpwStopsBindings } from "./mpwEntryGuard";
import { falNodeLabel } from "../lib/falModelNodes";
import { noteRunReview, notePutAway, setWaitingReviews, showRestartedReview } from "./storeReview";
import type { StoreGet, StoreSet } from "./storeTypes";
import { createRouteOf } from "./storeFormSource";
export { createRouteOf, formSourceOf } from "./storeFormSource";

/**
 * Pressing "generate" on the create form when the form is a template run: the form's values go to the server as the bindings of
 * `basic-image`, the server plans and runs the template (MPW is one of its steps), and this follows the run in the ledger. The
 * app builds no provider request and calls no MPW; a plan is asked for first, shown, and only the plan the user confirmed is
 * started. A form state the template does not carry stays on the classic request (`formRouteOf`).
 */

const POLL_MS = 1000;
const FOLLOW_GIVE_UP_MS = 2 * 60 * 60_000;
const LOOKUP_POLL_MS = 2_000;
const LOOKUP_GIVE_UP_MS = 5 * 60_000;
const HOLD_STATES = ["unknown", "blocked_unknown", "running", "awaiting_user"] as const;
/** A request in doubt is settled by a later run that succeeded; that run is no longer "not over", so it is read apart. */
const SETTLED_STATES = ["succeeded"] as const;
/**
 * How many succeeded runs are read (newest first) to find the one that settled a request in doubt. The server accepts up to 500 per
 * list (`MAX_LIST_LIMIT`, routes/runs.ts), newest first; a replacement is made right after the doubt, so it is among the latest
 * runs, and 200 leaves room for a busy session without reading the whole ledger on every refresh.
 */
const SETTLED_LIMIT = 200;
const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

const patch = (change: Partial<FormRunState>) => useFormRunStore.setState(change);
/** Request ids this window is following, so a refresh does not follow the same run twice. */
const following = new Set<string>();
/** Only requests submitted by this renderer can grant automatic segment uploads. */
const sessionCreateRequests = new Set<string>();
/** Attempts whose "generate anew" is being asked about, sent or followed, so pressing it again cannot stack a second dialog or a second call. */
const anewing = new Set<string>();
/**
 * The request id of the run the step bar shows. Only that run's follower writes to the bar, so a second follower (a run another
 * window started, picked up by the hold refresh) cannot empty it or alternate it between two runs.
 */
let barOwner: string | null = null;
/** The result a run was started from ("edit and run again"), by request id, until its own result is taken into the history. */
const parents = new Map<string, string>();

const newRequestId = (): string => `form_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

function claim(key: string, requestId: string): void {
  patch({ active: { ...useFormRunStore.getState().active, [key]: requestId } });
}

function release(key: string): void {
  const { [key]: _released, ...rest } = useFormRunStore.getState().active;
  patch({ active: rest });
}

const errorCodeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

/** A refusal of a form request, in the form's words: the server's toasts for these two speak of a node, and the form has none. */
function reportFormError(error: unknown, bindings: FormBindings, get: StoreGet, lane: LaneRequestIdentity): void {
  const code = errorCodeOf(error);
  if (code === "RUN_STEP_UNCERTAIN") get().showToast(t("form.error.heldUncertain"), true);
  else if (code === "RUN_STEP_IN_PROGRESS") get().showToast(t("form.error.alreadyRunning"), true);
  else handleError(markCreditsBilled(error, billingOfValues(bindings)), get(), lane);
}

/**
 * The running request shows where the app already shows one: the generate button's count, the canvas, the in-flight list. The
 * entry is owned by this follower (the job poll leaves it alone): the server has no job under this id while MPW still runs.
 */
function trackInFlight(set: StoreSet, get: StoreGet, requestId: string, prompt: string): () => void {
  const entry = { id: requestId, prompt, startedAt: Date.now(), composerPrompt: get().prompt, composerInsertedPrompts: [], kind: "node" as const, sessionId: null };
  ownInflight(requestId);
  // After a reload the entry this window wrote before is still in the saved list: it is taken over, not listed a second time.
  set((state) => {
    const known = state.inFlight.some((job) => job.id === requestId);
    const inFlight = known ? state.inFlight.map((job) => (job.id === requestId ? { ...job, ...entry, startedAt: job.startedAt } : job)) : [...state.inFlight, entry];
    saveInFlight(inFlight);
    return { activeGenerations: known ? state.activeGenerations : state.activeGenerations + 1, inFlight };
  });
  get().startInFlightPolling();
  return () => {
    disownInflight(requestId);
    const had = get().inFlight.some((job) => job.id === requestId);
    const remaining = get().inFlight.filter((job) => job.id !== requestId);
    saveInFlight(remaining);
    set({ activeGenerations: Math.max(remaining.length, get().activeGenerations - (had ? 1 : 0)), inFlight: remaining });
  };
}

const showRun = (run: RunView): void => {
  if (barOwner === run.requestId) patch({ run });
};

/** The bar shows what the ledger says about a run it is already showing, when something other than the follower has just read it. */
function syncShownRun(run: RunView | null): void {
  if (run && useFormRunStore.getState().run?.requestId === run.requestId) patch({ run });
}

/**
 * The bar lets go of the run it shows. A restart notice that leaves the bar this way (put away by hand, a new request, another run
 * taking the bar) has been seen: it is remembered as put away, so a later read of the ledger does not put it back.
 */
function emptyBar(): void {
  const shown = useFormRunStore.getState().run;
  if (shown && restartedStepOf(shown)) notePutAway(shown.runId);
  patch({ run: null });
}

/** A new request of another kind starts: a run that has ended is no longer what the bar should speak of. A run still going stays, it is still true. */
function clearEndedRunFromBar(): void {
  const shown = useFormRunStore.getState().run;
  if (shown && !runIsMoving(shown)) {
    barOwner = null;
    emptyBar();
  }
}

/** The user (or a change of the form) puts away a run that has ended; one still going stays. */
export function dismissEndedRun(): void {
  const shown = useFormRunStore.getState().run;
  if (!shown || runIsMoving(shown)) return;
  barOwner = null;
  emptyBar();
}

/** A follower for a run this window did not start may take the bar only when no follower holds it or the one that did has ended. */
function barIsFree(): boolean {
  const shown = useFormRunStore.getState().run;
  return barOwner === null || (shown !== null && !runIsMoving(shown));
}

async function followRun(requestId: string): Promise<RunView | null> {
  const deadline = Date.now() + FOLLOW_GIVE_UP_MS;
  let last: RunView | null = null;
  while (Date.now() < deadline) {
    const run = await getRunByRequestId(requestId).catch(() => null);
    if (run) {
      last = run;
      noteRunReview(run);
      showRun(run);
      if (!runIsMoving(run)) return run;
    }
    await sleep(POLL_MS);
  }
  return last;
}

const text = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

/** The stored result of a finished form run: its own attempt's, or the earlier one it reused. */
function resultFilename(run: RunView): string | null {
  const step = run.steps.find((entry) => entry.nodeId === FORM_NODES.image);
  const own = step?.attempts.at(-1)?.result?.filename;
  if (own) return own;
  return step?.reuse?.applied ? step.reuse.candidate?.resultFilename ?? null : null;
}

function resultItem(run: RunView, filename: string, bindings: Readonly<Record<string, unknown>>): GenerateItem {
  const step = run.steps.find((entry) => entry.nodeId === FORM_NODES.image);
  const parent = parents.get(run.requestId);
  const attempt = step?.attempts.at(-1);
  const prompt = text(bindings.prompt);
  const url = `/generated/${filename}`;
  const started = attempt?.submittedAt ?? attempt?.createdAt ?? run.createdAt;
  return {
    image: url, url, filename, ...(prompt ? { prompt, userPrompt: prompt, composerPrompt: prompt } : {}), composerInsertedPrompts: [],
    provider: text(bindings.provider) ?? attempt?.provider ?? "", model: text(bindings.model) ?? attempt?.model ?? null,
    ...(text(bindings.size) ? { size: text(bindings.size) } : {}), ...(text(bindings.quality) ? { quality: text(bindings.quality) } : {}),
    requestId: run.requestId, createdAt: attempt?.finishedAt ?? Date.now(), elapsed: Math.max(0, ((attempt?.finishedAt ?? Date.now()) - started) / 1000),
    ...(parent ? { parentResultFilename: parent } : {}),
  };
}

/** The first thing that went wrong in a run that did not succeed, as the error handler reads it; marked when the request was billed in credits. */
function failureOf(run: RunView, bindings: Readonly<Record<string, unknown>>): Error {
  const failed = run.steps.find((step) => step.state === "failed") ?? run.steps.find((step) => step.reasonCode !== null);
  const attempt = failed?.attempts.at(-1);
  const code = attempt?.reasonCode ?? failed?.reasonCode ?? undefined;
  return markCreditsBilled(Object.assign(new Error(attempt?.reason ?? failed?.reason ?? t("toast.generateFailed")), code ? { code } : {}), billingOfValues(bindings));
}

async function finishRun(run: RunView, bindings: Readonly<Record<string, unknown>>, get: StoreGet): Promise<void> {
  if (run.state === "succeeded") {
    const filename = resultFilename(run);
    if (filename) {
      const item = resultItem(run, filename, bindings);
      const generated = run.steps.find(step => step.nodeId === FORM_NODES.image)?.attempts.at(-1)?.result?.filename;
      if (generated === filename && sessionCreateRequests.has(run.requestId)) segmentsSession.recordGeneration(item);
      await get().addGeneratedHistoryItem(item);
    }
    parents.delete(run.requestId);
    notifyGenerated(get(), t("toast.generatedSingle", { elapsed: ((Date.now() - run.createdAt) / 1000).toFixed(1) }), filename);
  } else if (run.steps.some((step) => stepOutcome(step) === "doubt")) {
    get().showToast(t("toast.jobTrackingTimeout"), true);
  } else if (run.state === "canceled") {
    get().showToast(t("nodeRun.canceled"), true);
  } else if (restartedStepOf(run)) {
    get().showToast(t("review.restarted"), true);
  } else if (stoppedByUser(run)) {
    get().showToast(t("review.stopped"));
  } else {
    handleError(failureOf(run, bindings), get());
  }
}

/**
 * Follows an accepted run to its end and takes its result into the history. `showInBar`: the step bar shows this run (the one the
 * user started); a follower for any other run reads it without touching the bar. A follow that ends on a run still going (it
 * gave up) takes the run off the bar: nobody is reading it any more, so the bar must not keep saying it is running.
 */
async function followAndAdopt(requestId: string, bindings: Readonly<Record<string, unknown>>, set: StoreSet, get: StoreGet, showInBar = true): Promise<void> {
  if (following.has(requestId)) {
    if (showInBar) barOwner = requestId;
    return;
  }
  following.add(requestId);
  if (showInBar) {
    barOwner = requestId;
    emptyBar();
  }
  const untrack = trackInFlight(set, get, requestId, text(bindings.prompt) ?? "");
  try {
    const run = await followRun(requestId);
    if (run && !runIsMoving(run)) await finishRun(run, bindings, get);
    else if (barOwner === requestId) {
      barOwner = null;
      emptyBar();
    }
  } finally {
    untrack();
    following.delete(requestId);
    void refreshTemplateHoldsImpl(set, get);
  }
}

/**
 * The form run: plan, confirm, start, follow. Nothing is sent to a provider before the user confirms, a cancel or a refusal sends
 * nothing at all, and the same values pressed again while this run is under way are refused here (the server has no node to lock).
 */
export async function submitFormRunImpl(bindings: FormBindings, set: StoreSet, get: StoreGet, ask: Ask = askPlanConfirm, parentResult: string | null = null): Promise<void> {
  if (await mpwStopsBindings(bindings, get)) return;
  const key = bindingsKeyOf(bindings);
  if (useFormRunStore.getState().active[key]) {
    get().showToast(t("form.inFlightSame"), true);
    return;
  }
  const requestId = newRequestId(), lane = captureLaneRequest(String(bindings.provider));
  claim(key, requestId);
  try {
    const submission: TemplateSubmission = { template: { ...BASIC_IMAGE_TEMPLATE, bindings }, requestId };
    if (parentResult) parents.set(requestId, parentResult);
    if (await startConfirmedPlan(submission, bindings, ask)) {
      sessionCreateRequests.add(requestId);
      await followAndAdopt(requestId, bindings, set, get);
    }
  } catch (error) {
    reportFormError(error, bindings, get, lane);
    void refreshTemplateHoldsImpl(set, get);
  } finally {
    parents.delete(requestId);
    release(key);
  }
}

/** Create: the form's request, as a template run when the form is one, otherwise the classic request. */
export async function runCreateImpl(sizeOverride: string | undefined, set: StoreSet, get: StoreGet, ask?: Ask): Promise<void> {
  const route = createRouteOf(get(), sizeOverride);
  if (route.kind === "classic") {
    // A lane only the template runs has no classic request to fall back to (the classic routes refuse it): nothing is sent.
    if (laneIsTemplateOnly(get().provider)) {
      get().showToast(t("form.templateOnly.toast"), true);
      return;
    }
    clearEndedRunFromBar();
    return sizeOverride === undefined ? get().runGenerate() : get().runGenerate(sizeOverride);
  }
  const heldOffModel = mpwHeldOffModel(route.bindings.model);
  if (heldOffModel) get().showToast(t("workflowOpen.mpwHeldOffRun", { model: falNodeLabel(t, heldOffModel) }));
  return submitFormRunImpl(route.bindings, set, get, ask);
}

/**
 * The runs the hold list is read from: the ones not over, and (only when something is in doubt) the succeeded ones, because a
 * "generate anew" that worked is a run of its own that settled the request it replaced, and the server counts that as settled.
 */
async function runsForHolds(): Promise<RunView[]> {
  const open = await listRunsInStates(HOLD_STATES);
  if (templateHoldsOf(open).length === 0) return open;
  const seen = new Set(open.map((run) => run.runId));
  return [...open, ...(await listRunsInStates(SETTLED_STATES, SETTLED_LIMIT)).filter((run) => !seen.has(run.runId))];
}

/** Reads the form's requests that are in doubt, and follows the runs this window did not start and that are still going. */
export async function refreshTemplateHoldsImpl(set: StoreSet, get: StoreGet): Promise<void> {
  try {
    const runs = await runsForHolds();
    const checking = new Set(useFormRunStore.getState().checking);
    setWaitingReviews(runs);
    const holds = templateHoldsOf(runs).map((entry): TemplateHold => (checking.has(entry.hold.attemptId) ? { ...entry, hold: { ...entry.hold, checking: true } } : entry));
    if (JSON.stringify(holds) !== JSON.stringify(useFormRunStore.getState().templateHolds)) patch({ templateHolds: holds });
    for (const run of templateRunsToFollow(runs, following)) void followAndAdopt(run.requestId, run.provenance?.bindings ?? {}, set, get, barIsFree());
    if (barOwner === null) await showRestartedReview().catch(() => undefined);
  } catch {
    // No ledger answer: the list keeps what it had, and nothing is invented.
  }
}

function markChecking(attemptId: string, on: boolean): void {
  const state = useFormRunStore.getState();
  const checking = on ? [...state.checking, attemptId] : state.checking.filter((id) => id !== attemptId);
  patch({
    checking,
    templateHolds: state.templateHolds.map((entry) => (entry.hold.attemptId === attemptId ? { ...entry, hold: { ...entry.hold, checking: on } } : entry)),
  });
}

async function followLookup(set: StoreSet, get: StoreGet, requestId: string): Promise<void> {
  const deadline = Date.now() + LOOKUP_GIVE_UP_MS;
  while (Date.now() < deadline) {
    await sleep(LOOKUP_POLL_MS);
    await refreshTemplateHoldsImpl(set, get);
    const run = await getRunByRequestId(requestId).catch(() => null);
    syncShownRun(run);
    const attempt = run?.steps.find((step) => step.nodeId === FORM_NODES.image)?.attempts.at(-1);
    if (attempt?.stage !== "resumed") return;
  }
}

/** "Check again" at one held form request. The server only reads (staged files, and a GET toward the provider), so it can be pressed freely. */
export async function reconcileTemplateHoldImpl(attemptId: string, set: StoreSet, get: StoreGet): Promise<void> {
  const entry = useFormRunStore.getState().templateHolds.find((candidate) => candidate.hold.attemptId === attemptId);
  if (!entry || entry.hold.checking) return;
  markChecking(attemptId, true);
  try {
    const answer = await postRunReconcile(entry.hold.requestId);
    if (answer.lookupStarted) await followLookup(set, get, entry.hold.requestId);
    // The bar may still be showing this request as it stood when its follow ended; what the check found is in the ledger now.
    syncShownRun(await getRunByRequestId(entry.hold.requestId).catch(() => null));
    await refreshTemplateHoldsImpl(set, get);
    const settled = !useFormRunStore.getState().templateHolds.some((candidate) => candidate.hold.attemptId === attemptId);
    if (settled) get().hydrateHistory();
    get().showToast(t(settled ? "hold.settled" : "hold.still"), !settled);
  } catch {
    get().showToast(t("hold.failed"), true);
  } finally {
    markChecking(attemptId, false);
  }
}

/** Whether "generate anew" can name exactly one request in doubt; otherwise says why not. */
function anewTarget(entry: TemplateHold, all: readonly TemplateHold[], get: StoreGet): AnewDialogModel | null {
  if (!entry.context.bindings || !entry.context.template) {
    get().showToast(t("hold.template.noMemory"), true);
    return null;
  }
  const siblings = holdsToDecideOver(all.map((candidate) => candidate.hold), entry.hold.intentKey);
  if (siblings.length !== 1) {
    get().showToast(t("hold.template.severalFirst"), true);
    return null;
  }
  const prompt = text(entry.context.bindings.prompt) ?? "";
  return anewDialogModel(siblings, prompt, settingsRowsOf(t, entry.context.bindings), billingOfValues(entry.context.bindings));
}

/**
 * The explicit "generate anew" of a form request: the same values, naming the one attempt in doubt it replaces. Nothing is sent
 * unless the user agrees in the app's dialog (which says the earlier work may have been billed). The values come from the run's own
 * record, so this also works after a reload; a request that carried uploaded images cannot be sent again from the record.
 */
export async function generateTemplateAnewImpl(
  attemptId: string, set: StoreSet, get: StoreGet, ask: AnewAsk = askConfirm, askPlan: Ask = askPlanConfirm,
): Promise<void> {
  const all = useFormRunStore.getState().templateHolds;
  const entry = all.find((candidate) => candidate.hold.attemptId === attemptId);
  if (!entry || entry.hold.checking) return;
  if (anewing.has(attemptId)) {
    get().showToast(t("form.inFlightSame"), true);
    return;
  }
  anewing.add(attemptId);
  try {
    await askAndSendAnew(entry, all, set, get, ask, askPlan);
  } finally {
    anewing.delete(attemptId);
  }
}

const spendsCredits = (plan: TemplateRunPlanView): boolean => plan.steps.some((step) => step.disposition === "run" && step.lane.billing === "credits");

/**
 * Sends the values with the explicit "generate anew" naming the attempt in doubt, and follows the replacement run. The plan is
 * asked for first (it does not refuse the named attempt): a plan that spends credits goes through the plan dialog and is started
 * with its hash and ceiling, so credits are never reserved without a quote the user has seen. Other plans start as before,
 * because the "generate anew" question was the confirmation. The request in doubt is read again before a quoted send: if it is no
 * longer the one the user was asked about (it settled while the quote was open), nothing is sent.
 */
async function sendAnew(bindings: FormBindings, supersedesAttemptId: string, set: StoreSet, get: StoreGet, askPlan: Ask): Promise<void> {
  // The account may have gone while the question was open: MPW on and no usable account sends nothing, as the form's own press.
  if (await mpwStopsBindings(bindings, get)) return;
  const requestId = newRequestId(), lane = captureLaneRequest(String(bindings.provider));
  try {
    const submission: TemplateSubmission = { template: { ...BASIC_IMAGE_TEMPLATE, bindings }, requestId, supersedesAttemptId };
    const stillOne = async (): Promise<boolean> => {
      await refreshTemplateHoldsImpl(set, get);
      const holds = useFormRunStore.getState().templateHolds.map((entry) => entry.hold);
      const mine = holds.find((hold) => hold.attemptId === supersedesAttemptId);
      const same = mine !== undefined && holdsToDecideOver(holds, mine.intentKey).map((hold) => hold.attemptId).join() === supersedesAttemptId;
      if (!same) get().showToast(t("hold.changedWhileAsking"), true);
      return same;
    };
    if (!await startConfirmedPlan(submission, bindings, askPlan, (plan) => !spendsCredits(plan), stillOne)) return;
    sessionCreateRequests.add(requestId);
    // Following starts first (it claims the request, so the refresh does not follow it twice); the refresh then sees the replacement
    // working and the row says so instead of offering "generate anew" again for as long as the run lasts.
    const followed = followAndAdopt(requestId, bindings, set, get);
    await refreshTemplateHoldsImpl(set, get);
    await followed;
  } catch (error) {
    reportFormError(error, bindings, get, lane);
    void refreshTemplateHoldsImpl(set, get);
  }
}

async function askAndSendAnew(entry: TemplateHold, all: readonly TemplateHold[], set: StoreSet, get: StoreGet, ask: AnewAsk, askPlan: Ask): Promise<void> {
  if (entry.context.bindings && entry.context.template && digestReferenceCount(entry.context.bindings) > 0) {
    // Uploaded images are digests in the record: the form gets them attached again first (store/reattachFlow.ts).
    return anewWithUploads(entry, all, {
      ask, newRequestId, send: (bindings, attemptId) => sendAnew(bindings, attemptId, set, get, askPlan),
      formBindings: () => { const route = createRouteOf(get()); return route.kind === "template" ? route.bindings : null; },
      stops: (bindings) => mpwStopsBindings(bindings, get),
    });
  }
  const model = anewTarget(entry, all, get);
  // MPW on in the record and no usable account: nothing can be sent, so the question about the earlier billing is not asked either.
  if (!model || await mpwStopsBindings(entry.context.bindings as FormBindings, get) || !await ask(model)) return;
  // The dialog stayed open while the ledger was polled: send only what the user was shown.
  const current = holdsToDecideOver(useFormRunStore.getState().templateHolds.map((candidate) => candidate.hold), entry.hold.intentKey).map((hold) => hold.attemptId);
  if (current.length !== model.attemptIds.length || current.some((id, index) => id !== model.attemptIds[index])) {
    get().showToast(t("hold.changedWhileAsking"), true);
    return;
  }
  await sendAnew(entry.context.bindings as FormBindings, model.attemptIds[0]!, set, get, askPlan);
}
