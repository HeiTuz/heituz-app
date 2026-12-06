import type { GenerateItem } from "../../types";
import type { Translate, ResultActionHandler, ResultActionHandlers } from "./run";

/**
 * The implementations every surface shares for the actions `run.ts` leaves to a handler: save, copy, trash, show in the library, run again, add
 * to the open workflow. A surface that needs something of its own (a focus to restore after a delete, the details dialog for "info", the
 * selection for "compare") hands in its own handler and that one wins. Heavy modules are loaded when an action runs, as in `run.ts`.
 *
 * Nothing here starts a generation by itself. "Run again" goes through `submitEditAgain`, which is the create form's own path: the plan
 * dialog first, the user's confirmation, then the start (invariant I1).
 */

const save: ResultActionHandler = async (item) => {
  const { downloadResult } = await import("../resultMediaActions");
  downloadResult(item);
};

const copy: ResultActionHandler = async (item, deps) => {
  const [{ copyResultImage, resultMediaSource }, { extractLastFrame, isVideoItem }, { useAppStore }] = await Promise.all([
    import("../resultMediaActions"), import("../videoMedia"), import("../../store/useAppStore"),
  ]);
  const video = isVideoItem(item);
  const toast = useAppStore.getState().showToast;
  await copyResultImage(
    () => video ? extractLastFrame(resultMediaSource(item)) : resultMediaSource(item),
    () => toast(deps.t(video ? "toast.frameCopied" : "toast.imageCopied")),
    () => toast(deps.t("toast.copyFailed"), true),
  );
};

const trash: ResultActionHandler = async (item) => {
  const { useAppStore } = await import("../../store/useAppStore");
  await useAppStore.getState().trashHistoryItem(item);
};

/** The library opens with this result picked. Marking the create screen's current result as seen keeps that pick, as the agent's "show in library" does. */
const showInLibrary: ResultActionHandler = async (item) => {
  const [{ runLeaveGuarded }, { openLibrary }, { getGalleryItemKey }, { useAppStore }] = await Promise.all([
    import("../leaveGuard"), import("../navigate"), import("../galleryNavigation"), import("../../store/useAppStore"),
  ]);
  await runLeaveGuarded(() => {
    const state = useAppStore.getState();
    state.setLibrarySelection("results", getGalleryItemKey(item));
    useAppStore.setState({ libraryStudioSeen: state.currentImage ? getGalleryItemKey(state.currentImage) : null });
    openLibrary("results");
  });
};

/**
 * Run again with the same settings: the setup the result came from, whole, goes to the create form's confirmed plan (the dialog that shows
 * the cost and asks first). A setup only partly known, with uploads that must be attached again, or without a prompt cannot be run from here, so the
 * restore table opens instead; a request that is in doubt on the form's side is refused with the reason.
 */
const rerun: ResultActionHandler = async (item, deps) => {
  const [{ resolveRestoreSource }, { editAgainReadiness, editedBindings }, { submitEditAgain }, { openSettingsRestore }, { useFormRunStore }, { useAppStore }] = await Promise.all([
    import("../restoreSource"), import("../editAgainModel"), import("../../store/editAgain"), import("../../store/settingsRestore"),
    import("../../store/formRunState"), import("../../store/useAppStore"),
  ]);
  const source = await resolveRestoreSource(item);
  const ready = editAgainReadiness(source);
  const prompt = ready.kind === "ready" && typeof ready.bindings.prompt === "string" ? ready.bindings.prompt : "";
  if (ready.kind !== "ready" || ready.unresolvedUploads > 0 || prompt.trim() === "") {
    await openSettingsRestore(item);
    return;
  }
  const hash = source?.workflowHash;
  const inDoubt = Boolean(hash) && useFormRunStore.getState().templateHolds.some((entry) => entry.hold.intentKey === `template:${hash}`);
  if (inDoubt) {
    useAppStore.getState().showToast(deps.t("result.unavailable.held"), true);
    return;
  }
  await submitEditAgain(item, editedBindings(ready.bindings, prompt, {}));
};

/** A new workflow is named after the first picture's prompt, so the list of workflows tells them apart. */
const TITLE_LIMIT = 40;
const titleOf = (item: GenerateItem): string | undefined => {
  const text = (item.userPrompt ?? item.prompt ?? "").trim().replace(/\s+/g, " ");
  return text ? text.slice(0, TITLE_LIMIT) : undefined;
};

/**
 * Opens a new workflow with these results as its first nodes and shows it. The leave guard is asked first (the node screen is another
 * screen); a session that could not be created (its save failed, which says so itself) leaves everything as it was.
 */
export async function openInNewWorkflow(items: readonly GenerateItem[], t: Translate): Promise<void> {
  const [{ runLeaveGuarded }, { navigateTo }, { useAppStore }] = await Promise.all([
    import("../leaveGuard"), import("../navigate"), import("../../store/useAppStore"),
  ]);
  if (items.length === 0 || !await runLeaveGuarded(() => undefined)) return;
  const before = useAppStore.getState().sessions.length;
  await useAppStore.getState().createAndSwitchSession(titleOf(items[0]!));
  const store = useAppStore.getState();
  // A session that was made is in the list now; one that could not be made (its save failed, which says so itself) is not.
  if (store.activeSessionId === null || store.sessions.length <= before) return;
  for (const item of items) store.createRootNodeFromHistoryItem(item);
  navigateTo("node");
  store.showToast(t("toast.nodeRootCreated"));
}

/** Adds the result to the workflow that is open, and says which one (by its name). */
const toWorkflowAppend: ResultActionHandler = async (item) => {
  const [{ runLeaveGuarded }, { activeSessionTitleOf }, { resultsText }, { useAppStore }] = await Promise.all([
    import("../leaveGuard"), import("../nodeSessionTitle"), import("../../i18n/uiResults"), import("../../store/useAppStore"),
  ]);
  if (!await runLeaveGuarded(() => undefined)) return;
  const store = useAppStore.getState();
  if (store.activeSessionId === null) return;
  const name = activeSessionTitleOf(store.sessions, store.activeSessionId);
  store.createRootNodeFromHistoryItem(item);
  const locale = useAppStore.getState().locale;
  store.showToast(name ? resultsText(locale, "appendedNamed", { name }) : resultsText(locale, "appended"));
};

/** What `useResultActions` fills in under a surface's own handlers. "info" and "compare" have none: they need the surface's dialog and selection. */
export const DEFAULT_RESULT_HANDLERS: ResultActionHandlers = { save, copy, trash, showInLibrary, rerun, toWorkflowAppend };
