import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { useUpdateStatus } from "../../hooks/useUpdateStatus";
import { desktopBridge } from "../../lib/desktopShell";
import type { DesktopUpdateState } from "../../lib/updateStatus";
import { Button } from "../ui";

/** What the bridge's check answers: a boolean, or {status:"disabled"} while the app has no update channel. */
function isDisabledAnswer(answer: unknown): boolean {
  return typeof answer === "object" && answer !== null && (answer as { status?: unknown }).status === "disabled";
}

function useDesktopUpdateState(): DesktopUpdateState | null {
  const [state, setState] = useState<DesktopUpdateState | null>(null);
  useEffect(() => {
    const bridge = desktopBridge();
    let alive = true;
    const unsubscribe = bridge?.onUpdateState?.((next) => { if (alive) setState(next); });
    bridge?.getUpdateState?.().then((next) => { if (alive) setState((current) => current ?? next); }, () => {});
    return () => { alive = false; unsubscribe?.(); };
  }, []);
  return state;
}

function stateKey(state: DesktopUpdateState | null, disabled: boolean): string {
  if (disabled || !state || !state.active || state.phase === "unsupported") return "disabled";
  return state.phase;
}

/** Desktop update status and its check or install action; outside the shell the row says where to look. */
export function AboutUpdateRow() {
  const { t } = useI18n();
  const { install: installUpdate } = useUpdateStatus();
  const bridge = desktopBridge();
  const state = useDesktopUpdateState();
  const [disabled, setDisabled] = useState(false);
  const [pending, setPending] = useState(false);

  if (!bridge?.getUpdateState) {
    return (
      <article className="settings-row">
        <div className="settings-row__copy">
          <h4 title={t("settings.about.updateDesktopOnly")}>{t("settings.about.updateTitle")}</h4>
        </div>
      </article>
    );
  }

  const key = stateKey(state, disabled);
  const check = async () => {
    setPending(true);
    try { if (isDisabledAnswer(await bridge.checkForUpdates?.())) setDisabled(true); }
    catch { /* The bridge reports a failed check through its update state. */ }
    finally { setPending(false); }
  };
  const busy = pending || key === "checking" || key === "downloading" || key === "installing";
  return (
    <article className="settings-row">
      <div className="settings-row__copy">
        <h4 title={key === "disabled" ? t("settings.about.updateDisabledHint") : undefined}>{t("settings.about.updateTitle")}</h4>
        <p role="status">{t(`settings.about.update.${key}`, { version: state?.availableVersion ?? "" })}</p>
      </div>
      <div className="settings-row__control">
        <Button variant="secondary" size="md" className="settings-btn" data-ui-inline disabled={key === "disabled" || busy}
          onClick={() => { if (key === "downloaded") installUpdate(); else void check(); }}>
          {key === "downloaded" ? t("update.ready", { version: state?.availableVersion ?? "" }) : t("settings.about.updateCheck")}
        </Button>
      </div>
    </article>
  );
}

