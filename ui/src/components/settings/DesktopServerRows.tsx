import { useI18n } from "../../i18n";
import { Select } from "../controls";
import type { DesktopSettingsModel } from "../../hooks/useDesktopSettings";
import { isValidPort } from "../../lib/desktopSettings";
import type { DesktopGuestServer, DesktopServerStatus, ExistingServerPolicy } from "../../lib/desktopSettings";
import { useBusyAction } from "../../hooks/useBusyAction";
import { DesktopRow, DesktopTextRow, DesktopToggleRow } from "./DesktopSettingsRows";
import { Button, StatusMark, type StatusTone } from "../ui";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

function launcherLabel(t: Translate, guest: DesktopGuestServer): string {
  if (guest.serviceManaged) return t("settings.desktop.server.launcher.service");
  switch (guest.launcher) {
    case "foreground": return t("settings.desktop.server.launcher.foreground");
    case "background": return t("settings.desktop.server.launcher.background");
    case "desktop": return t("settings.desktop.server.launcher.desktop");
    default: return t("settings.desktop.server.launcher.other");
  }
}

function stateLabel(t: Translate, state: DesktopServerStatus["state"]): string {
  switch (state) {
    case "running": return t("settings.desktop.server.running");
    case "starting": return t("settings.desktop.server.starting");
    case "error": return t("settings.desktop.server.error");
    default: return t("settings.desktop.server.stopped");
  }
}

/** Each state of the server draws its own icon and word through the shared status mark, so a state is never told by a colour alone. */
const SERVER_TONE: Record<DesktopServerStatus["state"], StatusTone> = { running: "done", starting: "progress", error: "error", stopped: "info" };

function statusDetail(t: Translate, status: DesktopServerStatus): string {
  if (status.state !== "running") return status.lastError ?? status.note ?? "—";
  const guest = status.ownership === "guest" ? status.guest : null;
  if (guest) return `${status.url} (${t("settings.desktop.server.guest", { by: launcherLabel(t, guest), pid: guest.pid })})`;
  return `${status.url} · ${t("settings.desktop.server.pid", { pid: status.pid ?? "—" })}`;
}

function ServerStatusRow({ status, model }: { status: DesktopServerStatus; model: DesktopSettingsModel }) {
  const { t } = useI18n();
  const [restarting, restart] = useBusyAction(model.restartNow);
  const [switching, switchToBundled] = useBusyAction(model.switchToBundled);
  const guest = status.ownership === "guest" ? status.guest : null;
  const hint = (
    <>
      <StatusMark tone={SERVER_TONE[status.state]} label={stateLabel(t, status.state)} />{" · "}
      <span className="desktop-settings__detail">{statusDetail(t, status)}</span>
    </>
  );
  return (
    <DesktopRow title={t("settings.desktop.server.title")} hint={hint}>
      <div className="desktop-settings__actions">
        <Button variant="secondary" size="md" className="settings-btn" disabled={Boolean(guest) || restarting} onClick={restart}>
          {status.state === "stopped" ? t("settings.desktop.server.start") : t("settings.desktop.server.restart")}
        </Button>
        {guest ? (
          <Button variant="secondary" size="md" className="settings-btn" disabled={Boolean(guest.takeoverBlocker) || switching} title={guest.takeoverBlocker ?? undefined} onClick={switchToBundled}>
            {t("settings.desktop.server.useBundled")}
          </Button>
        ) : null}
      </div>
    </DesktopRow>
  );
}

function ExistingServerRow({ model }: { model: DesktopSettingsModel }) {
  const { t } = useI18n();
  const title = t("settings.desktop.existing.title");
  return (
    <DesktopRow title={title} hint={t("settings.desktop.existing.hint")}>
      <Select<ExistingServerPolicy>
        ariaLabel={title}
        value={model.settings?.existingServer ?? "ask"}
        onChange={(existingServer) => void model.save({ existingServer })}
        items={[
          { value: "ask", label: t("settings.desktop.existing.ask") },
          { value: "attach", label: t("settings.desktop.existing.attach") },
          { value: "takeover", label: t("settings.desktop.existing.takeover") },
        ]}
      />
    </DesktopRow>
  );
}

/** Settings > Desktop app: the server (status, restart), its port and logging, and what to do about another running server. */
export function DesktopServerRows({ model }: { model: DesktopSettingsModel }) {
  const { t } = useI18n();
  const { settings, status, save } = model;
  if (!settings) return null;
  const checkPort = (draft: string) => (isValidPort(Number(draft)) ? null : t("settings.desktop.port.invalid"));
  return (
    <>
      {status ? <ServerStatusRow status={status} model={model} /> : null}
      <DesktopTextRow
        title={t("settings.desktop.port.title")}
        hint={t("settings.desktop.port.hint")}
        value={String(settings.port)}
        inputMode="numeric"
        validate={checkPort}
        onCommit={(draft) => save({ port: Number(draft) })}
      />
      <DesktopToggleRow
        title={t("settings.desktop.devLogging.title")}
        hint={t("settings.desktop.devLogging.hint")}
        checked={settings.devLogging}
        onChange={(devLogging) => void save({ devLogging })}
      />
      <ExistingServerRow model={model} />
    </>
  );
}
