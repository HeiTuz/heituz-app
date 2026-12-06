/**
 * How much larger the browser's font size has made the rem than its 16px default (1 at the default).
 * For a JS constant that stands in for a size the CSS draws from the rem tokens (a menu's height, a bar's clearance): multiply it by this.
 * Measured values (`getBoundingClientRect`, computed styles) are px already and are not multiplied. Call it where the size is used, not once at load:
 * the person can change the browser's font size while the app is open.
 */
export function rootScale(): number {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") return 1;
  const px = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  return px > 0 ? px / 16 : 1;
}

/**
 * `rootScale()` that never goes below 1: for a JS constant that clears a box made of fixed px and 44px touch controls, which a
 * smaller root font does not shrink (a bar pinned at `bottom: 64px`, a `react-flow__controls` column). A larger root still grows it.
 */
export function rootScaleFloor(): number {
  return Math.max(1, rootScale());
}
