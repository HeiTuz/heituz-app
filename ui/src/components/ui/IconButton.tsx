import type { ReactNode } from "react";
import { IconButton as AstryxIconButton } from "@astryxdesign/core/IconButton";
import type { ButtonProps } from "./Button";
import { Hint } from "./Hint";
import { titleProps, useHintSupported } from "./anchorSupport";

/**
 * A square button that shows only `icon`. `label` is required by the type: it is the accessible name (aria-label), since the icon says nothing
 * to a screen reader. Pass `title` as well when sighted users need the hint, usually the same words (a hint on the first hover or focus, see `Button`).
 * Everything else is as in `Button`: `disabled` is `aria-disabled`, className, id and data-testid are on the `<button>`, and the button carries
 * astryx's empty `role="status"` live region.
 */
export type IconButtonProps = Omit<ButtonProps, "label" | "children" | "endContent" | "icon"> & {
  label: string;
  icon: ReactNode;
};

export function IconButton({ label, icon, disabled, title, type = "button", ...rest }: IconButtonProps) {
  const hinted = useHintSupported() && Boolean(title);
  const button = <AstryxIconButton {...rest} {...titleProps(title, hinted)} type={type} label={label} icon={icon} isDisabled={disabled} />;
  return hinted ? <Hint content={title}>{button}</Hint> : button;
}
