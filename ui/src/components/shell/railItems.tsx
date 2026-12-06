import type { ReactNode } from "react";
import { ENABLE_AGENT_MODE, ENABLE_NODE_MODE } from "../../lib/devMode";
import type { UIMode } from "../../types";
import { MenuIcon, PhosphorIcon, type IconProps } from "../icons/MenuIcons";
import type { ShellKey } from "../../i18n/uiShell";

/* Navigation uses regular Phosphor icons; the current destination uses bold. */

export function IconCreate(props: IconProps) {
  return <PhosphorIcon name="image" {...props} />;
}

function IconHome(props: IconProps) {
  return <PhosphorIcon name="house" {...props} />;
}

/** Three overlapping circles: one photo seen through different looks, like a filter strip. */
function IconStyles(props: IconProps) {
  return <PhosphorIcon name="circles-three" {...props} />;
}

export function IconNode(props: IconProps) {
  return <MenuIcon name="workflow" {...props} />;
}

export function IconAgent(props: IconProps) {
  return <PhosphorIcon name="orbit" {...props} />;
}

export function IconSettings(props: IconProps) {
  return <MenuIcon name="settings" {...props} />;
}

export function IconLibrary(props: IconProps) {
  return <PhosphorIcon name="squares-four" {...props} />;
}

export function IconAttention(props: IconProps) {
  return <PhosphorIcon name="warning-circle" {...props} />;
}

function IconPhotoEdit(props: IconProps) {
  return <MenuIcon name="sliders" {...props} />;
}

export function IconAccount(props: IconProps) {
  return <PhosphorIcon name="user" {...props} />;
}

export function IconCredits(props: IconProps) {
  return <PhosphorIcon name="sparkles" {...props} />;
}

/** The desktop rail's groups (plan v2 2.4): the head item, then Create, Refine and collect, Advanced. The bottom items are not a section. */
export type RailSection = "head" | "create" | "refine" | "advanced";

export const RAIL_SECTION_TITLES: Readonly<Record<Exclude<RailSection, "head">, ShellKey>> = {
  create: "sectionCreate", refine: "sectionRefine", advanced: "sectionAdvanced",
};

export type RailItem = {
  id: string;
  mode?: UIMode;
  settingsAction?: boolean;
  /** The "needs a check" item: it opens the hold sheet and is on the rail only while something waits. */
  attentionAction?: boolean;
  icon: (props: IconProps) => ReactNode;
  labelKey: string;
  enabled: boolean;
  bottom?: boolean;
  section?: RailSection;
};

export const RAIL_ITEMS: RailItem[] = [
  { id: "home", mode: "home", icon: IconHome, labelKey: "nav.home", enabled: true, section: "head" },
  { id: "create", mode: "classic", icon: IconCreate, labelKey: "nav.create", enabled: true, section: "create" },
  { id: "styles", mode: "styles", icon: IconStyles, labelKey: "nav.styles", enabled: true, section: "create" },
  { id: "agent", mode: "agent", icon: IconAgent, labelKey: "nav.agent", enabled: ENABLE_AGENT_MODE, section: "create" },
  { id: "photo-edit", mode: "photo-edit", icon: IconPhotoEdit, labelKey: "nav.photoEdit", enabled: true, section: "refine" },
  { id: "library", mode: "library", icon: IconLibrary, labelKey: "nav.library", enabled: true, section: "refine" },
  { id: "node", mode: "node", icon: IconNode, labelKey: "nav.workflow", enabled: ENABLE_NODE_MODE, section: "advanced" },
  { id: "settings", settingsAction: true, icon: IconSettings, labelKey: "nav.settings", enabled: true, bottom: true },
];

export const ATTENTION_ITEM: RailItem = {
  id: "attention", attentionAction: true, icon: IconAttention, labelKey: "nav.attention", enabled: true, bottom: true,
};

/**
 * The name of a rail item in the current language. Written as one literal key per item (not `t(item.labelKey)`) so the dictionary contract
 * finds every key; the phone bar's own buttons still read `labelKey`.
 */
export function railLabel(t: (key: string) => string, item: RailItem): string {
  switch (item.id) {
    case "home": return t("nav.home");
    case "create": return t("nav.create");
    case "styles": return t("nav.styles");
    case "agent": return t("nav.agent");
    case "photo-edit": return t("nav.photoEdit");
    case "library": return t("nav.library");
    case "node": return t("nav.workflow");
    case "settings": return t("nav.settings");
    default: return item.id;
  }
}
