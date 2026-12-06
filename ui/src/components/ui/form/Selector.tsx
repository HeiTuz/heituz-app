import { useRef, type ReactNode } from "react";
import { Selector as AstryxSelector, type SelectorOptionType } from "@astryxdesign/core/Selector";

/**
 * The popup choice on the astryx Selector: the model picker and other lists whose rows carry more than a name (a chip, a price line).
 * - `options` is a flat list; `sections` is the same in groups with a header ("내 계정", "크레딧"). Give one of them.
 * - `renderOption` draws a row (its own testids stay on the elements it returns); the trigger shows the plain label unless `renderValue` is given.
 * - `hasSearch` adds a search field above the rows.
 * - `presentation` defaults to "adaptive": a popover under the trigger, the bottom sheet on a compact touch screen.
 * - `id` and `data-testid` are on the trigger, a `<button aria-haspopup="listbox">` that the visible label points at (`label for`), so
 *   `#sidebar-generation-model` and `getByTestId` find the button you click. Without `hasSearch` the trigger is also `role="combobox"`; with it the
 *   search field in the popup is the combobox and the trigger stays a plain button. `className` is the outer box, `controlClassName` the trigger box.
 * What a test must know (E13): it is not a `<select>`, so `selectOption` fails. Click the trigger, then click `getByRole("option", { name })`; focus
 * returns to the trigger and the list closes. The rows of a closed Selector are in the DOM from the first render (option text is found by
 * `getByText` even when nothing is open), so scope queries by role and visibility. Inside xyflow the popup opens on the trigger within a pixel.
 * A disabled Selector is `aria-disabled="true"`.
 * After a choice the trigger has focus. astryx leaves it there, but a trigger inside a focusable ancestor (an xyflow node is `tabindex=0`) loses it to that
 * ancestor when the option is clicked, so the wrapper hands the focus back to the trigger when an ancestor or the body took it.
 */
export interface SelectorOption {
  value: string;
  label: string;
  description?: ReactNode;
  disabled?: boolean;
  icon?: ReactNode;
  action?: ReactNode;
}
export interface SelectorSection { title?: string; options: ReadonlyArray<SelectorOption> }

export interface SelectorProps {
  /** The accessible name and, unless `isLabelHidden`, the visible label. */
  label: string;
  isLabelHidden?: boolean;
  description?: string;
  value: string;
  onChange: (value: string) => void;
  options?: ReadonlyArray<SelectorOption>;
  sections?: ReadonlyArray<SelectorSection>;
  renderOption?: (option: SelectorOption) => ReactNode;
  renderValue?: (option: SelectorOption) => ReactNode;
  hasSearch?: boolean;
  searchPlaceholder?: string;
  emptyText?: ReactNode;
  emptySearchText?: ReactNode;
  placeholder?: string;
  presentation?: "popover" | "bottom-sheet" | "adaptive";
  placement?: "above" | "below" | "start" | "end";
  size?: "sm" | "md" | "lg";
  variant?: "input" | "secondary" | "ghost";
  width?: number | string;
  disabled?: boolean;
  isLoading?: boolean;
  className?: string;
  controlClassName?: string;
  id?: string;
  "data-testid"?: string;
}

export function Selector({ options, sections, disabled, className, renderOption, renderValue, presentation = "adaptive", onChange, ...rest }: SelectorProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const choose = (value: string) => {
    onChange(value);
    requestAnimationFrame(() => {
      const button = trigger.current;
      const active = document.activeElement;
      if (button && (active === null || active === document.body || active.contains(button))) button.focus({ preventScroll: true });
    });
  };
  const entries = sections
    ? sections.map((section) => ({ type: "section" as const, title: section.title, options: [...section.options] }))
    : [...(options ?? [])];
  return (
    <AstryxSelector<SelectorOptionType>
      {...rest}
      ref={trigger}
      onChange={choose}
      options={entries}
      presentation={presentation}
      isDisabled={disabled}
      containerClassName={className}
      renderOption={renderOption as never}
      renderValue={renderValue as never}
    />
  );
}
