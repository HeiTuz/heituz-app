import type { LayerToastConfig } from "@astryxdesign/core/Layer";

/**
 * astryx's viewport pads the card by its `--spacing-4` (1rem) inside its own edge: the card sits at the inset plus this, so each inset below is the
 * wanted edge minus it. Both are rem, so the edge keeps its place when the browser's font size is changed.
 */
const CARD_PAD = "var(--spacing-4)";
const edge = (token: string) => `${token} - ${CARD_PAD}`;

/**
 * Where the toast stack sits, the one place that says it (the legacy stack said it in toast-modal.css and toast-mobile.css; the astryx host reads this).
 * The wanted edges are those of the card (the app's spacing steps, so they follow the root font size):
 * - A desktop: the bottom-right corner, 24px in from the window's edges, and above the workflow screen's output review bar while that is up
 *   (`--node-review-bar-h`, which the bar puts on the body; it is 0 where there is no bar).
 * - A phone (the app's 800px): 16px in from both sides. Most screens have a bar of their own at the bottom, the tab bar (`--mobile-nav-h`) and under
 *   the offline preview's strip (`--preview-banner-h`), so the stack sits above them, 8px clear (and above the output review bar, as on a desktop). The
 *   create screen has no top bar and the bar that opens its prompt sheet sticks to the bottom, so its toasts come in from the top, 12px below the safe
 *   area or below the screen's own head, whichever is lower (the head says where it ends in `--create-head-bottom`).
 * astryx lets a toast inset be a CSS length: the strings below are `calc()`s of the app's own custom properties.
 */
export function toastHostOf(isMobile: boolean, create: boolean): LayerToastConfig {
  const length = (css: string) => css as unknown as number;
  if (!isMobile) return { position: "bottomEnd", maxVisible: 5, inset: { bottom: length(`calc(var(--node-review-bar-h, 0px) + ${edge("var(--sp-6)")})`), end: length(`calc(${edge("var(--sp-6)")})`) } };
  // 16px in from both sides is the card pad itself: no inset.
  const sides = { start: 0, end: 0 };
  if (create) return { position: "topEnd", maxVisible: 5, inset: { ...sides, top: length(`calc(max(env(safe-area-inset-top, 0px), var(--create-head-bottom, 0px)) + ${edge("var(--sp-3)")})`) } };
  return { position: "bottomEnd", maxVisible: 5, inset: { ...sides, bottom: length(`calc(var(--mobile-nav-h) + var(--preview-banner-h, 0px) + var(--node-review-bar-h, 0px) + ${edge("var(--sp-2)")})`) } };
}
