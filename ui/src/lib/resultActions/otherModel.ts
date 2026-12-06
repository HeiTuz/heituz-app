import type { CreditAlternative } from "../completionToast";
import type { GenerateItem, ImageModel, Provider } from "../../types";

/**
 * "Make again with another model" under a result: the result's settings go to the create form, the form's model becomes the credit model that
 * was offered, and the keyboard focus stops on the generate button. Nothing is sent. The run goes through the plan dialog as ever (the
 * cost, the question, then the start), so this is a way to the form and never a way past it.
 */

/** The settings of the result that carry over to another model: the prompt and the options a model reads (size, quality, format...). Not the lane, the model or the references. */
const CARRIED = ["prompt", "size", "quality", "format", "moderation", "promptMode"] as const;

/** The draft is this result's own prompt and nothing else: no attached picture, no other words. */
function isThisResultsDraft(state: { prompt: string; trayItems: readonly { kind: string }[] }, item: GenerateItem): boolean {
  return state.prompt.trim() === (item.userPrompt ?? item.prompt ?? "").trim() && !state.trayItems.some((entry) => entry.kind === "attachment");
}

export async function tryOtherModel(item: GenerateItem, alternative: CreditAlternative): Promise<void> {
  const [{ useAppStore }, { runLeaveGuarded }, { navigateTo }, { resolveRestoreSource }, { applyFormBindings }, { confirmReplaceDraft }, { requestGenerateFocus }] = await Promise.all([
    import("../../store/useAppStore"), import("../leaveGuard"), import("../navigate"), import("../restoreSource"), import("../../store/applyFormBindings"),
    import("../resultReference"), import("../../store/promptFocus"),
  ]);
  if (!await runLeaveGuarded(() => undefined)) return;
  const store = useAppStore.getState();
  // The same question "vary" asks before it replaces a draft: the prompt and the options below are overwritten, so what the user was writing is asked about first.
  // A form that still holds exactly this result's prompt (the usual state right after making it) loses nothing, so it is not asked.
  if (!isThisResultsDraft(store, item) && !await confirmReplaceDraft(item)) return;
  const source = await resolveRestoreSource(item);
  store.setProvider(alternative.provider as Provider);
  store.setImageModel(alternative.modelId as ImageModel);
  // The model comes first: a value is applied only where the form can take it with the model that is now chosen.
  if (source) {
    applyFormBindings(source.bindings, new Set(CARRIED.filter((key) => key in source.bindings)));
    // The draft was replaced (the question above was answered yes), so the references of the old draft go too: the result's prompt never meets someone else's pictures.
    store.clearReferences();
  }
  navigateTo("classic");
  // The focus is a request the create screen answers: on a phone it opens the prompt sheet, where the generate button is, and the button takes it when it is there.
  requestGenerateFocus();
}
