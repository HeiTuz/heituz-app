import { useCallback, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { DropdownMenu, type DropdownMenuOption, type DropdownMenuTriggerProps } from "@astryxdesign/core/DropdownMenu";
import { ContextMenu as AstryxContextMenu } from "@astryxdesign/core/ContextMenu";
import { Icon } from "@astryxdesign/core/Icon";
import { useAnchorSupported } from "./anchorSupport";
import { IconButton } from "./IconButton";
import type { ButtonSize, ButtonVariant } from "./Button";

/**
 * Menus on the astryx DropdownMenu and ContextMenu. Three shapes share the item model and the opening rules:
 * - `Menu`: the trigger is the app's own control. `renderTrigger` receives the props astryx needs on it; spread them onto the app's button so its
 *   class names and data-testid stay as they are.
 * - `MoreMenu`: the "..." icon button, with the app's className, id and data-testid on that button.
 * - `ContextMenu`: opens at the pointer over its children (right click, long press).
 *
 * Opening rules (plan v2 2.2, E6 and E13):
 * - Mounted on first use. Until the first press the menu is only the trigger: no DropdownMenu, no items in the DOM (astryx mounts every item of a
 *   closed menu from the first render, which would put hundreds of rows into a long list). A press, or ArrowDown/ArrowUp on the trigger, mounts
 *   the DropdownMenu and opens it in the same frame. The trigger element is replaced by the mount, so a test grabs the trigger again after the
 *   first press, and a locator by role or testid finds the new one. The DropdownMenu is mounted closed and opened in a layout effect, not mounted
 *   open: astryx does not move focus into a menu that mounted open, which would strand a keyboard user.
 * - `presentation` is adaptive: a popover next to the trigger, the bottom sheet on a compact touch screen. Without CSS anchor positioning (see
 *   `anchorSupport`) a popover would not sit by its trigger, so it is always the sheet there.
 * - `menuWidth` defaults to 11.25rem (180px at the default root): the popup is as wide as its trigger otherwise, which is 32px for an icon button.
 * - Esc, a click outside and focus leaving close it; focus returns to the trigger.
 * Inside an xyflow node at scale 0.8 the popup lands on the trigger with no offset (E13); open it from a `nodrag nopan` element.
 */
export interface MenuItem {
  id?: string;
  label: string;
  onSelect?: () => void;
  icon?: ReactNode;
  description?: string;
  disabled?: boolean;
  destructive?: boolean;
  /** Drawn at the end of the row, usually a `Kbd`. */
  shortcut?: ReactNode;
  /** Keep the menu open after this item is chosen. */
  keepOpen?: boolean;
}
export interface MenuSection { type: "section"; title?: string; items: ReadonlyArray<MenuItem> }
export type MenuEntry = MenuItem | MenuSection | { type: "divider" };
export type MenuTriggerProps = DropdownMenuTriggerProps;

interface MenuBase {
  items: ReadonlyArray<MenuEntry>;
  /** The accessible name of the menu itself (the popup), for a trigger whose own name does not name it. */
  label?: string;
  alignment?: "start" | "center" | "end";
  placement?: "above" | "below" | "start" | "end";
  menuWidth?: number | string;
  onOpenChange?: (open: boolean) => void;
}
export interface MenuProps extends MenuBase {
  renderTrigger: (props: MenuTriggerProps) => ReactElement;
}
export interface MoreMenuProps extends MenuBase {
  /** The icon button's accessible name. */
  label: string;
  className?: string;
  id?: string;
  "data-testid"?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  title?: string;
}
export interface ContextMenuProps extends Omit<MenuBase, "alignment" | "placement"> {
  children: ReactNode;
  "data-testid"?: string;
  className?: string;
  disabled?: boolean;
}

const DEFAULT_MENU_WIDTH = "11.25rem"; // 180px at the default root: the popup grows with the text it holds
const noop = () => {};

function toOption(entry: MenuEntry): DropdownMenuOption {
  if ("type" in entry) {
    return entry.type === "divider" ? { type: "divider" } : { type: "section", title: entry.title, items: entry.items.map(toItem) };
  }
  return toItem(entry);
}
function toItem(item: MenuItem) {
  return {
    id: item.id,
    label: item.label,
    description: item.description,
    icon: item.icon,
    isDisabled: item.disabled,
    variant: item.destructive ? ("destructive" as const) : undefined,
    endContent: item.shortcut,
    hasCloseOnSelect: item.keepOpen ? false : undefined,
    onClick: item.onSelect ? () => item.onSelect?.() : undefined,
  };
}

/** Compact touch screen: the sheet. No anchor positioning: the sheet too. Otherwise the popover. */
function usePresentation(): "adaptive" | "bottom-sheet" {
  return useAnchorSupported() ? "adaptive" : "bottom-sheet";
}

export function Menu({ items, renderTrigger, label, alignment = "end", placement, menuWidth = DEFAULT_MENU_WIDTH, onOpenChange }: MenuProps) {
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const wantOpen = useRef(false);
  const idleId = useId();
  const presentation = usePresentation();
  const arm = useCallback(() => { wantOpen.current = true; setMounted(true); }, []);
  const changeOpen = useCallback((next: boolean) => { setOpen(next); onOpenChange?.(next); }, [onOpenChange]);
  useLayoutEffect(() => {
    if (mounted && wantOpen.current) { wantOpen.current = false; changeOpen(true); }
  }, [mounted, changeOpen]);

  if (!mounted) {
    // aria-controls is left out: there is no menu to point at yet.
    const idle = {
      ref: noop, id: idleId, onClick: arm, onClickCapture: noop, onPointerDown: noop, onContextMenu: noop, onFocus: noop,
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); arm(); } },
      "aria-haspopup": "menu", "aria-expanded": false, "aria-controls": undefined,
    } as unknown as DropdownMenuTriggerProps;
    return renderTrigger(idle);
  }
  return (
    <DropdownMenu
      renderTrigger={renderTrigger}
      items={items.map(toOption)}
      presentation={presentation}
      alignment={alignment}
      placement={placement}
      menuWidth={menuWidth}
      aria-label={label}
      isMenuOpen={open}
      onOpenChange={changeOpen}
    />
  );
}

export function MoreMenu({ label, className, id, "data-testid": testId, variant = "ghost", size, disabled, title, ...menu }: MoreMenuProps) {
  return (
    <Menu
      {...menu}
      label={label}
      renderTrigger={(props) => (
        <IconButton
          {...props}
          id={id ?? props.id}
          className={className}
          data-testid={testId}
          label={label}
          title={title}
          icon={<Icon icon="moreHorizontal" />}
          variant={variant}
          size={size}
          disabled={disabled}
        />
      )}
    />
  );
}

/** The astryx ContextMenu mounts its items when it first opens, so it needs no arming here. */
export function ContextMenu({ items, children, label, "data-testid": testId, className, disabled, menuWidth = DEFAULT_MENU_WIDTH, onOpenChange }: ContextMenuProps) {
  const presentation = usePresentation();
  return (
    <AstryxContextMenu
      items={items.map(toOption)}
      label={label}
      menuWidth={menuWidth}
      presentation={presentation}
      className={className}
      data-testid={testId}
      isDisabled={disabled}
      onOpenChange={onOpenChange}
    >
      {children}
    </AstryxContextMenu>
  );
}
