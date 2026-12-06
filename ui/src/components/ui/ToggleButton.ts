/**
 * Re-exported as they are. Two facts a test has to know:
 * - the label is rendered twice, as the visible span and as an aria-hidden twin, so `textContent` of a toggle reads "칩칩": match by role
 *   (`getByRole("button", { name })`) and `aria-pressed`, not by text;
 * - like every astryx button it carries an empty `role="status"` live region and disables through `aria-disabled`, not the `disabled` attribute.
 */
export { ToggleButton, ToggleButtonGroup } from "@astryxdesign/core/ToggleButton";
export type { ToggleButtonProps, ToggleButtonGroupProps } from "@astryxdesign/core/ToggleButton";
