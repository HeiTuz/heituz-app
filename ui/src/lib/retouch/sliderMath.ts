/** Pure helpers behind the retouch sliders and number boxes: step snapping, keyboard steps, fine drag and typed-value checks. */

/** A fine drag (Shift held) moves the value by this fraction of what the same pixels would move it normally. */
export const FINE_DRAG_RATIO = 0.1;

export function decimalsOf(step: number): number {
  let digits = 0;
  while (digits < 6 && Math.abs(Math.round(step * 10 ** digits) - step * 10 ** digits) > 1e-9) digits += 1;
  return digits;
}

/** Rounds to the nearest multiple of step, then keeps the result inside min..max without float noise. */
export function snapToStep(value: number, min: number, max: number, step: number): number {
  const snapped = Number((Math.round(value / step) * step).toFixed(decimalsOf(step)));
  return Math.max(min, Math.min(max, snapped));
}

/** Digits a hint can show without trailing zeros or binary noise. */
export function formatStep(value: number): string {
  return String(Number(value.toFixed(6)));
}

/** Arrow, Shift+arrow and Alt+arrow amounts for a slider whose drag resolution is `dragStep`. */
export function sliderKeySteps(dragStep: number, keyStep: number): { arrow: string; shift: string; alt: string } {
  return { arrow: formatStep(keyStep), shift: formatStep(keyStep * 10), alt: formatStep(dragStep) };
}

/** Signed change for one key press on a slider, or null when the key does not step it. Alt is the finest step, Shift ten times the normal one. */
export function keyboardDelta(key: string, mods: { shift: boolean; alt: boolean }, step: number, keyStep: number): number | null {
  const direction = key === "ArrowRight" || key === "ArrowUp" ? 1 : key === "ArrowLeft" || key === "ArrowDown" ? -1 : 0;
  const page = key === "PageUp" ? 1 : key === "PageDown" ? -1 : 0;
  if (direction === 0 && page === 0) return null;
  if (page !== 0) return page * keyStep * 10;
  return direction * (mods.alt ? step : mods.shift ? keyStep * 10 : keyStep);
}

export function fineDragValue(start: number, dx: number, width: number, min: number, max: number, step: number): number {
  return snapToStep(start + (dx / Math.max(1, width)) * (max - min) * FINE_DRAG_RATIO, min, max, step);
}

export type NumberDraft = { kind: "ok"; value: number } | { kind: "invalid" };

/** A typed number is applied only when it parses and lies inside min..max; nothing is silently clamped. */
export function parseNumberDraft(raw: string, min: number, max: number): NumberDraft {
  const value = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(value) || value < min - 1e-9 || value > max + 1e-9) return { kind: "invalid" };
  return { kind: "ok", value };
}
