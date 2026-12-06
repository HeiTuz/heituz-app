import { useI18n } from "../../i18n";
import type { DesktopSettingsModel } from "../../hooks/useDesktopSettings";
import { desktopBridge } from "../../lib/desktopShell";
import { DesktopRow, DesktopTextRow } from "./DesktopSettingsRows";
import { Button } from "../ui";

/** Settings > Desktop app: where the app keeps its files, which Node runs the server, and the shortcuts to the log and the folder. */
export function DesktopPathRows({ model }: { model: DesktopSettingsModel }) {
  const { t } = useI18n();
  const { settings, save, info } = model;
  // The default folder of this machine comes from the desktop (macOS, Linux and Windows differ); an older desktop does not send it.
  const configDirHint = info?.defaultConfigDir
    ? t("settings.desktop.paths.configDir.hint", { path: info.defaultConfigDir })
    : t("settings.desktop.paths.configDir.hintUnknown");
  const bridge = desktopBridge();
  if (!settings) return null;
  return (
    <>
      <DesktopTextRow
        title={t("settings.desktop.paths.configDir.title")}
        hint={configDirHint}
        placeholder={t("settings.desktop.paths.configDir.placeholder")}
        value={settings.configDir}
        onCommit={(configDir) => save({ configDir })}
      />
      <DesktopTextRow
        title={t("settings.desktop.paths.nodeBinary.title")}
        hint={t("settings.desktop.paths.nodeBinary.hint")}
        placeholder={t("settings.desktop.paths.nodeBinary.placeholder")}
        value={settings.nodeBinary}
        onCommit={(nodeBinary) => save({ nodeBinary })}
      />
      <DesktopRow title={t("settings.desktop.paths.files.title")} hint={t("settings.desktop.paths.files.body")}>
        <div className="desktop-settings__actions">
          <Button variant="secondary" size="md" className="settings-btn" onClick={() => void bridge?.openLogs?.()}>{t("settings.desktop.paths.files.logs")}</Button>
          <Button variant="secondary" size="md" className="settings-btn" onClick={() => void bridge?.openConfigDir?.()}>{t("settings.desktop.paths.files.config")}</Button>
        </div>
      </DesktopRow>
    </>
  );
}
