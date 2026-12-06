/**
 * Re-exported as it is. `keys` is a "+" joined chord ("mod+k"); "mod" is the platform modifier (Command on Apple platforms, Ctrl
 * elsewhere). It renders `<span role="img" aria-label="Ctrl + K">` with the glyphs aria-hidden, so the accessible name is the spoken
 * chord and a test reads it through the role, not through the visible text.
 */
export { Kbd } from "@astryxdesign/core/Kbd";
export type { KbdProps } from "@astryxdesign/core/Kbd";
