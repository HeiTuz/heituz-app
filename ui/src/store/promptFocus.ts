import { create } from "zustand";

/**
 * "Put the cursor in the prompt" as a request the prompt field answers when it is on screen. Whoever asks (restoring a result's
 * settings, starting from a result) has usually just switched screens, so the field may not exist yet: it takes the request
 * when it mounts, or at once when it already is there.
 */
export const usePromptFocusRequest = create<{ pending: boolean }>(() => ({ pending: false }));

export function requestPromptFocus(): void {
  usePromptFocusRequest.setState({ pending: true });
}

type PromptField = Pick<HTMLTextAreaElement, "focus" | "setSelectionRange" | "value">;

/** The prompt field's answer: with no field on screen the request waits; with one, it takes the focus, cursor after its text. */
export function answerPromptFocus(field: PromptField | null): void {
  if (!field || !usePromptFocusRequest.getState().pending) return;
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
  usePromptFocusRequest.setState({ pending: false });
}

/**
 * "Put the focus on the generate button" (the way "make it again with another model" ends). Like the prompt's request it is answered by the
 * button when it is on screen: on a phone the button lives in the prompt sheet, so the request also opens the sheet (the create screen reads it)
 * and the button takes it when it mounts.
 */
export const useGenerateFocusRequest = create<{ pending: boolean }>(() => ({ pending: false }));

export function requestGenerateFocus(): void {
  useGenerateFocusRequest.setState({ pending: true });
}

export function clearGenerateFocus(): void {
  useGenerateFocusRequest.setState({ pending: false });
}

type GenerateField = Pick<HTMLButtonElement, "focus" | "disabled">;

/** The button's answer: it takes the request whenever it is on screen, and takes the focus only while it can be pressed (a held-off button keeps nothing). */
export function answerGenerateFocus(button: GenerateField | null): void {
  if (!button || !useGenerateFocusRequest.getState().pending) return;
  if (!button.disabled) button.focus();
  useGenerateFocusRequest.setState({ pending: false });
}
