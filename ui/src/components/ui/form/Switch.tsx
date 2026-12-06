import type { ReactNode } from "react";
import { Switch as AstryxSwitch } from "@astryxdesign/core/Switch";

/**
 * An on/off switch on the astryx Switch, with the props of the app's old `controls/Toggle` (`checked`, `onChange(next)`, `disabled`, `className`,
 * `id`, `describedBy`). `label` is a string and is the accessible name; `isLabelHidden` keeps it off the screen (the old `ariaLabel` case).
 * - `stateLabel` is text drawn beside the switch that says what it is now ("on", "off") while `label` stays the name: a settings row whose name is
 *   its title and whose visible word is the state. It is `aria-hidden` (the switch announces its own state), so it is never read twice. A tap on it
 *   does not flip the switch.
 * - `data-*` attributes land on the outer box, like `data-testid` (with `stateLabel`, on the box that holds the switch and its word, with `className`).
 * Where astryx differs, and so where a test changes:
 * - `className`, `data-testid` and `id` land on the OUTER box (`div.astryx-switch-field`), not on the control. The `<input type="checkbox" role="switch">`
 *   inside has an id astryx generates. Select it with `getByRole("switch", { name })` or by its label, and read the state with `aria-checked`/`checked`.
 * - a disabled switch is `aria-disabled="true"` on the input, not the `disabled` attribute.
 */
export type SwitchProps = {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  isLabelHidden?: boolean;
  description?: string;
  stateLabel?: ReactNode;
  disabled?: boolean;
  /** The id of text that says more about the switch, such as why it is locked (aria-describedby). */
  describedBy?: string;
  size?: "sm" | "md";
  labelPosition?: "start" | "end";
  className?: string;
  id?: string;
  "data-testid"?: string;
} & { [attribute in `data-${string}`]?: string | boolean };

export function Switch({ checked, onChange, disabled, describedBy, stateLabel, className, ...rest }: SwitchProps) {
  // With a state word the switch sits in a box of its own, and that box carries what a row addresses: the class and every data-* attribute.
  const outer = stateLabel !== undefined;
  const attributes = Object.entries(rest).filter(([name]) => name.startsWith("data-"));
  const own = (outer ? Object.fromEntries(Object.entries(rest).filter(([name]) => !name.startsWith("data-"))) : rest) as typeof rest;
  const control = (
    <AstryxSwitch
      {...own}
      className={outer ? undefined : className}
      value={checked}
      isDisabled={disabled}
      aria-describedby={describedBy}
      onChange={(next) => onChange(next)}
    />
  );
  if (!outer) return control;
  return (
    <span {...Object.fromEntries(attributes)} className={`ui-switch-state${className ? ` ${className}` : ""}`}>
      {control}
      <span className="ui-switch-state__text" aria-hidden="true">{stateLabel}</span>
    </span>
  );
}
