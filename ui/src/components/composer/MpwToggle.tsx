import { useEffect } from "react";
import { useMpwStore } from "../../store/mpwStore";
import { useI18n } from "../../i18n";
import { mpwEngineReady, mpwToggleLocked } from "../../lib/mpwGate";
import { MPW_ENGINES_SHOWN } from "../../lib/mpwEngines";
import { mpwModelLabels } from "../../lib/mpwRecommendation";
import { Select } from "../controls/Select";
import { InfoTip } from "../controls/InfoTip";
import { Switch } from "../ui";

const ENGINE_LABELS = { codex: "Codex", claude: "Claude Code", grok: "Grok" } as const;

/**
 * "Refine the prompt with MPW first": a switch, and while it is on the engine and the model that do the refining. It is one step
 * of the form's template run (the server runs it), so switching it on only records the choice; nothing is called until the run
 * is confirmed. MPW runs on a connected account: the switch cannot be turned on while the chosen one is not usable, and says only
 * that. The two ways out (connect an account, or MPW on credits once they exist) are shown where the refining is on and the run is
 * stopped: the notice above the generate button. Turning it off is always possible.
 */
export function MpwToggle() {
  const { t } = useI18n();
  const modelLabels = mpwModelLabels(t);
  const mpw = useMpwStore();
  const { enabled, engine, models, modelOptions, phase, connected, configure, refresh, cancel, error } = mpw;
  useEffect(() => { void refresh(); const update = () => { void refresh(); }; window.addEventListener("focus", update); return () => window.removeEventListener("focus", update); }, [refresh]);
  const ready = mpwEngineReady(mpw);
  const preparing = phase === "preparing";
  // A stopped run is explained by the notice above the generate button; saying it here too would read the same sentence twice.
  const hint = !enabled ? null : preparing ? t("mpw.preparing") : phase === "canceled" ? t("mpw.canceled") : ready ? t(engine === "claude" ? "mpw.claudeReady" : "mpw.ready") : null;
  return (
    <div className="mpw-switch">
      <div className="mpw-switch__header"><Switch checked={enabled} onChange={(next) => { configure({ enabled: next }); }} disabled={preparing || mpwToggleLocked(mpw)}
        label={t("mpw.toggle")} className="mpw-switch__toggle" /><InfoTip label={t("mpw.toggle")}>{t("mpw.help")}</InfoTip></div>
      {enabled ? (
        <div className="mpw-switch__choice">
          <Select ariaLabel={t("mpw.engine")} value={engine} disabled={preparing}
            items={MPW_ENGINES_SHOWN.map((value) => ({ value, label: ENGINE_LABELS[value], disabled: !connected[value] }))} onChange={(value) => { configure({ engine: value }); }} />
          <Select ariaLabel={t("mpw.model")} value={models[engine]} disabled={preparing || !connected[engine]}
            items={modelOptions[engine].map((value) => ({ value, label: modelLabels[value] ?? value }))} placeholder={t("mpw.modelPlaceholder")}
            onChange={(value) => { configure({ models: { ...models, [engine]: value } }); }} />
        </div>
      ) : null}
      {preparing ? <button type="button" className="mpw-switch__action" onClick={() => cancel?.()}>{t("mpw.cancel")}</button> : null}
      {/* The way to connect one (and the credit way) is the blocked notice's, shown when the switch is on and the run is stopped; the create
          form's one connect button is the image account's. Off with nothing connected, the switch only says why it cannot be turned on. */}
      {!ready && !enabled ? <p className="mpw-switch__hint">{t("mpw.needsConnectLead")}</p> : null}
      {hint ? <p role="status" className="mpw-switch__hint">{hint}</p> : null}
      {error ? <p role="alert" className="mpw-switch__hint">{error}</p> : null}
    </div>
  );
}
