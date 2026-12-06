// The L2 layer: the only place a screen imports its controls from. P2a (actions and form) and P2b (feedback and overlay) are merged here.
// Nothing outside ui/src/theme and this directory imports @astryxdesign.
export { Button } from "./Button";
export type { ButtonProps, ButtonVariant, ButtonSize } from "./Button";
export { IconButton } from "./IconButton";
export type { IconButtonProps } from "./IconButton";
export { ToggleButton, ToggleButtonGroup } from "./ToggleButton";
export type { ToggleButtonProps, ToggleButtonGroupProps } from "./ToggleButton";
export { Segmented } from "./Segmented";
export type { SegmentedProps, SegmentedItem } from "./Segmented";
export { Menu, MoreMenu, ContextMenu } from "./Menu";
export type { MenuProps, MoreMenuProps, ContextMenuProps, MenuItem, MenuSection, MenuEntry, MenuTriggerProps } from "./Menu";
export { SideNav, SideNavSection, SideNavItem } from "./SideNav";
export type { SideNavProps, SideNavSectionProps, SideNavItemProps } from "./SideNav";
export { Hint } from "./Hint";
export type { HintProps } from "./Hint";
export { Kbd } from "./Kbd";
export type { KbdProps } from "./Kbd";
export { CommandPalette } from "./CommandPalette";
export type { CommandPaletteProps, CommandItem } from "./CommandPalette";
export { Card, ClickableCard, SelectableCard } from "./Card";
export type { CardProps, ClickableCardProps, SelectableCardProps } from "./Card";
export { Badge } from "./Badge";
export type { BadgeProps } from "./Badge";
export { anchorPositioningSupported, useAnchorSupported } from "./anchorSupport";
export * from "./form";
export * from "./feedback";
export * from "./overlay";

// Re-exported as they are (plan v2 2.2, "그대로").
export { ButtonGroup } from "@astryxdesign/core/ButtonGroup";
export type { ButtonGroupProps } from "@astryxdesign/core/ButtonGroup";
export { Token } from "@astryxdesign/core/Token";
export type { TokenProps } from "@astryxdesign/core/Token";
// A closed Collapsible still has its content in the DOM (hidden by CSS), so a test cannot use "text absent" to mean "folded": use `aria-expanded`.
export { Collapsible } from "@astryxdesign/core/Collapsible";
export type { CollapsibleProps } from "@astryxdesign/core/Collapsible";
export { MetadataList, MetadataListItem } from "@astryxdesign/core/MetadataList";
export type { MetadataListProps, MetadataListItemProps } from "@astryxdesign/core/MetadataList";
export { Thumbnail } from "@astryxdesign/core/Thumbnail";
export type { ThumbnailProps } from "@astryxdesign/core/Thumbnail";
export { Heading } from "@astryxdesign/core/Heading";
export type { HeadingProps } from "@astryxdesign/core/Heading";
export { Text } from "@astryxdesign/core/Text";
export type { TextProps } from "@astryxdesign/core/Text";
export { Section } from "@astryxdesign/core/Section";
export type { SectionProps } from "@astryxdesign/core/Section";
export { Stack } from "@astryxdesign/core/Stack";
export type { StackProps } from "@astryxdesign/core/Stack";
export { HStack } from "@astryxdesign/core/HStack";
export type { HStackProps } from "@astryxdesign/core/HStack";
export { VStack } from "@astryxdesign/core/VStack";
export type { VStackProps } from "@astryxdesign/core/VStack";
export { Divider } from "@astryxdesign/core/Divider";
export type { DividerProps } from "@astryxdesign/core/Divider";
export { Toolbar } from "@astryxdesign/core/Toolbar";
export type { ToolbarProps } from "@astryxdesign/core/Toolbar";
