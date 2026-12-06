import type { ConnectionState } from "../lib/eventChannel";
import { useI18n } from "../i18n";
import { Button, Notice } from "./ui";
import "../styles/connection-status.css";

type ConnectionStatusBannerProps = {
  readonly state: ConnectionState;
  readonly onReconnect: () => void;
};

/**
 * The event stream's state: a lost connection is a blocking error band (the work cannot go on until it is back) whose one action, "reconnect",
 * is the filled button; a connection that is coming back is a warning band with nothing to press. Nothing is drawn while it is connected.
 */
export function ConnectionStatusBanner({ state, onReconnect }: ConnectionStatusBannerProps) {
  const { t } = useI18n();
  if (state === "connected") return null;
  if (state === "failed") {
    return (
      <div className="connection-status connection-status--failed">
        <Notice tone="error" blocking title={t("connectionStatus.failed")} endContent={<Button variant="primary" onClick={onReconnect}>{t("connectionStatus.retry")}</Button>} />
      </div>
    );
  }
  return (
    <div className="connection-status connection-status--reconnecting" role="status" aria-live="polite" aria-atomic="true">
      <Notice tone="warning" title={t("connectionStatus.reconnecting")} />
    </div>
  );
}
