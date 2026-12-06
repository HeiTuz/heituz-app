import { useI18n } from "../../i18n";
import { Tabs } from "../ui";
import type { SettingsTab, SettingsTabId } from "./settingsTabs";

/**
 * The settings' own navigation: one row of tabs under the title that jump to the blocks they name. A tab marks where the reader is
 * (`aria-current`) and does not open a panel, so it is the navigation pattern, a `<nav>` of buttons, not a tablist.
 */
export function SettingsTabBar({ tabs, active, onGo }: { tabs: readonly SettingsTab[]; active: SettingsTabId; onGo: (tab: SettingsTab) => void }) {
  const { t, locale } = useI18n();
  return (
    <Tabs
      pattern="navigation"
      className="settings-tabbar"
      hasDivider
      label={t("settings.navAria")}
      value={active}
      onChange={(id) => { const tab = tabs.find((candidate) => candidate.id === id); if (tab) onGo(tab); }}
      items={tabs.map((tab) => ({ value: tab.id, label: tab.label[locale], testId: `settings-tab-${tab.id}` }))}
    />
  );
}
