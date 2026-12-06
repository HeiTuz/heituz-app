import type { ReactNode } from "react";
import { PhosphorIcon } from "../icons/PhosphorIcon";
// The plain modules of the ui layer, not its index: the index also loads every stylesheet and overlay, and ChipRow is imported by composer code
// that tests load straight from source.
import { IconButton } from "../ui/IconButton";
import { ToggleButton } from "../ui/ToggleButton";
import { plainText } from "../ui/form/plainText";

type ChipProps = {
  selected?: boolean;
  onSelect?: () => void;
  onRemove?: () => void;
  removeLabel?: string;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
  title?: string;
};

/**
 * Chip — a selectable pill: the astryx ToggleButton (ui/ToggleButton), with a remove button beside it when `onRemove` is given. The outer
 * `.ctl-chip` only lines the two up; the pill, its edge and its selected look are the ToggleButton's.
 */
export function Chip({ selected, onSelect, onRemove, removeLabel, disabled, className, children, title }: ChipProps) {
  return (
    <span className={`ctl-chip${className ? ` ${className}` : ""}`}>
      <ToggleButton
        size="sm"
        label={plainText(children)}
        isPressed={onSelect ? Boolean(selected) : undefined}
        onPressedChange={() => onSelect?.()}
        isDisabled={disabled}
        tooltip={title}
      >
        {children}
      </ToggleButton>
      {onRemove ? (
        <IconButton size="sm" variant="ghost" label={removeLabel ?? ""} icon={<PhosphorIcon name="x" size={8} />} disabled={disabled} onClick={onRemove} />
      ) : null}
    </span>
  );
}

type ChipRowProps = {
  className?: string;
  children: ReactNode;
  ariaLabel?: string;
};

export function ChipRow({ className, children, ariaLabel }: ChipRowProps) {
  return (
    <div className={`ctl-chip-row${className ? ` ${className}` : ""}`} role="group" aria-label={ariaLabel}>
      {children}
    </div>
  );
}
