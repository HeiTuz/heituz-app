import type { ReactNode } from "react";
import { Segmented as UiSegmented } from "../ui";

export type SegmentedItem<V extends string> = {
  value: V;
  label: ReactNode;
  sub?: ReactNode;
  color?: string;
  disabled?: boolean;
};

type Props<V extends string> = {
  title?: string;
  help?: ReactNode;
  helpTone?: "info" | "notice";
  items: ReadonlyArray<SegmentedItem<V>>;
  value: V;
  onChange: (v: V) => void;
  className?: string;
};

/**
 * A short choice between a few values: the app's astryx SegmentedControl (ui/Segmented). It takes the props this control always took, so a
 * screen needs no change. What differs for a test: the group is a radiogroup of radio buttons (aria-checked), not a `<select>`, so it is
 * driven with `getByRole("radio", { name })` and `.click()`, not `selectOption`.
 */
export function Segmented<V extends string>(props: Props<V>) {
  return <UiSegmented {...props} />;
}
