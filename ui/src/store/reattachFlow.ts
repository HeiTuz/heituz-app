import { t } from "../i18n";
import { BASIC_IMAGE_TEMPLATE, type FormBindings } from "../lib/basicImageForm";
import { settingsRowsOf } from "../lib/formFieldLabel";
import { handleError } from "../lib/errorHandler";
import { holdFromRefusal } from "../lib/nodeLedgerHold";
import { markCreditsBilled } from "../lib/policyRefusal";
import { navigateTo } from "../lib/navigate";
import { anewDialogModel, type AnewAsk, type NoticeDialogModel } from "../lib/runPlanDialogModel";
import { holdsToDecideOver, type ClassicHold } from "../lib/classicHold";
import { planTemplateRun } from "../lib/api-template-runs";
import { digestReferenceCount, type TemplateHold } from "../lib/templateHolds";
import { billingOfValues } from "./anewBilling";
import { applyFormBindings } from "./applyFormBindings";
import { wouldDiscardFormInput } from "./openGuards";
import { useFormRunStore } from "./formRunState";
import { useAppStore } from "./useAppStore";

/**
 * "Generate anew" over a form request that carried uploaded images. The ledger keeps such an image as a digest, never as bytes,
 * so the request cannot be sent again from its record: the images have to be attached again, and that happens on the form.
 *
 *  1. First press: a question says so, and on yes the form is opened with the request's values (the images left out). Nothing is sent.
 *  2. After the images are attached again, the same press sees the form hold the same request (the server's own plan request
 *     refuses it, naming the held attempt) and asks the usual "generate anew" question over exactly that one attempt.
 *
 * The form's plain "generate" does not get past the request in doubt in between: the same workflow content is refused as before
 * (RUN_STEP_UNCERTAIN), so re-attaching is never a way around the hold.
 */

export interface ReattachDeps {
  readonly ask: AnewAsk;
  /** Sends the values with the explicit "generate anew" naming the attempt, and follows the run. */
  readonly send: (bindings: FormBindings, supersedesAttemptId: string) => Promise<void>;
  readonly newRequestId: () => string;
  /** What the create form would send now, when that is a template run; null when it is not. */
  readonly formBindings: () => FormBindings | null;
  /** Whether MPW stands in the way of sending these values (it says why itself): then not even the plan request that judges the form goes out. */
  readonly stops: (bindings: FormBindings) => Promise<boolean>;
}

/** The recorded values without the digests: what the form can be filled with. */
function valuesWithoutUploads(bindings: Readonly<Record<string, unknown>>): FormBindings {
  const { references: refs, ...rest } = bindings;
  const kept = Array.isArray(refs) ? refs.filter((ref) => !(typeof ref === "object" && ref !== null && "sha256" in ref)) : [];
  return (kept.length > 0 ? { ...rest, references: kept } : rest) as FormBindings;
}

/** The form's values, when it is a template run with at least the images attached again. */
function formWish(deps: ReattachDeps, uploads: number): FormBindings | null {
  const bindings = deps.formBindings();
  return bindings && Array.isArray(bindings.references) && bindings.references.length >= uploads ? bindings : null;
}

/**
 * Whether the server reads the form's values as the very request that is in doubt. The plan request (dryRun) is refused with
 * RUN_STEP_UNCERTAIN naming the held attempt exactly when the form asks for the same thing, images included; any other values or
 * images are planned. The workflow hash cannot tell (it leaves the image bytes out), so the refusal is the answer. A failure
 * of the request itself is not an answer: it is reported as what it is.
 */
type Judgement = "same" | "different" | "failed";

async function judgeForm(entry: TemplateHold, bindings: FormBindings, newRequestId: () => string): Promise<Judgement> {
  try {
    await planTemplateRun({ template: { ...BASIC_IMAGE_TEMPLATE, bindings }, requestId: newRequestId() });
    return "different";
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "RUN_STEP_UNCERTAIN") {
      return holdFromRefusal((error as { details?: unknown }).details)?.attemptId === entry.hold.attemptId ? "same" : "different";
    }
    handleError(markCreditsBilled(error, billingOfValues(bindings)), useAppStore.getState());
    return "failed";
  }
}

function openFormWith(entry: TemplateHold, uploads: number): void {
  const bindings = valuesWithoutUploads(entry.context.bindings ?? {});
  const store = useAppStore.getState();
  if (wouldDiscardFormInput(bindings)) {
    store.showToast(t("formBanner.formHasInput"), true);
    return;
  }
  applyFormBindings(bindings);
  navigateTo("classic");
  useAppStore.getState().showToast(t("hold.reattach.opened", { n: uploads }));
}

const promptOf = (bindings: Readonly<Record<string, unknown>>): string => (typeof bindings.prompt === "string" ? bindings.prompt : "");

/** The usual "generate anew" question over exactly the one attempt, then the send. */
async function askThenSend(entry: TemplateHold, siblings: readonly ClassicHold[], wish: FormBindings, deps: ReattachDeps): Promise<void> {
  const model = anewDialogModel(siblings, promptOf(wish), settingsRowsOf(t, wish), billingOfValues(wish));
  const stillOne = () => holdsToDecideOver(useFormRunStore.getState().templateHolds.map((candidate) => candidate.hold), entry.hold.intentKey).map((hold) => hold.attemptId);
  if (!await deps.ask(model)) return;
  // The dialog stayed open while the ledger was polled: send only what the user was shown.
  const current = stillOne();
  if (current.length !== model.attemptIds.length || current.some((id, index) => id !== model.attemptIds[index])) {
    useAppStore.getState().showToast(t("hold.changedWhileAsking"), true);
    return;
  }
  await deps.send(wish, model.attemptIds[0]!);
}

export async function anewWithUploads(entry: TemplateHold, all: readonly TemplateHold[], deps: ReattachDeps): Promise<void> {
  const recorded = entry.context.bindings ?? {};
  const uploads = digestReferenceCount(recorded);
  const siblings = holdsToDecideOver(all.map((candidate) => candidate.hold), entry.hold.intentKey);
  if (siblings.length !== 1) {
    useAppStore.getState().showToast(t("hold.template.severalFirst"), true);
    return;
  }
  const wish = formWish(deps, uploads);
  if (wish) {
    if (await deps.stops(wish)) return;
    const judged = await judgeForm(entry, wish, deps.newRequestId);
    if (judged === "same") return askThenSend(entry, siblings, wish, deps);
    if (judged === "failed") return;
    // The form has the request's own prompt but other images or values: the user is on the right form, so say what differs.
    if (wish.prompt === recorded.prompt) {
      useAppStore.getState().showToast(t("hold.reattach.different"), true);
      return;
    }
    // Otherwise the images in the form belong to some other request: the first press goes on as from an empty form.
  }
  const notice: NoticeDialogModel = { variant: "notice", kind: "reattach", count: uploads, prompt: promptOf(recorded).slice(0, 200), settings: settingsRowsOf(t, recorded) };
  if (await deps.ask(notice)) openFormWith(entry, uploads);
}
