import { useEffect, type RefObject } from "react";

const DESKTOP_QUERY = "(min-width: 681px)";

/** An empty prompt takes the focus when it appears on a desktop-width screen; on a phone that would open the keyboard over the screen. */
export function useFocusEmptyPrompt(textareaRef: RefObject<HTMLTextAreaElement | null>, enabled: boolean): void {
  useEffect(() => {
    const field = textareaRef.current;
    if (!enabled || !field || field.value !== "") return;
    if (typeof window.matchMedia === "function" && window.matchMedia(DESKTOP_QUERY).matches) field.focus();
  }, [enabled, textareaRef]);
}
