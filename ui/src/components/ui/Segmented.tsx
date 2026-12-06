import type { ReactNode } from "react";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { plainText } from "./form/plainText";
import { InfoTip } from "./overlay/InfoTip";

/**
 * A short choice between a few values, on the astryx SegmentedControl. It takes the props of the app's old `controls/Segmented`, so a screen
 * swaps the import and nothing else:
 * - `items` carry `value`, `label` (a ReactNode, read as text because astryx labels are strings), `sub` (appended to the label after " · "),
 *   `disabled`, and a new `testId` that goes on that item's button. `color` is accepted and ignored (the old control ignored it too).
 * - `title` names the group (`aria-label` of the radiogroup) and is drawn above it as a section title.
 * - `help` is a paragraph under the group (`helpTone="notice"`, the default) or an (i) next to the title (`helpTone="info"`, which needs a title).
 *   The (i) is the app's own `InfoTip` (overlay/), so its button is named "{title} 설명" like the control it replaces and not just by the title.
 * - `className` goes on the outer wrapper, as it did on the old `.option-group`.
 * New: `disabled` for the whole group, `size`, `ariaLabel` for a group with no visible title, `testId` for the radiogroup.
 * A disabled astryx item is `aria-disabled`, not the `disabled` attribute.
 */
export type SegmentedItem<V extends string> = {
  value: V;
  label: ReactNode;
  sub?: ReactNode;
  color?: string;
  disabled?: boolean;
  testId?: string;
};

export type SegmentedProps<V extends string> = {
  title?: string;
  help?: ReactNode;
  helpTone?: "info" | "notice";
  items: ReadonlyArray<SegmentedItem<V>>;
  value: V;
  onChange: (value: V) => void;
  className?: string;
  disabled?: boolean;
  size?: "sm" | "md" | "lg";
  ariaLabel?: string;
  testId?: string;
};

export function Segmented<V extends string>({ title, help, helpTone = "notice", items, value, onChange, className, disabled, size, ariaLabel, testId }: SegmentedProps<V>) {
  const tip = helpTone === "info" && title !== undefined && help !== undefined && help !== null;
  const byValue = new Map(items.map((item) => [item.value as string, item.value]));
  return (
    <div className={`option-group${className ? ` ${className}` : ""}`}>
      {tip ? <div className="section-title section-title--tip">{title}<InfoTip label={title}>{help}</InfoTip></div>
        : title ? <div className="section-title">{title}</div> : null}
      <SegmentedControl
        label={ariaLabel ?? title ?? ""}
        value={value}
        onChange={(next) => { const known = byValue.get(next); if (known !== undefined) onChange(known); }}
        isDisabled={disabled}
        size={size}
        data-testid={testId}
      >
        {items.map((item) => (
          <SegmentedControlItem
            key={item.value}
            value={item.value}
            label={plainText(item.label) + (item.sub ? ` · ${plainText(item.sub)}` : "")}
            isDisabled={item.disabled}
            data-testid={item.testId}
          />
        ))}
      </SegmentedControl>
      {help && !tip ? <p className="option-help">{help}</p> : null}
    </div>
  );
}
