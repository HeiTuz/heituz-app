import type { Locale } from "../../i18n/locale";
import {
  uiSettingsTabAccount,
  uiSettingsTabApp,
  uiSettingsTabCredits,
  uiSettingsTabDefaults,
  uiSettingsTabExternal,
} from "../../i18n/uiSettings";
import type { SettingsSection } from "../../types";

export type SettingsTabId = "account" | "credits" | "defaults" | "external" | "app";

export interface SettingsTab {
  readonly id: SettingsTabId;
  /** The element ids the tab stands for, in page order. The first is where the tab scrolls to; the tab is current while any of them is in view. */
  readonly anchors: readonly string[];
  /** The tab is shown only inside the desktop shell, which is also the only place its block is. */
  readonly desktopOnly?: boolean;
  readonly label: Record<Locale, string>;
}

/**
 * The five tabs and the blocks they stand for. The tab for the account lands on the image accounts block (and covers the prompt
 * polishing accounts block, which comes after the plan) and the one for the credits on the plan block, the same landing place as
 * `openAccountSettings("plan")` (lib/settingsFocus.ts). A section keeps its own id (the `SettingsSection` union is not changed), so
 * "the app" is the four sections that follow the defaults.
 */
export const SETTINGS_TABS: readonly SettingsTab[] = [
  { id: "account", anchors: ["settings-account-connections", "settings-account-prompt"], label: uiSettingsTabAccount },
  { id: "credits", anchors: ["settings-account-plan"], label: uiSettingsTabCredits },
  { id: "defaults", anchors: ["providers"], label: uiSettingsTabDefaults },
  { id: "external", anchors: ["settings-external-tools"], desktopOnly: true, label: uiSettingsTabExternal },
  { id: "app", anchors: ["workspace", "general", "desktop", "about"], label: uiSettingsTabApp },
];

/** Every element a tab stands for, in the order they are on the page: the credit plan sits between the two account blocks. */
export const ANCHOR_ORDER: readonly string[] = [
  "settings-account-connections",
  "settings-account-plan",
  "settings-account-prompt",
  "providers",
  "settings-external-tools",
  "workspace",
  "general",
  "desktop",
  "about",
];

export function tabsFor(inDesktopShell: boolean): readonly SettingsTab[] {
  return inDesktopShell ? SETTINGS_TABS : SETTINGS_TABS.filter((tab) => !tab.desktopOnly);
}

export function tabOfAnchor(anchorId: string): SettingsTabId | null {
  return SETTINGS_TABS.find((tab) => tab.anchors.includes(anchorId))?.id ?? null;
}

/** The tab a section opened by an opener (`openSettings("providers")`) belongs to. */
export function tabOfSection(section: SettingsSection): SettingsTabId {
  if (section === "account") return "account";
  return section === "providers" ? "defaults" : "app";
}

/** The section an anchor sits in, or null for a block that is not one of the `SettingsSection`s (the external tools). */
export function sectionOfAnchor(anchorId: string): SettingsSection | null {
  if (anchorId.startsWith("settings-account-")) return "account";
  return ["providers", "workspace", "general", "desktop", "about"].includes(anchorId) ? (anchorId as SettingsSection) : null;
}
