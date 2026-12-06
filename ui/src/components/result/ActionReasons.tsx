import { useId, type ReactNode } from "react";
import type { ShownActionView } from "../../hooks/useResultActions";

/**
 * Why a button of a result row cannot be pressed, said in words next to the row. A hint (`title`) is a hover on a desktop and nothing on a phone, so a
 * button that is off for a reason names it where it can be read; the same words are the button's description, so a screen reader hears them too.
 * The reason is the dictionary's own words for an action that cannot run now, the one text the "more" menu shows under an item. Reasons shared by several buttons are said once.
 */
export interface ReasonNote {
  /** The id to put on a button as `aria-describedby`, or undefined when that button can be pressed. */
  readonly describedBy: (view: Pick<ShownActionView, "available" | "reason">) => string | undefined;
  /** The line to draw next to the row, or null when every button can be pressed. */
  readonly note: ReactNode;
}

export function useReasonNote(views: readonly Pick<ShownActionView, "available" | "reason">[], className = "result-actions__why"): ReasonNote {
  const id = useId();
  const reasons = [...new Set(views.filter((view) => !view.available && view.reason).map((view) => view.reason as string))];
  return {
    describedBy: (view) => (!view.available && view.reason ? id : undefined),
    note: reasons.length > 0 ? <p id={id} className={className}>{reasons.join(" · ")}</p> : null,
  };
}
