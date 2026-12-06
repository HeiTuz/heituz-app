import { getClassicHolds, getRunByRequestId, postRunReconcile } from "../lib/api-runs";
import {
  baseRequestId, bindClassicIntent, classicRequestForIntent, holdsToDecideOver, intentKeyOf, isClassicDoubt, type ClassicHold,
} from "../lib/classicHold";
import { askConfirm } from "../lib/confirmQueue";
import { settingsRowsOf } from "../lib/formFieldLabel";
import { anewDialogModel, type AnewAsk } from "../lib/runPlanDialogModel";
import { t } from "../i18n";
import { billingOfValues } from "./anewBilling";
import type { AppState } from "./storeTypes";

type StoreSet = (p: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void;
type StoreGet = () => AppState;

/**
 * Classic requests whose outcome is in doubt, as the ledger has them. A notice lists them with the two things that can be
 * done: "check again" (the server only reads: staged files, and a GET toward the provider for an accepted task) and a
 * confirmed "generate anew" that names every attempt in doubt of that request. There is no retry.
 */

const LOOKUP_POLL_MS = 2_000;
const LOOKUP_GIVE_UP_MS = 5 * 60_000;
/** Intents whose "generate anew" is being asked about or sent, so pressing it again cannot stack a second dialog or a second call. */
const anewing = new Set<string>();
const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/** Reads the ledger's holds, keeping the "checking" mark of a look that is still under way. */
export async function refreshClassicHoldsImpl(set: StoreSet, get: StoreGet): Promise<void> {
  try {
    const { holds } = await getClassicHolds();
    const checking = new Set(get().classicHolds.filter((hold) => hold.checking).map((hold) => hold.attemptId));
    const next = holds.map((hold): ClassicHold => (checking.has(hold.attemptId) ? { ...hold, checking: true } : hold));
    // An unchanged ledger writes nothing: reconciling the in-flight registry stays free of side effects on the store.
    if (JSON.stringify(next) !== JSON.stringify(get().classicHolds)) set({ classicHolds: next });
  } catch {
    // No ledger answer: the notice keeps what it had, and nothing is invented.
  }
}

/**
 * A classic call ended in doubt, or the server refused it because an earlier attempt is: remember which request this was
 * (for "generate anew"), read the holds, and tell the user. True when the failure was one of these (the caller then shows
 * no plain error).
 */
export function noteClassicFailureImpl(error: unknown, requestId: string, set: StoreSet, get: StoreGet): boolean {
  if (!isClassicDoubt(error)) return false;
  const intent = intentKeyOf(error);
  if (intent) bindClassicIntent(requestId, intent);
  const refused = (error as { code?: unknown }).code === "RUN_STEP_UNCERTAIN";
  const canceled = (error as { code?: unknown }).code === "CANCELED_AFTER_SUBMIT";
  get().showToast(t(refused ? "hold.refused" : canceled ? "hold.canceledInDoubt" : "toast.jobTrackingTimeout"), true);
  void refreshClassicHoldsImpl(set, get);
  return true;
}

function mark(set: StoreSet, get: StoreGet, attemptId: string, checking: boolean): void {
  set({ classicHolds: get().classicHolds.map((hold) => (hold.attemptId === attemptId ? { ...hold, checking } : hold)) });
}

async function followLookup(set: StoreSet, get: StoreGet, requestId: string): Promise<void> {
  const deadline = Date.now() + LOOKUP_GIVE_UP_MS;
  while (Date.now() < deadline) {
    await sleep(LOOKUP_POLL_MS);
    await refreshClassicHoldsImpl(set, get);
    const run = await getRunByRequestId(requestId).catch(() => null);
    const step = run?.steps.find((entry) => entry.requestId === requestId) ?? run?.steps[0];
    const attempt = step?.attempts.at(-1);
    const working = attempt !== undefined && attempt.stage === "resumed";
    if (!working) return;
  }
}

/** "Check again" at one held attempt. Read only on the server; it can be pressed freely. */
export async function reconcileClassicHoldImpl(attemptId: string, set: StoreSet, get: StoreGet): Promise<void> {
  const hold = get().classicHolds.find((entry) => entry.attemptId === attemptId);
  if (!hold || hold.checking) return;
  mark(set, get, attemptId, true);
  try {
    const answer = await postRunReconcile(hold.requestId);
    if (answer.lookupStarted) await followLookup(set, get, hold.requestId);
    await refreshClassicHoldsImpl(set, get);
    const settled = !get().classicHolds.some((entry) => entry.attemptId === attemptId);
    if (settled) get().hydrateHistory();
    get().showToast(t(settled ? "hold.settled" : "hold.still"), !settled);
  } catch {
    get().showToast(t("hold.failed"), true);
  } finally {
    mark(set, get, attemptId, false);
  }
}

/**
 * The confirmed "generate anew": the same request, naming every attempt of its intent that is in doubt, asking for as many
 * images as there are such attempts. Nothing is sent unless the user agrees in the app's dialog (which says the earlier work
 * may have been billed), and only a request this window made can be sent again.
 */
export async function generateClassicAnewImpl(attemptId: string, get: StoreGet, ask: AnewAsk = askConfirm): Promise<void> {
  const hold = get().classicHolds.find((entry) => entry.attemptId === attemptId);
  if (!hold || hold.checking) return;
  // One decision per intent at a time: one anew replaces every sibling attempt of the intent, so pressing it from another row of
  // the same intent, or again, while the question is open or the request it started is going out, opens no second question and
  // sends nothing (the hold list is only re-read after the call).
  if (anewing.has(hold.intentKey)) {
    get().showToast(t("form.inFlightSame"), true);
    return;
  }
  anewing.add(hold.intentKey);
  try {
    await askAndSendClassicAnew(hold, get, ask);
  } finally {
    anewing.delete(hold.intentKey);
  }
}

async function askAndSendClassicAnew(hold: ClassicHold, get: StoreGet, ask: AnewAsk): Promise<void> {
  const memory = classicRequestForIntent(hold.intentKey);
  if (!memory) {
    get().showToast(t(hold.surface === "edit" ? "hold.classic.editNote" : "hold.classic.noMemory"), true);
    return;
  }
  const siblings = holdsToDecideOver(get().classicHolds, hold.intentKey);
  const prompt = typeof memory.payload.prompt === "string" ? memory.payload.prompt : "";
  const model = anewDialogModel(siblings, prompt, settingsRowsOf(t, memory.payload), billingOfValues(memory.payload));
  if (!await ask(model)) return;
  // The dialog stayed open while the ledger was polled: send only what the user was shown.
  const current = holdsToDecideOver(get().classicHolds, hold.intentKey).map((entry) => entry.attemptId);
  if (current.length !== model.attemptIds.length || current.some((id, index) => id !== model.attemptIds[index])) {
    get().showToast(t("hold.changedWhileAsking"), true);
    return;
  }
  await get().runClassicAnew(memory.kind, memory.payload, siblings.map((entry) => entry.attemptId));
}

export { baseRequestId };
