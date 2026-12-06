import type { ReactNode } from "react";

/**
 * Wraps a menu or a button that sits on a node. The canvas drags a node by any point of it and moves a selected node with the arrow keys, and a
 * menu's popup is a React child of the node even though it is drawn in the top layer, so its keys and drags would reach the node. This stops
 * them there: Escape and Tab still pass (the layers close on Escape, focus moves on Tab).
 */
export function NodeMenuScope({ children }: { children: ReactNode }) {
  return <span className="image-node__menu-scope nodrag nopan nokey" onKeyDown={(event) => { if (event.key !== "Escape" && event.key !== "Tab") event.stopPropagation(); }}>{children}</span>;
}
