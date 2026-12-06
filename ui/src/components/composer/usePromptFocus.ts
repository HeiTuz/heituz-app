import { useEffect, type RefObject } from "react";
import { answerPromptFocus, usePromptFocusRequest } from "../../store/promptFocus";

/** Lets the prompt field answer a pending request to focus it, whether it was asked before the field mounted or after. */
export function usePromptFocus(textareaRef: RefObject<HTMLTextAreaElement | null>): void {
  const pending = usePromptFocusRequest((state) => state.pending);
  useEffect(() => {
    if (pending) answerPromptFocus(textareaRef.current);
  }, [pending, textareaRef]);
}
