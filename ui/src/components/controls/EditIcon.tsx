import { PhosphorIcon } from "../icons/PhosphorIcon";

/**
 * Pencil / edit glyph.
 *
 * Replaces the pencil dingbat that three surfaces were using as a rename affordance.
 * A text glyph renders at a different weight and baseline per font fallback, and a
 * screen reader announces it as "lower right pencil" instead of the action — the
 * button's own `aria-label` carries the meaning, so the mark stays decorative.
 */
export function EditIcon({ size }: { size?: number } = {}) {
  return <PhosphorIcon name="pencil-simple" size={size} />;
}
