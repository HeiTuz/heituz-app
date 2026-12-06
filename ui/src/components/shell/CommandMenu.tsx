import { useMemo } from "react";
import { CommandPalette, type CommandItem } from "../ui";
import { useI18n } from "../../i18n";
import { shellText } from "../../i18n/uiShell";
import { useTheme } from "../../hooks/useTheme";
import { navigateGuarded } from "../../lib/navigate";
import { railNavigate } from "../../lib/railNavigate";
import { openAccountSettings } from "../../lib/settingsFocus";
import { requestPromptFocus } from "../../store/promptFocus";
import { useAppStore } from "../../store/useAppStore";
import { resultNameOf } from "./ContinueChip";
import { RAIL_ITEMS, railLabel } from "./railItems";
import { pressRailItem } from "./railPress";

const RECENT_COUNT = 5;

export interface CommandMenuProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** The commands: the screens, the settings blocks, the theme, a new creation, asset generation and the latest results. Chosen rows go where the rail goes. */
function useCommandItems(): CommandItem[] {
  const { t, locale } = useI18n();
  const { setMode } = useTheme();
  const history = useAppStore((s) => s.history);
  return useMemo(() => {
    const text = (key: Parameters<typeof shellText>[1], vars?: Record<string, string | number>) => shellText(locale, key, vars);
    const screens = text("commandGroupScreens");
    const settings = text("commandGroupSettings");
    const actions = text("commandGroupActions");
    const screenItems: CommandItem[] = RAIL_ITEMS.filter((item) => item.enabled && !item.settingsAction).map((item) => ({
      id: `screen-${item.id}`, label: railLabel(t, item), group: screens, onSelect: () => pressRailItem(item),
    }));
    const recent: CommandItem[] = history.slice(0, RECENT_COUNT).map((item, index) => ({
      id: `recent-${item.filename ?? index}`,
      label: text("commandRecentItem", { n: index + 1, prompt: resultNameOf(item) }),
      group: text("commandGroupRecent"),
      onSelect: () => { void railNavigate("classic").then((arrived) => { if (arrived) useAppStore.getState().selectHistory(item); }); },
    }));
    return [
      ...screenItems,
      { id: "screen-asset-gen", label: text("commandAssetGen"), group: screens, keywords: ["asset-gen", t("nav.assetGen")], onSelect: () => { void railNavigate("asset-gen"); } },
      { id: "screen-settings", label: t("nav.settings"), group: screens, onSelect: () => { void navigateGuarded("settings"); } },
      { id: "settings-account", label: text("commandSettingsAccount"), group: settings, onSelect: () => openAccountSettings("connections") },
      { id: "settings-credits", label: text("commandSettingsCredits"), group: settings, onSelect: () => openAccountSettings("plan") },
      { id: "settings-defaults", label: text("commandSettingsDefaults"), group: settings, onSelect: () => { void navigateGuarded("settings", "providers"); } },
      { id: "settings-app", label: text("commandSettingsApp"), group: settings, onSelect: () => { void navigateGuarded("settings", "general"); } },
      { id: "action-new", label: text("commandNewCreation"), group: actions, keywords: ["new", "create"], onSelect: () => { void railNavigate("classic").then((arrived) => { if (arrived) requestPromptFocus(); }); } },
      { id: "theme-light", label: text("commandThemeLight"), group: actions, keywords: ["theme", "light"], onSelect: () => setMode("light") },
      { id: "theme-dark", label: text("commandThemeDark"), group: actions, keywords: ["theme", "dark"], onSelect: () => setMode("dark") },
      { id: "theme-system", label: text("commandThemeSystem"), group: actions, keywords: ["theme", "system"], onSelect: () => setMode("system") },
      ...recent,
    ];
  }, [t, locale, setMode, history]);
}

/**
 * The command menu (Cmd/Ctrl+K): a searchable list over the whole app. It is loaded on first use (`CommandMenuHost` imports this module
 * when the key is first pressed), so a session that never opens it never loads it. The shortcut and the "a modal is open" rule live in the host.
 */
export default function CommandMenu({ open, onOpenChange }: CommandMenuProps) {
  const { locale } = useI18n();
  const items = useCommandItems();
  return (
    <CommandPalette
      isOpen={open}
      onOpenChange={onOpenChange}
      items={items}
      label={shellText(locale, "commandLabel")}
      placeholder={shellText(locale, "commandPlaceholder")}
      emptySearchText={shellText(locale, "commandEmpty")}
    />
  );
}
