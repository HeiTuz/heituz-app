import type { GenerateItem } from "../../types";
import type { EditOrigin, OpenEditSession } from "../editSession";
import type { WorkTargetSource } from "../../store/workTarget";
import type { ResultActionId, ResultSurface } from "./catalog";

/**
 * Runs a result action. Only what already lives in `lib` and the stores is delegated here; an action that needs the state of the
 * screen that shows it (a selection, a confirmation dialog, a plan to confirm) is a handler the surface hands in, and without one
 * the action is refused with `ResultActionNotWired`. Nothing here talks to the server: the heavy modules are loaded when an
 * action runs, so the dictionary and this file stay importable without the app store.
 *
 * Run again (`rerun`) is deliberately not implemented here: it must go through the form's confirmed plan (`submitEditAgain`), which
 * `handlers.ts` wires for every surface.
 * A surface may also hand in its own `vary` (the canvas details keep the canvas open and add the canvas context): a handler wins over the built-in.
 */

export type Translate = (key: string, vars?: Record<string, string | number>) => string;
export type OfferTarget = (item: GenerateItem, from: WorkTargetSource) => void;

/** A surface's own implementation of an action. It receives the deps so it can open an edit session, offer a target or translate. */
export type ResultActionHandler = (item: GenerateItem, deps: ResultActionDeps) => Promise<void> | void;

export type HandledActionId = "vary" | "rerun" | "save" | "copy" | "info" | "trash" | "compare" | "showInLibrary" | "toWorkflowAppend";
export type ResultActionHandlers = { readonly [K in HandledActionId]?: ResultActionHandler };

export interface ResultActionDeps extends ResultActionHandlers {
  readonly t: Translate;
  /** The surface the press came from; it decides where an edit says it started. */
  readonly surface: ResultSurface;
  readonly openEditSession: OpenEditSession;
  readonly offerTarget: OfferTarget;
}

/** The action has no implementation on this surface (no handler was given and the lib has none). */
export class ResultActionNotWired extends Error {
  readonly actionId: ResultActionId;
  constructor(actionId: ResultActionId) {
    super(`Result action "${actionId}" is not wired`);
    this.name = "ResultActionNotWired";
    this.actionId = actionId;
  }
}

const ORIGIN_OF: Readonly<Record<ResultSurface, EditOrigin>> = {
  create: "create",
  sequenceCell: "sequence",
  libraryTile: "library",
  libraryInfo: "library",
  styles: "styles",
  agent: "agent",
};

/** The edit starts where the result is shown: the editor for `edit`, the canvas tool for `editCanvas`. */
async function openEdit(item: GenerateItem, deps: ResultActionDeps, surface: "photo" | "canvas"): Promise<void> {
  await deps.openEditSession(item, { surface, origin: ORIGIN_OF[deps.surface] });
}

/**
 * Start from this result: the prompt and the picture become the draft, on the create screen, cursor in the prompt. The leave guard is asked first
 * (a screen holding unapplied work is not left by this press), then the question about a draft that would be replaced, then the draft is made.
 * The picture goes into the tray as a stored result, so its chip names the file it came from.
 */
async function vary(item: GenerateItem, deps: ResultActionDeps): Promise<void> {
  const { runLeaveGuarded } = await import("../leaveGuard");
  if (!await runLeaveGuarded(() => undefined)) return;
  const { confirmReplaceDraft } = await import("../resultReference");
  if (!await confirmReplaceDraft(item)) return;
  const { useAppStore } = await import("../../store/useAppStore");
  const store = useAppStore.getState();
  try {
    const { continueFromItem } = await import("../continueFromItem");
    const result = await continueFromItem(item);
    store.selectHistory(item);
    (await import("../navigate")).navigateTo("classic");
    store.showToast(deps.t(result.hasPrompt ? "toast.forkStarted" : "toast.forkStartedNoPrompt"));
  } catch {
    store.showToast(deps.t("toast.forkFailed"), true);
    return;
  }
  (await import("../../store/promptFocus")).requestPromptFocus();
}

async function restore(item: GenerateItem): Promise<void> {
  const { openSettingsRestore } = await import("../../store/settingsRestore");
  await openSettingsRestore(item);
}

async function addReference(item: GenerateItem): Promise<void> {
  const { addResultReference } = await import("../resultReference");
  await addResultReference(item);
}

async function toWorkflowNew(item: GenerateItem, deps: ResultActionDeps): Promise<void> {
  const { openInNewWorkflow } = await import("./handlers");
  await openInNewWorkflow([item], deps.t);
}

async function toVideo(item: GenerateItem, deps: ResultActionDeps): Promise<void> {
  if (!item.filename) return;
  const { useAppStore } = await import("../../store/useAppStore");
  const store = useAppStore.getState();
  try {
    const started = await store.animateImage(item.filename, item.prompt ?? undefined);
    if (started) store.showToast(deps.t("toast.animateDone"));
  } catch (error) {
    store.showToast(error instanceof Error ? error.message : deps.t("toast.animateFailed"), true);
  }
}

/** Refuses with `ResultActionNotWired` when there is nothing to run. Whether the action is allowed now is `availabilityFor`'s question, asked by the caller. */
export async function runResultAction(id: ResultActionId, item: GenerateItem, deps: ResultActionDeps): Promise<void> {
  switch (id) {
    case "vary": return deps.vary ? deps.vary(item, deps) : vary(item, deps);
    case "restore": return restore(item);
    case "addReference": return addReference(item);
    case "toWorkflowNew": return toWorkflowNew(item, deps);
    case "toVideo": return toVideo(item, deps);
    case "edit": return openEdit(item, deps, "photo");
    case "editCanvas": return openEdit(item, deps, "canvas");
    default: {
      const handler = deps[id];
      if (!handler) throw new ResultActionNotWired(id);
      await handler(item, deps);
    }
  }
}
