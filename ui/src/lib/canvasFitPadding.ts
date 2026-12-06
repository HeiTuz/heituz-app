import type { FitViewOptions } from "@xyflow/react";
import { rootScale, rootScaleFloor } from "./rootScale";

/**
 * Fit padding for the node studio: the sidebar floats over the canvas's left edge (its tab column, and the panel when
 * one is open), so a plain ratio would fit nodes underneath it. The left side keeps the sidebar's measured width clear.
 *
 * On a phone (the same breakpoint as the sidebar's phone rules in node-studio-shell.css) the sidebar spans the whole canvas: its
 * tabs are a strip along the top edge and its panel a sheet from the bottom edge. Its width is then the canvas width, and
 * reading it as a left margin would leave no room to fit into and send the nodes off screen. The strip's height is cleared at
 * the top instead and the sides keep a plain ratio.
 */
const PHONE_SIDEBAR_QUERY = "(max-width: 680px)";
const PHONE_TAB_STRIP_HEIGHT = 52;

export function canvasFitPadding(): NonNullable<FitViewOptions["padding"]> {
  if (window.matchMedia(PHONE_SIDEBAR_QUERY).matches) {
    const strip = document.querySelector(".node-studio-sidebar__tabs")?.getBoundingClientRect().height || PHONE_TAB_STRIP_HEIGHT * rootScale();
    const canvasTop = document.querySelector(".node-canvas")?.getBoundingClientRect().top ?? 0;
    const toolbarBottom = document.querySelector(".node-studio-toolbar")?.getBoundingClientRect().bottom ?? canvasTop;
    return { top: `${Math.round(Math.max(strip, toolbarBottom - canvasTop)) + 8 * rootScale()}px`, right: 0.08, bottom: `${bottomClearance()}px`, left: 0.08 };
  }
  const sidebar = Math.max(44, document.querySelector(".node-studio-sidebar")?.getBoundingClientRect().width ?? 0);
  return { top: 0.08, right: 0.08, bottom: `${bottomClearance()}px`, left: `${Math.round(sidebar + 24 * rootScale())}px` };
}

// The multi-selection bar floats over the canvas's bottom edge: its offset plus one row (two on a phone, where its counts take a row
// of their own). It floors the root scale at 1: the bar is mostly fixed px, so a small root must not shrink the clearance. Fitted nodes stay above that, but never more than a third of a short canvas.
const SELECTION_BAR_CLEARANCE = 112;
const SELECTION_BAR_CLEARANCE_PHONE = 164;

function bottomClearance(): number {
  const height = document.querySelector(".node-canvas")?.getBoundingClientRect().height ?? 0;
  const bar = (window.matchMedia("(max-width: 800px)").matches ? SELECTION_BAR_CLEARANCE_PHONE : SELECTION_BAR_CLEARANCE) * rootScaleFloor();
  return Math.round(height > 0 ? Math.max(height * 0.08, Math.min(bar, height / 3)) : bar);
}

// Fitting a big graph must not shrink its buttons and text below what can be read or tapped: a phone keeps 1, a desktop 0.8, and
// a graph that does not fit at that zoom is reached by panning. Lazy like padding, since it reads the viewport.
const PHONE_MIN_ZOOM = 1;
const DESKTOP_MIN_ZOOM = 0.8;

export function canvasMinZoom(): number {
  return window.matchMedia(PHONE_SIDEBAR_QUERY).matches ? PHONE_MIN_ZOOM : DESKTOP_MIN_ZOOM;
}

// React Flow reads padding when fitting, after mounting or a sidebar panel toggle.
export const canvasFitViewOptions = {
  maxZoom: 1,
  get minZoom() { return canvasMinZoom(); },
  get padding() { return canvasFitPadding(); },
} satisfies FitViewOptions;

/**
 * One call shape for every post-mutation fitView: maxZoom 1 keeps a small (e.g. 2-node) template
 * graph from being blown up so far the create button scrolls off screen. padding is a lazy getter
 * so importing this module never touches the DOM; it is only read when a fit actually runs.
 */
export function canvasFitViewCall(duration = 180) {
  return {
    maxZoom: 1,
    get minZoom() { return canvasMinZoom(); },
    get padding() { return canvasFitPadding(); },
    duration,
  } satisfies FitViewOptions;
}
