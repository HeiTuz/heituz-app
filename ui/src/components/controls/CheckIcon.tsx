import { PhosphorIcon } from "../icons/PhosphorIcon";

/**
 * Check / selected glyph.
 *
 * Replaces the check dingbat used as a selection marker. Kept decorative: selection state
 * is announced through `aria-pressed` / `aria-current` on the control itself, not by the
 * mark.
 */
export function CheckIcon({ className, size = 14 }: { className?: string; size?: number } = {}) {
  return <PhosphorIcon name="check" size={size} className={className} />;
}
