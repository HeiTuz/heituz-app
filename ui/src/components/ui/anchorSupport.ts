import { useSyncExternalStore } from "react";

// astryx positions tooltips, menus and popovers with CSS anchor positioning (Chrome 125+, Safari 26+, Firefox 147+). Below that
// the layers still open and dismiss but are not placed next to their trigger. The wrappers read this once, on the client:
// server rendering and tests see false, so the markup they render never depends on the browser.
const noopSubscribe = () => () => {};

export function anchorPositioningSupported(): boolean {
  return typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("anchor-name", "--a");
}

export function useAnchorSupported(): boolean {
  return useSyncExternalStore(noopSubscribe, anchorPositioningSupported, () => false);
}

export function hoverAvailable(): boolean {
  return typeof matchMedia !== "undefined" && matchMedia("(hover: hover)").matches;
}

/** Hints (tooltips) need a hover and a placeable layer: off on phones and where CSS anchor positioning is missing. */
export function useHintSupported(): boolean {
  return useSyncExternalStore(noopSubscribe, () => anchorPositioningSupported() && hoverAvailable(), () => false);
}

/** The attribute a title becomes: the description for a hint that is shown, the native title otherwise. Not in astryx's types, so spread. */
export function titleProps(title: string | undefined, hinted: boolean): { title?: string; "aria-description"?: string } {
  if (!title) return {};
  return hinted ? { "aria-description": title } : { title };
}
