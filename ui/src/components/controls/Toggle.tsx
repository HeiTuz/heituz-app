import type { ReactNode } from "react";
import { Switch } from "../ui";
import { plainText } from "../ui/form/plainText";

type Props = {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: ReactNode;
  ariaLabel?: string;
  className?: string;
  disabled?: boolean;
  id?: string;
  /** The id of text that says more about the switch, such as why it is locked (aria-describedby). */
  describedBy?: string | undefined;
};

/**
 * Toggle — switch for a genuine on/off. Multi-value choices belong in Segmented or Select, never a toggle.
 * It is the astryx Switch (ui/Switch) with the props this control always took:
 * - the name is `ariaLabel` when there is one, else the text of `label`. With only `ariaLabel` the name is not drawn; with only `label` it is the
 *   visible text, and a tap on it flips the switch. With both (a settings row whose name is its title and whose visible text is "on"/"off") the
 *   switch carries the name and the text is drawn beside it.
 * - `className` and `id` are on the outer box (astryx cannot put them on the input), and a disabled switch is `aria-disabled`, not `disabled`.
 *   The role is switch on an `<input type="checkbox">`: select it with `getByRole("switch", { name })` and read `aria-checked`/`checked`.
 */
export function Toggle({ checked, onChange, label, ariaLabel, className, disabled, id, describedBy }: Props) {
  const text = label ? plainText(label) : "";
  const common = { checked, onChange, disabled, describedBy };
  if (text && ariaLabel && text !== ariaLabel) {
    return (
      <span className={`ctl-toggle ctl-toggle--text${className ? ` ${className}` : ""}`} id={id}>
        <Switch {...common} label={ariaLabel} isLabelHidden />
        <span aria-hidden="true">{text}</span>
      </span>
    );
  }
  const name = ariaLabel ?? text;
  return <Switch {...common} label={name} isLabelHidden={!text} className={`ctl-toggle${className ? ` ${className}` : ""}`} id={id} />;
}
