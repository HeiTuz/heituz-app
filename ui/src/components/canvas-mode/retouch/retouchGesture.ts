import { createContext, useContext } from "react";

/** Opens and closes one undo step around a drag: everything the recipe changes in between is one step. */
export interface RetouchGestureApi {
  begin(): void;
  end(): void;
}

/** The panel provides it to the sliders, handles and curve points inside it; outside a panel there is none and every change is its own step. */
export const RetouchGestureContext = createContext<RetouchGestureApi | null>(null);

export function useRetouchGesture(): RetouchGestureApi | null {
  return useContext(RetouchGestureContext);
}

/**
 * Starts a gesture now and ends it when the pointer lifts or is cancelled, wherever that happens. The listeners sit on the
 * window in the bubbling phase, so the control's own pointerup handler (which may still write the recipe) runs before the
 * gesture ends.
 */
export function trackPointerGesture(api: RetouchGestureApi | null | undefined): void {
  if (!api) return;
  api.begin();
  const finish = () => {
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("pointercancel", finish);
    api.end();
  };
  window.addEventListener("pointerup", finish);
  window.addEventListener("pointercancel", finish);
}
