import type { ReactNode } from "react";
import {
  SideNav as AstryxSideNav,
  SideNavItem as AstryxSideNavItem,
  SideNavSection as AstryxSideNavSection,
  useSideNavCollapse,
} from "@astryxdesign/core/SideNav";
import "../../styles/ui-nav.css";

/**
 * The desktop rail (astryx SideNav). The layer's four rules for it come from the P0 trial (E14):
 * - `label` is required and is the `<nav>`'s accessible name (astryx's own default is "Side navigation"): the app says "Main navigation" in each
 *   locale. Items keep the role `button` and the name of their `label`; a collapsed item is named by `label` too (aria-label) and shows it as a tooltip.
 * - The collapse is the caller's: `collapsed` and `onCollapse` are the controlled form and astryx's own toggle button is off (`hasButton: false`),
 *   so the shell's one button (and the keyboard shortcut) drives it.
 * - `className` and `data-testid` land on the `<nav>`, and on an item's own row. astryx sets the `<nav>`'s `id` itself (`navId`), so an id cannot be given.
 * - `macInset` puts a 40px draggable strip in the header slot, for the macOS window's traffic lights (the desktop shell's title bar is hidden there).
 * An item's `endContent` (a count) is gone while the rail is collapsed, so `badge` is the app's own: a count beside the label when open, a dot over the
 * icon when collapsed (and the collapsed name says the count, `badgeLabel`).
 */
export interface SideNavProps {
  readonly label: string;
  readonly collapsed: boolean;
  readonly onCollapse: (next: boolean) => void;
  readonly macInset?: boolean;
  readonly header?: ReactNode;
  readonly topContent?: ReactNode;
  readonly footer?: ReactNode;
  readonly footerIcons?: ReactNode;
  readonly className?: string;
  readonly "data-testid"?: string;
  readonly children: ReactNode;
}

export function SideNav({ label, collapsed, onCollapse, macInset, header, children, ...rest }: SideNavProps) {
  return (
    <AstryxSideNav
      {...rest}
      aria-label={label}
      collapsible={{ isCollapsed: collapsed, onCollapsedChange: onCollapse, hasButton: false }}
      header={macInset ? <div className="ui-sidenav__inset" data-testid="sidenav-inset" /> : header}
    >
      {children}
    </AstryxSideNav>
  );
}

export interface SideNavSectionProps {
  readonly title: string;
  readonly children: ReactNode;
  /** Keeps the title for a screen reader and off the screen. */
  readonly isTitleHidden?: boolean;
  readonly className?: string;
  readonly "data-testid"?: string;
}

export function SideNavSection({ isTitleHidden, ...rest }: SideNavSectionProps) {
  return <AstryxSideNavSection {...rest} isHeaderHidden={isTitleHidden} />;
}

export interface SideNavItemProps {
  readonly label: string;
  readonly icon: ReactNode;
  readonly selectedIcon?: ReactNode;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly onClick?: () => void;
  /** A count or a short word beside the label; a dot over the icon while the rail is collapsed. */
  readonly badge?: string | number;
  /** What the count means ("3 waiting"): the collapsed item's name carries it, since the dot has no text. */
  readonly badgeLabel?: string;
  readonly className?: string;
  readonly "data-testid"?: string;
}

export function SideNavItem({ badge, badgeLabel, icon, selected, disabled, onClick, label, ...rest }: SideNavItemProps) {
  const { isCollapsed } = useSideNavCollapse();
  const shown = badge !== undefined && badge !== "" && badge !== 0;
  const asDot = shown && isCollapsed;
  return (
    <AstryxSideNavItem
      {...rest}
      label={label}
      aria-label={asDot ? `${label}, ${badgeLabel ?? badge}` : undefined}
      icon={asDot ? <span className="ui-sidenav__icon">{icon}<span className="ui-sidenav__dot" aria-hidden="true" /></span> : icon}
      endContent={shown && !isCollapsed ? <span className="ui-sidenav__count">{badge}</span> : undefined}
      isSelected={selected}
      isDisabled={disabled}
      onClick={onClick}
    />
  );
}
