import type { ReactNode } from "react";
import { plainText } from "./plainText";
import "../../../styles/ui-form.css";

/**
 * The native `<select>` in the field's shape: the choice for quality, size, sort order, filters and a node's body, where a popup would fight
 * the phone's own picker or an xyflow transform. It takes the props of the app's old `controls/Select` (`items` or `groups`, `value`, `onChange`,
 * `ariaLabel`, `ariaDescribedBy`, `className`, `id`, `disabled`, `placeholder`, `title`), so a screen swaps the import and nothing else.
 * - `className` is on the outer box, `id` and `data-testid` on the `<select>`.
 * - A value not in the list shows the placeholder (a disabled empty option), never a wrong option. A disabled option cannot be chosen.
 * - `stacked` and `searchText` are accepted and ignored: the native list has no stacked rows, and the browser does its own typeahead.
 * - It is the native element, so `selectOption` works and `disabled` is the real attribute.
 * New: `size` ("sm" | "md" | "lg", the control heights) and `data-testid`.
 */
export type SelectItem<V extends string> = {
  value: V;
  label: ReactNode;
  sub?: ReactNode;
  disabled?: boolean;
  title?: string;
  stacked?: boolean;
  searchText?: string;
};

export type SelectGroup<V extends string> = {
  label?: ReactNode;
  items: ReadonlyArray<SelectItem<V>>;
};

export type SelectProps<V extends string> = {
  items?: ReadonlyArray<SelectItem<V>>;
  /** Grouped options with header rows; takes precedence over `items`. */
  groups?: ReadonlyArray<SelectGroup<V>>;
  value: V;
  onChange: (value: V) => void;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  className?: string;
  id?: string;
  disabled?: boolean;
  placeholder?: ReactNode;
  title?: string;
  size?: "sm" | "md" | "lg";
  "data-testid"?: string;
};

export function Select<V extends string>({ items, groups, value, onChange, ariaLabel, ariaDescribedBy, className, id, disabled, placeholder, title, size = "md", "data-testid": testId }: SelectProps<V>) {
  const rendered = groups?.length ? groups.filter((group) => group.items.length > 0) : [{ label: undefined, items: items ?? [] }];
  const flat = rendered.flatMap((group) => [...group.items]);
  const valid = flat.some((item) => item.value === value);
  return (
    <div className={`ui-select ui-select--${size}${className ? ` ${className}` : ""}`}>
      <select
        id={id}
        data-testid={testId}
        className="ui-select__control"
        value={valid ? value : ""}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        disabled={disabled || !flat.some((item) => !item.disabled)}
        title={title}
        onChange={(event) => {
          const item = flat.find((candidate) => candidate.value === event.target.value);
          if (!disabled && item && !item.disabled) onChange(item.value);
        }}
      >
        {!valid ? <option value="" disabled>{plainText(placeholder) || "—"}</option> : null}
        {rendered.map((group, index) => {
          const options = group.items.map((item) => (
            <option key={item.value} value={item.value} disabled={item.disabled} title={item.title}>
              {plainText(item.label)}{item.sub ? ` · ${plainText(item.sub)}` : ""}
            </option>
          ));
          return group.label ? <optgroup key={index} label={plainText(group.label)}>{options}</optgroup> : options;
        })}
      </select>
    </div>
  );
}
