import { useAppStore } from "../store/useAppStore";
import { useI18n } from "../i18n";
import { MenuIcon } from "./icons/MenuIcons";

export function SettingsButton() {
  const { t } = useI18n();
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const toggleSettings = useAppStore((s) => s.toggleSettings);

  return (
    <button
      type="button"
      className={`settings-button${settingsOpen ? " is-active" : ""}`}
      onClick={toggleSettings}
      aria-label={t("settings.openAria")}
      aria-pressed={settingsOpen}
      title={t("settings.openTitle")}
    >
      <MenuIcon name="settings" />
    </button>
  );
}
