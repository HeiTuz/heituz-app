import type { ReactNode } from "react";

/**
 * An icon with the number of images being made drawn on its corner (S5), or the icon alone when nothing is. The count is for the eye:
 * the item's name does not change while it runs, so a spec or a screen reader finds the same button.
 */
export function MakingMark({ count, children }: { readonly count: number; readonly children: ReactNode }) {
  return (
    <span className="ui-sidenav__icon nav-rail__icon" data-making={count > 0 ? "1" : undefined}>
      {children}
      {count > 0 ? <span className="nav-rail__progress" aria-hidden="true">{count > 9 ? "9+" : count}</span> : null}
    </span>
  );
}
