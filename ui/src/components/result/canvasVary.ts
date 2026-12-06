import { confirmReplaceDraft } from "../../lib/resultReference";
import { continueFromItem } from "../../lib/continueFromItem";
import type { ResultActionHandler } from "../../lib/resultActions/run";
import { requestPromptFocus } from "../../store/promptFocus";
import { useAppStore } from "../../store/useAppStore";

const CANVAS_MODE_PROMPT_ID = "canvas-mode-context";
const CANVAS_MODE_PROMPT_NAME = "Canvas Mode";
const CANVAS_MODE_PROMPT_TEXT = [
  "Canvas Mode context:",
  "The user edited or annotated the reference image on a canvas.",
  "If the image is a blank white canvas or paper with user-drawn strokes, treat those strokes as source content and preserve/complete them.",
  "If the image is an existing picture with circles, arrows, sticky notes, handwritten marks, or memo notes over it, treat those marks as edit instructions. Apply the instruction, then remove the marks from the final image unless explicitly asked to keep them.",
  "Infer the intended edit from the canvas marks and memo text. Preserve unrelated image content.",
].join("\n");

/**
 * "Vary" from the canvas details: the canvas stays the screen (a result made inside it must not take the canvas away from the picture being
 * edited), the picture becomes the draft's reference and the canvas context is added to the prompt, so the model reads the marks as instructions.
 */
export const varyOnCanvas: ResultActionHandler = async (item, deps) => {
  const store = useAppStore.getState();
  if (!await confirmReplaceDraft(item)) return;
  let hasPrompt: boolean;
  try {
    ({ hasPrompt } = await continueFromItem(item));
  } catch {
    store.showToast(deps.t("toast.forkFailed"), true);
    return;
  }
  store.insertPromptToComposer({ id: CANVAS_MODE_PROMPT_ID, name: CANVAS_MODE_PROMPT_NAME, text: CANVAS_MODE_PROMPT_TEXT });
  requestPromptFocus();
  store.showToast(deps.t(hasPrompt ? "toast.forkStarted" : "toast.forkStartedNoPrompt"));
};
