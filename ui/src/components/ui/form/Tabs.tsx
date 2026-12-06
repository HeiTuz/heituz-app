import type { ReactNode } from "react";
import { TabList, Tab } from "@astryxdesign/core/TabList";

/**
 * A row of tabs on the astryx TabList. `pattern="tablist"` (the default) is `role="tablist"` with one `role="tab"` per item, `aria-selected` on the
 * chosen one and a roving tabindex (Tab enters the row on the chosen tab, the arrow keys move between tabs); give each item the `panelId` of the panel it
 * opens, so `aria-controls` is set. `pattern="navigation"` is a `<nav>` of buttons with `aria-current` on the current one and no panel (a view switch).
 * `label` names the tablist. In the tablist pattern `className` and `data-testid` are on the box around the `role="tablist"` strip, in the navigation
 * pattern on the `<nav>`; an item's `testId` is on its tab button (the button of the current one also has `aria-current="true"`; the others have none).
 * Like ToggleButton, a tab's label is in the markup twice (visible and aria-hidden): select a tab by `testId` or role, not by text.
 * `value` is controlled and nothing moves it by itself: a row whose current tab follows the scroll position sets `value` from its own observer.
 * astryx calls `preventDefault` on Escape inside the row (it closes a tab's tooltip first), so a closer that treats a handled Escape as taken (the
 * app's layered dismiss does) must read a key pressed in the row as its own: check that the target is inside the row, as the settings do.
 */
export interface TabItem {
  value: string;
  label: string;
  icon?: ReactNode;
  endContent?: ReactNode;
  panelId?: string;
  testId?: string;
}

export interface TabsProps {
  label: string;
  items: ReadonlyArray<TabItem>;
  value: string;
  onChange: (value: string) => void;
  size?: "sm" | "md" | "lg";
  layout?: "hug" | "fill";
  pattern?: "tablist" | "navigation";
  hasDivider?: boolean;
  className?: string;
  "data-testid"?: string;
}

export function Tabs({ label, items, value, onChange, pattern = "tablist", ...rest }: TabsProps) {
  return (
    <TabList {...rest} role={pattern === "tablist" ? "tablist" : undefined} aria-label={label} value={value} onChange={onChange}>
      {items.map((item) => (
        <Tab key={item.value} value={item.value} label={item.label} icon={item.icon} endContent={item.endContent} panelId={item.panelId} data-testid={item.testId} />
      ))}
    </TabList>
  );
}
