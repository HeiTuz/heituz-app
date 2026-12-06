import { useI18n } from "../../i18n";
import { useBusyAction } from "../../hooks/useBusyAction";
import { useDesktopSettings } from "../../hooks/useDesktopSettings";
import type { DesktopInfo } from "../../lib/desktopSettings";
import { DesktopPhoneRows } from "./DesktopPhoneRows";
import { DesktopServerRows } from "./DesktopServerRows";
import { DesktopPathRows } from "./DesktopPathRows";
import { DesktopStartupRows } from "./DesktopStartupRows";
import { Button, StatusNote } from "../ui";

function infoLine(info: DesktopInfo): string {
  return `HeiTuz ${info.appVersion} · Electron ${info.electron} · Node ${info.node} · ${info.platform}/${info.arch}`;
}

/**
 * Settings > Desktop app: everything the native settings window used to hold (server, port, phone access, launch behaviour,
 * updates, folders). The values live in the main process; saving goes through the same settings store, so a value that needs a
 * server restart keeps the "applies when the server restarts" notice until it has.
 */
export function DesktopSettingsSection() {
  const { t } = useI18n();
  const model = useDesktopSettings();
  const [restarting, restart] = useBusyAction(model.restartNow);
  if (!model.settings) {
    if (model.loading) {
      return <div className="desktop-settings__pending"><StatusNote tone="progress" live="polite">{t("common.loading")}</StatusNote></div>;
    }
    return model.readFailed ? (
      <div className="desktop-settings__pending">
        <StatusNote tone="error">{t("settings.desktop.error.read")}</StatusNote>
        <Button variant="secondary" size="md" className="settings-btn" onClick={() => void model.reload()}>{t("gallery.retry")}</Button>
      </div>
    ) : null;
  }
  return (
    <>
      {model.saveFailed ? <StatusNote tone="error">{t("settings.desktop.error.save")}</StatusNote> : null}
      {model.restartPending ? (
        <div className="desktop-settings__pending">
          <StatusNote tone="warning" live="polite">{t("settings.desktop.pending.notice")}</StatusNote>
          <Button variant="primary" size="md" className="settings-btn" disabled={restarting} onClick={restart}>
            {t("settings.desktop.pending.restartNow")}
          </Button>
        </div>
      ) : null}
      <DesktopServerRows model={model} />
      <DesktopPhoneRows model={model} />
      <DesktopStartupRows model={model} />
      <DesktopPathRows model={model} />
      {model.info ? <p className="desktop-settings__info">{infoLine(model.info)}</p> : null}
    </>
  );
}
