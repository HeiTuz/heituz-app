import { create } from "zustand";

/**
 * Buttons elsewhere ("connect account", "view credit plans") open the account section of the settings and put keyboard focus on
 * the block they mean. The request is kept until the settings page has mounted that block and taken it, so it works whether the
 * page was already open or not.
 */
export type AccountFocusTarget = "connections" | "plan";

interface SettingsFocusState {
  readonly target: AccountFocusTarget | null;
  readonly request: (target: AccountFocusTarget) => void;
  readonly take: (target: AccountFocusTarget) => boolean;
}

export const useSettingsFocus = create<SettingsFocusState>((set, get) => ({
  target: null,
  request: (target) => set({ target }),
  take: (target) => {
    if (get().target !== target) return false;
    set({ target: null });
    return true;
  },
}));

/**
 * Puts focus on the block once it is on the page, when that block was asked for; the request is used up. A block that is not
 * mounted yet (`null`) leaves the request for the render that does mount it.
 */
export function focusIfAsked(target: AccountFocusTarget, element: Pick<HTMLElement, "focus" | "scrollIntoView"> | null): boolean {
  if (!element || !useSettingsFocus.getState().take(target)) return false;
  element.scrollIntoView?.({ block: "start" });
  element.focus();
  return true;
}
