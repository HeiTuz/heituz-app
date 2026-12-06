import { useI18n } from "../../i18n";
import type { DesktopSettingsModel } from "../../hooks/useDesktopSettings";
import { isMacDesktop } from "../../lib/desktopShell";
import { DesktopToggleRow } from "./DesktopSettingsRows";

/** Settings > Desktop app: launch behaviour (login, hidden start, menu bar, window close) and automatic updates. */
export function DesktopStartupRows({ model }: { model: DesktopSettingsModel }) {
  const { t } = useI18n();
  const { settings, save } = model;
  if (!settings) return null;
  return (
    <>
      <DesktopToggleRow
        title={t("settings.desktop.startup.openAtLogin.title")}
        hint={t("settings.desktop.startup.openAtLogin.hint")}
        checked={settings.openAtLogin}
        onChange={(openAtLogin) => void save({ openAtLogin })}
      />
      <DesktopToggleRow
        title={t("settings.desktop.startup.startHidden.title")}
        hint={t("settings.desktop.startup.startHidden.hint")}
        checked={settings.startHidden}
        onChange={(startHidden) => void save({ startHidden })}
      />
      {isMacDesktop() ? (
        <DesktopToggleRow
          title={t("settings.desktop.startup.menubarOnly.title")}
          hint={t("settings.desktop.startup.menubarOnly.hint")}
          checked={settings.menubarOnly}
          onChange={(menubarOnly) => void save({ menubarOnly })}
        />
      ) : null}
      <DesktopToggleRow
        title={t("settings.desktop.startup.keepRunning.title")}
        hint={t("settings.desktop.startup.keepRunning.hint")}
        checked={settings.keepRunningOnClose}
        onChange={(keepRunningOnClose) => void save({ keepRunningOnClose })}
      />
      <DesktopToggleRow
        title={t("settings.desktop.autoUpdate.title")}
        hint={t("settings.desktop.autoUpdate.hint")}
        checked={settings.autoUpdate}
        onChange={(autoUpdate) => void save({ autoUpdate })}
      />
    </>
  );
}
